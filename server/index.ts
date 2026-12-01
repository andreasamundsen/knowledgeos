import express, { type NextFunction, type Request, type Response } from "express";
import chokidar from "chokidar";
import { promises as fsp } from "node:fs";
import {
  AttachmentError,
  attachmentFilePath,
  attachmentMime,
  createAttachment,
  MAX_ATTACHMENT_BYTES,
} from "./attachments";
import {
  BundleStore,
  CollectionConflictError,
  ConflictError,
  NotFoundError,
  ValidationError,
  publicDoc,
  type CreateInput,
  type ExtractInput,
  type StoredDoc,
  type UpdateInput,
} from "./store";
import type { ChatTurn } from "./librarian/answer";
import type { ReviewQueue } from "../src/review";
import { runDocumentAgent } from "./agent/run";
import { AgentWrites } from "./agent/writes";
import { AgentCardWrites, validateCardSource } from "./agent/card-writes";
import { CardDraftError, draftCards } from "./agent/card-drafts";
import { buildExtractCardContext } from "./agent/card-context";
import { COLLECTION_ROOT_ID, documentTitle } from "../src/data";
import { EditHistory } from "./edits";
import { CardConflictError, CardStore } from "./cards";
import { HighlightStore } from "./highlights";
import { CardEditHistory } from "./card-edits";
import { CardNotDueError, CardReviewScheduler } from "./card-review";
import type { CardGrade } from "../src/cards";
import {
  ProjectConflictError,
  ProjectStore,
  type ProjectMemoryInput,
  type ProjectSkillInput,
} from "./project";
import {
  assertToolCapable,
  forgetLlmConfig,
  isLoopbackUrl,
  listModels,
  markToolCapable,
  normalizeBaseUrl,
  readLlmConfig,
  readLlmStatus,
  readSavedLlmConfig,
  saveLlmConfig,
  setRuntimeLlmConfig,
  testCompletion,
  testToolCall,
  type LlmConfig,
} from "./librarian/model";
import { LibraryIndex } from "./librarian/retrieval";
import { ReviewScheduler } from "./review";
import { issueApiToken } from "./api-token";
import { DEFAULT_ALLOWED_ORIGINS, requireApiToken } from "./auth";
import { resolveBundleRoot } from "./paths";

try {
  process.loadEnvFile();
} catch {
  /* .env is optional. */
}

const bundlePath = resolveBundleRoot();
const port = Number(process.env.PORT ?? 4317);
const host = process.env.HOST ?? "127.0.0.1";

function envList(name: string): string[] {
  const value = process.env[name];
  if (!value) return [];
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

const allowedOrigins = [
  ...DEFAULT_ALLOWED_ORIGINS,
  ...envList("KNOWLEDGE_ALLOWED_ORIGINS"),
];
const corsOrigin = process.env.KNOWLEDGE_CORS_ORIGIN?.trim() ?? "";

const store = new BundleStore(bundlePath);
const apiToken = issueApiToken(store.root);
const reviewScheduler = new ReviewScheduler(store.root);
const editHistory = new EditHistory(store.root);
const highlightStore = new HighlightStore(store.root);
const agentWrites = new AgentWrites(store, editHistory, highlightStore);
const cardStore = new CardStore(store.root);
const cardEditHistory = new CardEditHistory(store.root);
const cardReviewScheduler = new CardReviewScheduler(store.root);
const agentCardWrites = new AgentCardWrites(store, cardStore, cardEditHistory);
const projectStore = new ProjectStore(store.root);

let indexCache: { signature: string; index: LibraryIndex } | null = null;

function getIndex(docs: StoredDoc[]): LibraryIndex {
  const signature = docs.map((doc) => `${doc.id}:${doc.revision}`).join("|");
  if (!indexCache || indexCache.signature !== signature) {
    indexCache = { signature, index: new LibraryIndex(docs) };
  }
  return indexCache.index;
}

function sendEvent(response: Response, event: string, data: unknown): void {
  if (response.writableEnded || response.destroyed) return;
  response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function cleanedParent(value: unknown): string {
  if (typeof value !== "string") return "";
  const parentId = value.trim();
  return parentId === COLLECTION_ROOT_ID ? "" : parentId;
}

async function itemExists(id: string): Promise<boolean> {
  if (!id) return false;
  const [document, card] = await Promise.all([store.get(id), cardStore.get(id)]);
  return Boolean(document || card);
}

async function assertParentExists(parentId: string): Promise<void> {
  if (!parentId) return;
  if (!(await itemExists(parentId))) {
    throw new ValidationError("The parent branch does not exist.");
  }
}

async function assertNoNavigationCycle(itemId: string, parentId: string): Promise<void> {
  if (!parentId) return;
  const [documents, cards] = await Promise.all([store.list(), cardStore.list()]);
  const knownIds = new Set<string>([
    ...documents.map((document) => document.id),
    ...cards.map((card) => card.id),
  ]);
  const parents = new Map<string, string | null>();

  for (const document of documents) {
    const explicit = document.parentId?.trim() ?? "";
    const sourceId = document.source?.id?.trim() ?? "";
    const parent =
      explicit === COLLECTION_ROOT_ID
        ? null
        : explicit && knownIds.has(explicit)
          ? explicit
          : sourceId && knownIds.has(sourceId)
            ? sourceId
            : null;
    parents.set(document.id, parent);
  }
  for (const card of cards) {
    parents.set(
      card.id,
      card.parentId && knownIds.has(card.parentId) ? card.parentId : null,
    );
  }

  const seen = new Set<string>();
  let current: string | null = parentId;
  while (current) {
    if (current === itemId) {
      throw new ValidationError("An item cannot be moved into its own branch.");
    }
    if (seen.has(current)) break;
    seen.add(current);
    current = parents.get(current) ?? null;
  }
}

async function assertParentTarget(itemId: string, parentId: string): Promise<void> {
  await assertParentExists(parentId);
  await assertNoNavigationCycle(itemId, parentId);
}

const app = express();
if (corsOrigin) {
  app.use("/api", (request: Request, response: Response, next: NextFunction) => {
    const origin = request.get("origin");
    if (origin === corsOrigin) {
      response.setHeader("Access-Control-Allow-Origin", corsOrigin);
      response.setHeader("Vary", "Origin");
      response.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
      response.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
      response.setHeader("Access-Control-Max-Age", "600");
    }
    if (request.method === "OPTIONS") {
      response.status(204).end();
      return;
    }
    next();
  });
}
app.use("/api", requireApiToken(apiToken, allowedOrigins));
app.post(
  "/api/attachments",
  express.raw({ type: () => true, limit: MAX_ATTACHMENT_BYTES }),
  async (request: Request, response: Response, next: NextFunction) => {
    try {
      if (!Buffer.isBuffer(request.body)) {
        throw new AttachmentError("Send the image as raw bytes.");
      }
      const stored = await createAttachment(store.root, request.body);
      response.status(201).json(stored);
    } catch (error) {
      next(error);
    }
  },
);
app.use(express.json({ limit: "4mb" }));

app.get(
  "/attachments/:fileName",
  requireApiToken(apiToken, allowedOrigins),
  async (request: Request, response: Response, next: NextFunction) => {
    const rawFileName = request.params.fileName;
    const fileName = Array.isArray(rawFileName) ? (rawFileName[0] ?? "") : rawFileName;
    const filePath = attachmentFilePath(store.root, fileName);
    const mime = attachmentMime(fileName);
    if (!filePath || !mime) {
      response.status(404).json({ error: "not_found", message: "Attachment not found." });
      return;
    }
    try {
      const content = await fsp.readFile(filePath);
      response
        .set({
          "Content-Type": mime,
          "Content-Disposition": "inline",
          "Cache-Control": "private, max-age=31536000, immutable",
          "X-Content-Type-Options": "nosniff",
        })
        .send(content);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        response.status(404).json({ error: "not_found", message: "Attachment not found." });
        return;
      }
      next(error);
    }
  },
);

const clients = new Set<Response>();
let version = 0;

function broadcast(): void {
  version += 1;
  const payload = `event: change\ndata: ${JSON.stringify({
    version,
    at: new Date().toISOString(),
  })}\n\n`;
  for (const client of clients) {
    try {
      client.write(payload);
    } catch {
      clients.delete(client);
    }
  }
}

app.get("/api/health", async (_request: Request, response: Response, next: NextFunction) => {
  try {
    const documents = await store.list();
    const llm = readLlmConfig();
    response.json({
      ok: true,
      bundle: store.root,
      documents: documents.length,
      version,
      llm: { configured: Boolean(llm), model: llm?.model ?? null },
    });
  } catch (error) {
    next(error);
  }
});

app.get("/api/model", (_request: Request, response: Response) => {
  response.json({ status: readLlmStatus() });
});

app.post("/api/model/connect", async (request: Request, response: Response) => {
  const body = (request.body ?? {}) as Record<string, unknown>;
  const model = typeof body.model === "string" ? body.model.trim() : "";
  const submittedKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
  const rawBaseUrl = typeof body.baseUrl === "string" ? body.baseUrl : "";

  if (!model) {
    response.status(400).json({ error: "validation_error", message: "A model name is required." });
    return;
  }

  let baseUrl: string;
  try {
    baseUrl = normalizeBaseUrl(rawBaseUrl);
  } catch (error) {
    response.status(400).json({
      error: "validation_error",
      message: error instanceof Error ? error.message : "The base URL is invalid.",
    });
    return;
  }

  const saved = readSavedLlmConfig();
  const inheritedKey =
    !submittedKey && saved?.baseUrl === baseUrl ? saved.apiKey : "";
  const apiKey = submittedKey || inheritedKey;

  if (!apiKey && !isLoopbackUrl(baseUrl)) {
    response.status(400).json({
      error: "validation_error",
      message: "An API key is required for remote endpoints.",
    });
    return;
  }

  const config: LlmConfig = { baseUrl, model, apiKey };
  try {
    await testCompletion(config);
  } catch (error) {
    response.status(502).json({
      error: "model_connection_failed",
      message: error instanceof Error ? error.message : "The model connection failed.",
    });
    return;
  }

  try {
    await testToolCall(config);
  } catch (error) {
    response.status(400).json({
      error: "model_tools_unsupported",
      message:
        error instanceof Error
          ? error.message
          : "This model does not support tool calling. Connect a tool-capable model.",
    });
    return;
  }

  try {
    saveLlmConfig(config);
  } catch {
    response.status(500).json({
      error: "model_persistence_failed",
      message: "The model connected, but its settings could not be saved. Check the app data folder permissions.",
    });
    return;
  }

  setRuntimeLlmConfig(config);
  markToolCapable(config);
  response.json({ status: readLlmStatus() });
});

app.post("/api/model/models", async (request: Request, response: Response, next: NextFunction) => {
  try {
    const body = (request.body ?? {}) as Record<string, unknown>;
    const rawBaseUrl = typeof body.baseUrl === "string" ? body.baseUrl : "";
    const submittedKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";

    let config: LlmConfig;
    if (rawBaseUrl.trim()) {
      const baseUrl = normalizeBaseUrl(rawBaseUrl);
      const saved = readSavedLlmConfig();
      const inheritedKey = !submittedKey && saved?.baseUrl === baseUrl ? saved.apiKey : "";
      const apiKey = submittedKey || inheritedKey;
      if (!apiKey && !isLoopbackUrl(baseUrl)) {
        response.status(400).json({
          error: "validation_error",
          message: "An API key is required for remote endpoints.",
        });
        return;
      }
      config = { baseUrl, model: "", apiKey };
    } else {
      if (submittedKey) {
        response.status(400).json({
          error: "validation_error",
          message: "A base URL is required when supplying a new API key.",
        });
        return;
      }
      const current = readLlmConfig();
      if (!current) {
        response.status(400).json({
          error: "model_not_configured",
          message: "Save a model connection before loading its model list.",
        });
        return;
      }
      config = current;
    }

    const result = await listModels(config);
    response.json(result);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("The base URL")) {
      response.status(400).json({ error: "validation_error", message: error.message });
      return;
    }
    next(error);
  }
});

app.post("/api/model/disconnect", (_request: Request, response: Response) => {
  setRuntimeLlmConfig(null);
  forgetLlmConfig();
  response.json({ status: readLlmStatus() });
});

app.get("/api/events", (request: Request, response: Response) => {
  response.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  response.write(`event: ready\ndata: ${JSON.stringify({ version })}\n\n`);
  clients.add(response);

  const heartbeat = setInterval(() => {
    response.write(": heartbeat\n\n");
  }, 25_000);

  request.on("close", () => {
    clearInterval(heartbeat);
    clients.delete(response);
  });
});

app.get("/api/documents", async (_request: Request, response: Response, next: NextFunction) => {
  try {
    const documents = await store.list();
    response.json({ documents: documents.map(publicDoc) });
  } catch (error) {
    next(error);
  }
});

app.get("/api/highlights", async (_request: Request, response: Response, next: NextFunction) => {
  try {
    response.json({ highlights: await highlightStore.list() });
  } catch (error) {
    next(error);
  }
});

app.get("/api/collection", async (_request: Request, response: Response, next: NextFunction) => {
  try {
    response.json({ collection: await store.getCollection() });
  } catch (error) {
    next(error);
  }
});

app.patch("/api/collection", async (request: Request, response: Response, next: NextFunction) => {
  try {
    const body = (request.body ?? {}) as Record<string, unknown>;
    const collection = await store.renameCollection({
      name: body.name,
      baseRevision: body.baseRevision,
    });
    broadcast();
    response.json({ collection });
  } catch (error) {
    next(error);
  }
});

app.get("/api/search", async (request: Request, response: Response, next: NextFunction) => {
  try {
    const query = String(request.query.q ?? "").trim().slice(0, 500);
    if (!query) {
      response.json({ query: "", hits: [] });
      return;
    }
    const requestedLimit = Number(request.query.limit ?? 6);
    const limit = Number.isFinite(requestedLimit)
      ? Math.min(20, Math.max(1, Math.floor(requestedLimit)))
      : 6;
    const documents = await store.list();
    const hits = getIndex(documents).search(query, { limit });
    response.json({ query, hits });
  } catch (error) {
    next(error);
  }
});

app.get("/api/documents/:id", async (request: Request, response: Response, next: NextFunction) => {
  try {
    const id = String(request.params.id);
    const document = await store.get(id);
    if (!document) throw new NotFoundError(`Document not found: ${id}`);
    response.json({ document: publicDoc(document) });
  } catch (error) {
    next(error);
  }
});

app.post("/api/documents", async (request: Request, response: Response, next: NextFunction) => {
  try {
    const body = (request.body ?? {}) as Record<string, unknown>;
    if (
      body.parentId !== undefined &&
      body.parentId !== null &&
      typeof body.parentId !== "string"
    ) {
      throw new ValidationError("Parent must be an item id or null.");
    }
    const parentId = cleanedParent(body.parentId);
    await assertParentExists(parentId);
    const document = await store.create({
      ...(body as CreateInput),
      parentId: parentId || null,
    });
    response.status(201).json({ document: publicDoc(document) });
    broadcast();
  } catch (error) {
    next(error);
  }
});

app.post(
  "/api/documents/:id/extract",
  async (request: Request, response: Response, next: NextFunction) => {
    try {
      const result = await store.extractWithHighlight(
        String(request.params.id),
        (request.body ?? {}) as ExtractInput,
      );
      let highlight;
      try {
        highlight = await highlightStore.create(result.highlight);
      } catch (error) {
        await store.remove(result.document.id).catch(() => undefined);
        throw error;
      }
      response.status(201).json({
        document: publicDoc(result.document),
        highlight,
      });
      broadcast();
    } catch (error) {
      next(error);
    }
  },
);

app.patch("/api/documents/:id", async (request: Request, response: Response, next: NextFunction) => {
  try {
    const id = String(request.params.id);
    const body = (request.body ?? {}) as Record<string, unknown>;
    const input = { ...(body as UpdateInput) };
    if (body.processed !== undefined && typeof body.processed !== "boolean") {
      throw new ValidationError("Processed must be true or false.");
    }
    if (body.parentId !== undefined) {
      if (body.parentId !== null && typeof body.parentId !== "string") {
        throw new ValidationError("Parent must be an item id or null.");
      }
      const parentId = cleanedParent(body.parentId);
      if (parentId) await assertParentTarget(id, parentId);
      input.parentId = parentId || COLLECTION_ROOT_ID;
    }
    const document = await store.update(id, input);
    response.json({ document: publicDoc(document) });
    broadcast();
  } catch (error) {
    next(error);
  }
});

app.delete("/api/documents/:id", async (request: Request, response: Response, next: NextFunction) => {
  try {
    const document = await store.remove(String(request.params.id));
    await highlightStore.removeForDocument(document.id);
    response.json({ document: publicDoc(document) });
    broadcast();
  } catch (error) {
    next(error);
  }
});

app.post("/api/edits/:id/undo", async (request: Request, response: Response, next: NextFunction) => {
  try {
    const id = String(request.params.id);
    const entry = await editHistory.get(id);
    if (!entry) throw new NotFoundError(`Edit not found: ${id}`);
    const { record, beforeContent } = entry;

    if (record.status !== "applied") {
      response.status(409).json({
        error: "edit_not_undoable",
        message:
          record.status === "undone"
            ? "This edit has already been undone."
            : "This edit was not fully recorded and cannot be undone.",
      });
      return;
    }

    const current = await store.get(record.docId);
    if (!current) throw new NotFoundError(`Document not found: ${record.docId}`);
    if (current.revision !== record.afterRevision) {
      response.status(409).json({
        error: "edit_conflict",
        message:
          "The document changed after this edit. Review the current version before undoing.",
        document: publicDoc(current),
      });
      return;
    }

    if (record.action === "create" || record.action === "extract") {
      await store.remove(record.docId, record.afterRevision ?? undefined);
      await highlightStore.removeForDocument(record.docId);
      const undone = await editHistory.markUndone(id);
      broadcast();
      response.json({ document: null, edit: undone });
      return;
    }

    if (beforeContent === null) {
      throw new ValidationError("This edit has no saved previous version.");
    }

    const document = await store.update(record.docId, {
      content: beforeContent,
      baseRevision: current.revision,
    });
    const undone = await editHistory.markUndone(id);
    broadcast();
    response.json({ document: publicDoc(document), edit: undone });
  } catch (error) {
    next(error);
  }
});

app.get("/api/review/queue", async (_request: Request, response: Response, next: NextFunction) => {
  try {
    const documents = (await store.list()).map(publicDoc);
    response.json(await reviewScheduler.queue(documents));
  } catch (error) {
    next(error);
  }
});

app.post(
  "/api/review/:id/open",
  async (request: Request, response: Response, next: NextFunction) => {
    try {
      const id = String(request.params.id);
      const document = await store.get(id);
      if (!document) throw new NotFoundError(`Document not found: ${id}`);
      response.json(await reviewScheduler.open(publicDoc(document)));
    } catch (error) {
      next(error);
    }
  },
);

app.get("/api/cards", async (_request: Request, response: Response, next: NextFunction) => {
  try {
    response.json({ cards: await cardStore.list() });
  } catch (error) {
    next(error);
  }
});

app.post("/api/cards", async (request: Request, response: Response, next: NextFunction) => {
  const body = (request.body ?? {}) as Record<string, unknown>;
  const question = typeof body.question === "string" ? body.question : "";
  const answer = typeof body.answer === "string" ? body.answer : "";

  try {
    if (
      body.parentId !== undefined &&
      body.parentId !== null &&
      typeof body.parentId !== "string"
    ) {
      throw new ValidationError("Parent must be an item id or null.");
    }
    const parentId = cleanedParent(body.parentId);
    await assertParentExists(parentId);
    const cards = await cardStore.createMany(
      null,
      [{ question, answer }],
      parentId || null,
    );
    let batch;
    try {
      batch = await cardEditHistory.create({
        cardIds: cards.map((card) => card.id),
        label: "1 card",
        createdAt: new Date().toISOString(),
      });
    } catch (error) {
      await cardStore.removeMany(cards.map((card) => card.id)).catch(() => undefined);
      throw error;
    }
    broadcast();
    response.status(201).json({ cards, batch });
  } catch (error) {
    next(error);
  }
});

app.get("/api/cards/queue", async (_request: Request, response: Response, next: NextFunction) => {
  try {
    const cards = await cardStore.list();
    response.json(await cardReviewScheduler.queue(cards));
  } catch (error) {
    next(error);
  }
});

app.post("/api/cards/draft", async (request: Request, response: Response, next: NextFunction) => {
  const body = (request.body ?? {}) as Record<string, unknown>;
  const sourceId = typeof body.sourceId === "string" ? body.sourceId.trim() : "";
  const baseRevision =
    typeof body.baseRevision === "string" ? body.baseRevision.trim() : "";
  const rawQuote = typeof body.quote === "string" ? body.quote : "";
  const heading = typeof body.heading === "string" ? body.heading.trim().slice(0, 300) : "";

  if (!sourceId || !baseRevision || !rawQuote.trim()) {
    response.status(400).json({
      error: "validation_error",
      message: "A source, current revision, and selected passage are required.",
    });
    return;
  }

  let source: StoredDoc;
  let quote: string;
  try {
    const found = await store.get(sourceId);
    if (!found) throw new NotFoundError(`Document not found: ${sourceId}`);
    source = found;
    quote = validateCardSource(source, baseRevision, rawQuote);
  } catch (error) {
    next(error);
    return;
  }

  const config = readLlmConfig();
  if (!config) {
    response.status(400).json({
      error: "model_not_configured",
      message: "Connect a tool-capable model before making cards.",
    });
    return;
  }

  try {
    await assertToolCapable(config);
  } catch (error) {
    response.status(400).json({
      error: "model_tools_unsupported",
      message:
        error instanceof Error
          ? error.message
          : "This model does not support tool calling. Connect a tool-capable model.",
    });
    return;
  }

  const controller = new AbortController();
  response.on("close", () => {
    if (!response.writableEnded) controller.abort();
  });

  try {
    const drafts = await draftCards({
      config,
      quote,
      sourceLabel: documentTitle(source, "Untitled"),
      heading: heading || undefined,
      signal: controller.signal,
    });
    const result = await agentCardWrites.create({
      sourceId: source.id,
      baseRevision: source.revision,
      quote,
      cards: drafts,
    });
    broadcast();
    response.status(201).json({
      source: {
        id: result.source.id,
        label: documentTitle(result.source, "Untitled"),
        revision: result.source.revision,
      },
      cards: result.cards,
      batch: result.batch,
    });
  } catch (error) {
    if (controller.signal.aborted) return;
    if (error instanceof CardDraftError) {
      response.status(422).json({ error: "card_draft_failed", message: error.message });
      return;
    }
    if (
      error instanceof ConflictError ||
      error instanceof NotFoundError ||
      error instanceof ValidationError
    ) {
      next(error);
      return;
    }
    response.status(502).json({
      error: "card_draft_failed",
      message:
        error instanceof Error
          ? `The model could not draft cards: ${error.message}`
          : "The model could not draft cards.",
    });
  }
});

app.post("/api/cards/extract", async (request: Request, response: Response, next: NextFunction) => {
  const body = (request.body ?? {}) as Record<string, unknown>;
  const sourceId = typeof body.sourceId === "string" ? body.sourceId.trim() : "";
  const baseRevision =
    typeof body.baseRevision === "string" ? body.baseRevision.trim() : "";

  if (!sourceId || !baseRevision) {
    response.status(400).json({
      error: "validation_error",
      message: "A source and current revision are required.",
    });
    return;
  }

  let source: StoredDoc;
  try {
    const found = await store.get(sourceId);
    if (!found) throw new NotFoundError(`Document not found: ${sourceId}`);
    if (found.revision !== baseRevision) throw new ConflictError(found);
    source = found;
  } catch (error) {
    next(error);
    return;
  }

  const config = readLlmConfig();
  if (!config) {
    response.status(400).json({
      error: "model_not_configured",
      message: "Connect a tool-capable model before making cards.",
    });
    return;
  }

  try {
    await assertToolCapable(config);
  } catch (error) {
    response.status(400).json({
      error: "model_tools_unsupported",
      message:
        error instanceof Error
          ? error.message
          : "This model does not support tool calling. Connect a tool-capable model.",
    });
    return;
  }

  const controller = new AbortController();
  response.on("close", () => {
    if (!response.writableEnded) controller.abort();
  });

  try {
    const [docs, cards, highlights] = await Promise.all([
      store.list(),
      cardStore.list(),
      highlightStore.list(),
    ]);
    const context = buildExtractCardContext(source, docs, cards, highlights);
    const drafts = await draftCards({
      config,
      quote: source.content,
      sourceLabel: documentTitle(source, "Untitled"),
      context: context || undefined,
      allowEmpty: true,
      signal: controller.signal,
    });

    if (drafts.length === 0) {
      response.status(200).json({
        source: {
          id: source.id,
          label: documentTitle(source, "Untitled"),
          revision: source.revision,
        },
        cards: [],
        batch: null,
      });
      return;
    }

    const result = await agentCardWrites.createFromDocument({
      sourceId: source.id,
      baseRevision: source.revision,
      cards: drafts,
    });
    broadcast();
    response.status(201).json({
      source: {
        id: result.source.id,
        label: documentTitle(result.source, "Untitled"),
        revision: result.source.revision,
      },
      cards: result.cards,
      batch: result.batch,
    });
  } catch (error) {
    if (controller.signal.aborted) return;
    if (error instanceof CardDraftError) {
      response.status(422).json({ error: "card_draft_failed", message: error.message });
      return;
    }
    if (
      error instanceof ConflictError ||
      error instanceof NotFoundError ||
      error instanceof ValidationError
    ) {
      next(error);
      return;
    }
    response.status(502).json({
      error: "card_draft_failed",
      message:
        error instanceof Error
          ? `The model could not draft cards: ${error.message}`
          : "The model could not draft cards.",
    });
  }
});

app.post("/api/cards/:id/review", async (request: Request, response: Response, next: NextFunction) => {
  try {
    const id = String(request.params.id);
    const body = (request.body ?? {}) as Record<string, unknown>;
    const grade = body.grade;
    if (
      grade !== "again" &&
      grade !== "hard" &&
      grade !== "good" &&
      grade !== "easy"
    ) {
      response.status(400).json({
        error: "validation_error",
        message: "Choose Again, Hard, Good, or Easy.",
      });
      return;
    }
    const card = await cardStore.get(id);
    if (!card) throw new NotFoundError(`Card not found: ${id}`);
    const result = await cardReviewScheduler.review(card, grade as CardGrade);
    broadcast();
    response.json(result);
  } catch (error) {
    next(error);
  }
});

app.patch("/api/cards/:id", async (request: Request, response: Response, next: NextFunction) => {
  try {
    const id = String(request.params.id);
    const body = (request.body ?? {}) as Record<string, unknown>;
    if (typeof body.baseRevision !== "string" || !body.baseRevision) {
      response.status(400).json({
        error: "validation_error",
        message: "A current card revision is required.",
      });
      return;
    }
    const input: {
      question?: string;
      answer?: string;
      parentId?: string | null;
      baseRevision: string;
    } = {
      baseRevision: body.baseRevision,
    };
    if (body.question !== undefined) {
      if (typeof body.question !== "string") {
        response.status(400).json({
          error: "validation_error",
          message: "Question must be text.",
        });
        return;
      }
      input.question = body.question;
    }
    if (body.answer !== undefined) {
      if (typeof body.answer !== "string") {
        response.status(400).json({
          error: "validation_error",
          message: "Answer must be text.",
        });
        return;
      }
      input.answer = body.answer;
    }
    if (body.parentId !== undefined) {
      if (body.parentId !== null && typeof body.parentId !== "string") {
        response.status(400).json({
          error: "validation_error",
          message: "Parent must be an item id or null.",
        });
        return;
      }
      const parentId = cleanedParent(body.parentId);
      if (parentId) await assertParentTarget(id, parentId);
      input.parentId = parentId || COLLECTION_ROOT_ID;
    }
    if (
      input.question === undefined &&
      input.answer === undefined &&
      input.parentId === undefined
    ) {
      response.status(400).json({
        error: "validation_error",
        message: "Change the question, answer, or parent branch.",
      });
      return;
    }
    const card = await cardStore.update(id, input);
    broadcast();
    response.json({ card });
  } catch (error) {
    next(error);
  }
});

app.delete("/api/cards/:id", async (request: Request, response: Response, next: NextFunction) => {
  try {
    const id = String(request.params.id);
    const body = (request.body ?? {}) as Record<string, unknown>;
    if (typeof body.baseRevision !== "string" || !body.baseRevision) {
      response.status(400).json({
        error: "validation_error",
        message: "A current card revision is required.",
      });
      return;
    }
    const card = await cardStore.remove(id, body.baseRevision);
    await cardReviewScheduler.remove(id);
    broadcast();
    response.json({ card });
  } catch (error) {
    next(error);
  }
});

app.post(
  "/api/cards/batches/:id/undo",
  async (request: Request, response: Response, next: NextFunction) => {
    try {
      const id = String(request.params.id);
      const batch = await cardEditHistory.get(id);
      if (!batch) throw new NotFoundError(`Card batch not found: ${id}`);
      if (batch.status !== "applied") {
        response.status(409).json({
          error: "cards_not_undoable",
          message:
            batch.status === "undone"
              ? "This card batch has already been undone."
              : "This card batch cannot be undone.",
        });
        return;
      }
      const removed = await cardStore.removeMany(batch.cardIds);
      for (const cardId of batch.cardIds) {
        await cardReviewScheduler.remove(cardId);
      }
      const undone = await cardEditHistory.markUndone(id);
      broadcast();
      response.json({ removed, edit: undone });
    } catch (error) {
      next(error);
    }
  },
);

app.get("/api/project", async (_request: Request, response: Response, next: NextFunction) => {
  try {
    response.json(await projectStore.state());
  } catch (error) {
    next(error);
  }
});

app.put(
  "/api/project/memory",
  async (request: Request, response: Response, next: NextFunction) => {
    try {
      const memory = await projectStore.writeMemory(
        (request.body ?? {}) as ProjectMemoryInput,
      );
      response.json({ memory });
    } catch (error) {
      next(error);
    }
  },
);

app.get(
  "/api/project/skills/:id",
  async (request: Request, response: Response, next: NextFunction) => {
    try {
      const skill = await projectStore.getSkill(String(request.params.id));
      response.json({ skill });
    } catch (error) {
      next(error);
    }
  },
);

app.post(
  "/api/project/skills",
  async (request: Request, response: Response, next: NextFunction) => {
    try {
      const skill = await projectStore.createSkill(
        (request.body ?? {}) as ProjectSkillInput,
      );
      response.status(201).json({ skill });
    } catch (error) {
      next(error);
    }
  },
);

app.patch(
  "/api/project/skills/:id",
  async (request: Request, response: Response, next: NextFunction) => {
    try {
      const skill = await projectStore.updateSkill(
        String(request.params.id),
        (request.body ?? {}) as ProjectSkillInput,
      );
      response.json({ skill });
    } catch (error) {
      next(error);
    }
  },
);

app.delete(
  "/api/project/skills/:id",
  async (request: Request, response: Response, next: NextFunction) => {
    try {
      const baseRevision =
        typeof request.body?.baseRevision === "string"
          ? request.body.baseRevision
          : undefined;
      const skill = await projectStore.removeSkill(
        String(request.params.id),
        baseRevision,
      );
      response.json({ skill });
    } catch (error) {
      next(error);
    }
  },
);

app.post("/api/chat", async (request: Request, response: Response, next: NextFunction) => {
  const body = (request.body ?? {}) as Record<string, unknown>;
  const question = typeof body.question === "string" ? body.question.trim() : "";
  if (!question) {
    response.status(400).json({ error: "validation_error", message: "A question is required." });
    return;
  }
  if (question.length > 4000) {
    response.status(400).json({
      error: "validation_error",
      message: "Questions are limited to 4,000 characters.",
    });
    return;
  }

  const config = readLlmConfig();
  if (!config) {
    response.status(400).json({
      error: "model_not_configured",
      message: "Connect a tool-capable model in Assistant settings before chatting.",
    });
    return;
  }

  try {
    await assertToolCapable(config);
  } catch (error) {
    response.status(400).json({
      error: "model_tools_unsupported",
      message:
        error instanceof Error
          ? error.message
          : "This model does not support tool calling. Connect a tool-capable model.",
    });
    return;
  }

  const activeDocId =
    typeof body.activeDocId === "string" && body.activeDocId ? body.activeDocId : undefined;
  const history = parseHistory(body.history);

  let docs: StoredDoc[];
  try {
    docs = await store.list();
  } catch (error) {
    next(error);
    return;
  }
  const activeDoc = activeDocId
    ? docs.find((document) => document.id === activeDocId)
    : undefined;

  let reviewQueue: ReviewQueue | undefined;
  try {
    reviewQueue = await reviewScheduler.queue(docs, { persist: false });
  } catch {
    reviewQueue = undefined;
  }

  let project:
    | {
        memory: string;
        skills: Awaited<ReturnType<ProjectStore["listSkills"]>>;
        readSkill: (id: string) => ReturnType<ProjectStore["readSkill"]>;
      }
    | undefined;
  try {
    const state = await projectStore.state();
    project = {
      memory: state.memory.content,
      skills: state.skills,
      readSkill: (id: string) => projectStore.readSkill(id),
    };
  } catch (error) {
    console.warn("[knowledge] project context unavailable", error);
  }

  response.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });

  const controller = new AbortController();
  response.on("close", () => {
    if (!response.writableEnded) controller.abort();
  });

  try {
    sendEvent(response, "meta", {
      mode: "agent",
      model: config.model,
      citations: [],
    });

    const result = await runDocumentAgent({
      config,
      question,
      history,
      docs,
      index: getIndex(docs),
      reviewQueue,
      activeDoc,
      writes: agentWrites,
      cards: agentCardWrites,
      project,
      refresh: async () => {
        const fresh = await store.list();
        return { docs: fresh, index: getIndex(fresh) };
      },
      signal: controller.signal,
      onDelta: (text) => sendEvent(response, "delta", { text }),
      onToolStart: (event) =>
        sendEvent(response, "tool", {
          phase: "start",
          id: event.id,
          name: event.name,
          label: event.label,
        }),
      onToolResult: (event) =>
        sendEvent(response, "tool", {
          phase: "result",
          id: event.id,
          name: event.name,
          ok: event.ok,
          summary: event.summary,
        }),
      onEdit: (event) => sendEvent(response, "edit", event),
    });

    sendEvent(response, "sources", { citations: result.citations });
    sendEvent(response, "done", {
      ok: true,
      mode: "agent",
      chars: result.answer.length,
      toolCalls: result.toolCalls,
    });
  } catch (error) {
    if (controller.signal.aborted) return;
    const message =
      error instanceof Error ? error.message : "The document agent failed.";
    sendEvent(response, "error", {
      message,
      code: /tool/i.test(message) ? "model_tools_unsupported" : "assistant_error",
    });
  } finally {
    response.end();
  }
});

function parseHistory(value: unknown): ChatTurn[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((turn): turn is { role: string; text: string } => {
      if (!turn || typeof turn !== "object") return false;
      const item = turn as Record<string, unknown>;
      return (
        (item.role === "user" || item.role === "assistant") &&
        typeof item.text === "string" &&
        item.text.trim().length > 0
      );
    })
    .slice(-8)
    .map((turn) => ({
      role: turn.role === "assistant" ? "assistant" : "user",
      text: turn.text.slice(0, 4000),
    }));
}

app.use((error: unknown, _request: Request, response: Response, _next: NextFunction) => {
  if (error instanceof CardConflictError) {
    response.status(409).json({
      error: "conflict",
      message: error.message,
      card: error.current,
    });
    return;
  }
  if (error instanceof CardNotDueError) {
    response.status(409).json({
      error: "card_not_due",
      message: error.message,
      schedule: error.current,
    });
    return;
  }
  if (error instanceof ProjectConflictError) {
    response.status(409).json({
      error: "conflict",
      message: error.message,
      current: error.current,
    });
    return;
  }
  if (error instanceof CollectionConflictError) {
    response.status(409).json({
      error: "conflict",
      message: error.message,
      current: error.current,
    });
    return;
  }
  if (error instanceof ConflictError) {
    response.status(409).json({
      error: "conflict",
      message: error.message,
      document: publicDoc(error.current),
    });
    return;
  }
  if (error instanceof NotFoundError) {
    response.status(404).json({ error: "not_found", message: error.message });
    return;
  }
  if (error instanceof ValidationError) {
    response.status(400).json({ error: "validation_error", message: error.message });
    return;
  }
  if (error instanceof AttachmentError) {
    response.status(error.status).json({ error: "attachment_error", message: error.message });
    return;
  }
  if (
    error &&
    typeof error === "object" &&
    (error as { type?: unknown }).type === "entity.too.large"
  ) {
    response.status(413).json({
      error: "attachment_too_large",
      message: "Images are limited to 12 MB.",
    });
    return;
  }
  console.error("[knowledge] request failed", error);
  response.status(500).json({ error: "internal_error", message: "The local service failed." });
});

let watcher: ReturnType<typeof chokidar.watch> | null = null;
let server: ReturnType<typeof app.listen> | null = null;
let broadcastTimer: NodeJS.Timeout | undefined;

async function start(): Promise<void> {
  await store.init();

  watcher = chokidar.watch(store.documentsDir, {
    ignoreInitial: true,
    awaitWriteFinish: { stabilityThreshold: 120, pollInterval: 40 },
  });
  watcher.on("all", () => {
    if (broadcastTimer) clearTimeout(broadcastTimer);
    broadcastTimer = setTimeout(broadcast, 80);
  });

  server = app.listen(port, host, () => {
    const address = server?.address();
    const actualPort = typeof address === "object" && address ? address.port : port;
    console.log(`[knowledge] library: ${store.root}`);
    console.log(`[knowledge] api: http://${host}:${actualPort}`);
  });
}

async function shutdown(): Promise<void> {
  if (broadcastTimer) clearTimeout(broadcastTimer);
  if (watcher) await watcher.close();
  for (const client of clients) client.end();
  if (!server) {
    process.exit(0);
    return;
  }
  await new Promise<void>((resolve) => {
    server?.close(() => resolve());
  });
  process.exit(0);
}

process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());

void start().catch((error) => {
  console.error("[knowledge] startup failed", error);
  process.exit(1);
});
