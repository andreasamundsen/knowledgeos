import type { Doc, DocKind } from "./data";
import type { HighlightRecord } from "./highlights";
import type {
  Card,
  CardBatch,
  CardGrade,
  CardQueue,
  CardReviewResult,
  CardScheduleState,
} from "./cards";
import type {
  ProjectMemory,
  ProjectSkill,
  ProjectState,
} from "./project";
import type { ReviewOpenResult, ReviewQueue } from "./review";

export interface CreateDocumentInput {
  title?: string;
  kind?: DocKind;
  content?: string;
  parentId?: string | null;
}

export interface UpdateDocumentInput {
  title?: string;
  kind?: DocKind;
  content?: string;
  parentId?: string | null;
  processed?: boolean;
  baseRevision?: string;
}

export interface CollectionInfo {
  name: string;
  revision: string;
}

interface ErrorPayload {
  error?: string;
  message?: string;
  document?: Doc;
  card?: Card;
  schedule?: CardScheduleState;
}

export class ApiError extends Error {
  status: number;
  payload: ErrorPayload;

  constructor(status: number, payload: ErrorPayload) {
    super(payload.message ?? `Request failed (${status})`);
    this.name = "ApiError";
    this.status = status;
    this.payload = payload;
  }
}

export function apiUrl(path: string): string {
  const base = typeof window !== "undefined" ? window.desktop?.apiBase ?? "" : "";
  return `${base}${path}`;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(apiUrl(path), {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });

  const payload = (await response.json().catch(() => ({}))) as ErrorPayload & T;
  if (!response.ok) {
    throw new ApiError(response.status, payload);
  }
  return payload as T;
}

/**
 * Upload one image as raw bytes. The server validates the file signature and
 * returns the relative Markdown path; the caller inserts that path without
 * ever receiving a filesystem handle.
 */
export async function uploadAttachment(file: File): Promise<string> {
  const response = await fetch(apiUrl("/api/attachments"), {
    method: "POST",
    headers: {
      "Content-Type": file.type || "application/octet-stream",
    },
    body: file,
  });
  const payload = (await response.json().catch(() => ({}))) as ErrorPayload & {
    path?: string;
  };
  if (!response.ok) {
    throw new ApiError(response.status, payload);
  }
  if (typeof payload.path !== "string" || !payload.path.startsWith("attachments/")) {
    throw new Error("The image upload did not return a usable path.");
  }
  // Markdown files live in documents/, so a link written into one of them must
  // walk up one level to reach the bundle-owned attachments/ directory.
  return `../${payload.path}`;
}

export async function listDocuments(): Promise<Doc[]> {
  const payload = await request<{ documents: Doc[] }>("/api/documents");
  return payload.documents;
}

export async function listHighlights(): Promise<HighlightRecord[]> {
  const payload = await request<{ highlights: HighlightRecord[] }>("/api/highlights");
  return payload.highlights;
}

export async function getCollection(): Promise<CollectionInfo> {
  const payload = await request<{ collection: CollectionInfo }>("/api/collection");
  return payload.collection;
}

export async function renameCollection(
  name: string,
  baseRevision?: string,
): Promise<CollectionInfo> {
  const payload = await request<{ collection: CollectionInfo }>("/api/collection", {
    method: "PATCH",
    body: JSON.stringify({ name, ...(baseRevision ? { baseRevision } : {}) }),
  });
  return payload.collection;
}

export async function getDocument(id: string): Promise<Doc> {
  const payload = await request<{ document: Doc }>(`/api/documents/${encodeURIComponent(id)}`);
  return payload.document;
}

export async function createDocument(input: CreateDocumentInput = {}): Promise<Doc> {
  const payload = await request<{ document: Doc }>("/api/documents", {
    method: "POST",
    body: JSON.stringify(input),
  });
  return payload.document;
}

export async function updateDocument(id: string, input: UpdateDocumentInput): Promise<Doc> {
  const payload = await request<{ document: Doc }>(`/api/documents/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(input),
  });
  return payload.document;
}

export async function deleteDocument(id: string): Promise<Doc> {
  const payload = await request<{ document: Doc }>(`/api/documents/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
  return payload.document;
}

export interface ExtractDocumentInput {
  quote: string;
  title?: string;
  heading?: string;
  baseRevision?: string;
}

export interface ExtractDocumentResult {
  document: Doc;
  highlight: HighlightRecord;
}

export async function extractDocument(
  sourceId: string,
  input: ExtractDocumentInput,
): Promise<ExtractDocumentResult> {
  return request<ExtractDocumentResult>(
    `/api/documents/${encodeURIComponent(sourceId)}/extract`,
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );
}

export async function getReviewQueue(): Promise<ReviewQueue> {
  return request<ReviewQueue>("/api/review/queue");
}

export async function openReviewTopic(id: string): Promise<ReviewOpenResult> {
  return request<ReviewOpenResult>(`/api/review/${encodeURIComponent(id)}/open`, {
    method: "POST",
  });
}

export async function listCards(): Promise<Card[]> {
  const payload = await request<{ cards: Card[] }>("/api/cards");
  return payload.cards;
}

export async function getCardQueue(): Promise<CardQueue> {
  return request<CardQueue>("/api/cards/queue");
}

export interface CreateCardInput {
  question: string;
  answer: string;
  parentId?: string | null;
}

export interface CreateCardResult {
  cards: Card[];
  batch: CardBatch;
}

export async function createCard(input: CreateCardInput): Promise<CreateCardResult> {
  return request<CreateCardResult>("/api/cards", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export interface UpdateCardInput {
  question?: string;
  answer?: string;
  parentId?: string | null;
  baseRevision: string;
}

export async function updateCard(id: string, input: UpdateCardInput): Promise<Card> {
  const payload = await request<{ card: Card }>(
    `/api/cards/${encodeURIComponent(id)}`,
    {
      method: "PATCH",
      body: JSON.stringify(input),
    },
  );
  return payload.card;
}

export async function deleteCard(id: string, baseRevision: string): Promise<Card> {
  const payload = await request<{ card: Card }>(
    `/api/cards/${encodeURIComponent(id)}`,
    {
      method: "DELETE",
      body: JSON.stringify({ baseRevision }),
    },
  );
  return payload.card;
}

export async function reviewCard(
  id: string,
  grade: CardGrade,
): Promise<CardReviewResult> {
  return request<CardReviewResult>(
    `/api/cards/${encodeURIComponent(id)}/review`,
    {
      method: "POST",
      body: JSON.stringify({ grade }),
    },
  );
}

export interface DraftCardsInput {
  sourceId: string;
  baseRevision: string;
  quote: string;
  heading?: string;
}

export interface DraftCardsResult {
  source: { id: string; label: string; revision: string };
  cards: Card[];
  batch: CardBatch;
}

export async function draftCards(input: DraftCardsInput): Promise<DraftCardsResult> {
  return request<DraftCardsResult>("/api/cards/draft", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export interface GenerateExtractCardsInput {
  sourceId: string;
  baseRevision: string;
}

export interface GenerateExtractCardsResult {
  source: { id: string; label: string; revision: string };
  cards: Card[];
  batch: CardBatch | null;
}

export async function generateExtractCards(
  input: GenerateExtractCardsInput,
): Promise<GenerateExtractCardsResult> {
  return request<GenerateExtractCardsResult>("/api/cards/extract", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function undoCardBatch(
  batchId: string,
): Promise<{ removed: number; edit: unknown }> {
  return request<{ removed: number; edit: unknown }>(
    `/api/cards/batches/${encodeURIComponent(batchId)}/undo`,
    { method: "POST" },
  );
}

export async function getProject(): Promise<ProjectState> {
  return request<ProjectState>("/api/project");
}

export interface ProjectMemoryInput {
  content: string;
  baseRevision?: string;
}

export async function updateProjectMemory(
  input: ProjectMemoryInput,
): Promise<ProjectMemory> {
  const payload = await request<{ memory: ProjectMemory }>("/api/project/memory", {
    method: "PUT",
    body: JSON.stringify(input),
  });
  return payload.memory;
}

export interface ProjectSkillInput {
  name: string;
  description?: string;
  content: string;
  baseRevision?: string;
}

export async function getProjectSkill(id: string): Promise<ProjectSkill> {
  const payload = await request<{ skill: ProjectSkill }>(
    `/api/project/skills/${encodeURIComponent(id)}`,
  );
  return payload.skill;
}

export async function createProjectSkill(
  input: ProjectSkillInput,
): Promise<ProjectSkill> {
  const payload = await request<{ skill: ProjectSkill }>("/api/project/skills", {
    method: "POST",
    body: JSON.stringify(input),
  });
  return payload.skill;
}

export async function updateProjectSkill(
  id: string,
  input: ProjectSkillInput,
): Promise<ProjectSkill> {
  const payload = await request<{ skill: ProjectSkill }>(
    `/api/project/skills/${encodeURIComponent(id)}`,
    {
      method: "PATCH",
      body: JSON.stringify(input),
    },
  );
  return payload.skill;
}

export async function deleteProjectSkill(
  id: string,
  baseRevision?: string,
): Promise<ProjectSkill> {
  const payload = await request<{ skill: ProjectSkill }>(
    `/api/project/skills/${encodeURIComponent(id)}`,
    {
      method: "DELETE",
      body: JSON.stringify(baseRevision ? { baseRevision } : {}),
    },
  );
  return payload.skill;
}

export async function health(): Promise<{
  ok: boolean;
  bundle: string;
  documents: number;
  llm?: { configured: boolean; model: string | null };
}> {
  return request("/api/health");
}

export interface ModelStatus {
  connected: boolean;
  baseUrl: string | null;
  model: string | null;
  source: "session" | "saved" | "environment" | "none";
}

export async function getModelStatus(): Promise<ModelStatus> {
  const payload = await request<{ status: ModelStatus }>("/api/model");
  return payload.status;
}

export interface ConnectModelInput {
  baseUrl: string;
  model: string;
  apiKey: string;
}

export async function connectModel(input: ConnectModelInput): Promise<ModelStatus> {
  const payload = await request<{ status: ModelStatus }>("/api/model/connect", {
    method: "POST",
    body: JSON.stringify(input),
  });
  return payload.status;
}

export async function disconnectModel(): Promise<ModelStatus> {
  const payload = await request<{ status: ModelStatus }>("/api/model/disconnect", {
    method: "POST",
  });
  return payload.status;
}

export interface ModelListResult {
  ok: boolean;
  models: string[];
  message?: string;
}

export async function listModels(input: {
  baseUrl: string;
  apiKey: string;
}): Promise<ModelListResult> {
  return request<ModelListResult>("/api/model/models", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export interface ChatHistoryTurn {
  role: "user" | "assistant";
  text: string;
}

export interface ChatCitationPayload {
  index: number;
  docId: string;
  title: string;
  fileName: string;
  heading: string;
  quote: string;
  revision: string;
}

export type ChatMode = "agent" | "error" | "general" | "model" | "extractive";

export interface ChatRequest {
  question: string;
  activeDocId?: string;
  history?: ChatHistoryTurn[];
}

export type ChatEditAction = "create" | "append" | "replace" | "extract" | "cards";

export interface ChatEditPayload {
  id: string;
  action: ChatEditAction;
  target?: "document" | "cards";
  docId: string;
  label: string;
  revision: string;
}

export interface UndoEditResult {
  document: Doc | null;
  edit: {
    id: string;
    docId: string;
    action: ChatEditAction;
    label: string;
    status: "undone";
  };
}

export type ChatToolPayload =
  | {
      phase: "start";
      id: string;
      name: string;
      label: string;
    }
  | {
      phase: "result";
      id: string;
      name: string;
      ok: boolean;
      summary: string;
    };

export type ChatStreamEvent =
  | {
      event: "meta";
      data: { mode: ChatMode; model: string | null; citations: ChatCitationPayload[] };
    }
  | { event: "delta"; data: { text: string } }
  | { event: "tool"; data: ChatToolPayload }
  | { event: "edit"; data: ChatEditPayload }
  | { event: "sources"; data: { citations: ChatCitationPayload[] } }
  | {
      event: "done";
      data: { ok: boolean; mode: ChatMode; chars: number; toolCalls?: number };
    }
  | { event: "error"; data: { message: string; code?: string } };

export async function undoEdit(editId: string): Promise<UndoEditResult> {
  return request<UndoEditResult>(`/api/edits/${encodeURIComponent(editId)}/undo`, {
    method: "POST",
  });
}

export async function streamChat(
  input: ChatRequest,
  onEvent: (event: ChatStreamEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const response = await fetch(apiUrl("/api/chat"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
    signal,
  });

  if (!response.ok) {
    const payload = (await response.json().catch(() => ({}))) as ErrorPayload;
    throw new ApiError(response.status, payload);
  }
  if (!response.body) throw new Error("The assistant returned an empty stream.");

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  const emit = (raw: string): boolean => {
    const lines = raw.split("\n");
    let event = "message";
    const dataLines: string[] = [];
    for (const line of lines) {
      const clean = line.replace(/\r$/, "");
      if (clean.startsWith("event:")) event = clean.slice(6).trim();
      else if (clean.startsWith("data:")) dataLines.push(clean.slice(5).trimStart());
    }
    if (dataLines.length === 0) return true;

    let payload: unknown;
    try {
      payload = JSON.parse(dataLines.join("\n"));
    } catch {
      return true;
    }

    if (event === "meta") {
      const meta = payload as {
        mode?: unknown;
        model?: unknown;
        citations?: unknown;
      };
      if (
        meta.mode === "agent" ||
        meta.mode === "error" ||
        meta.mode === "general" ||
        meta.mode === "model" ||
        meta.mode === "extractive"
      ) {
        onEvent({
          event: "meta",
          data: {
            mode: meta.mode,
            model: typeof meta.model === "string" ? meta.model : null,
            citations: Array.isArray(meta.citations)
              ? (meta.citations as ChatCitationPayload[])
              : [],
          },
        });
      }
    } else if (event === "delta") {
      const delta = payload as { text?: unknown };
      if (typeof delta.text === "string") {
        onEvent({ event: "delta", data: { text: delta.text } });
      }
    } else if (event === "tool") {
      const tool = payload as {
        phase?: unknown;
        id?: unknown;
        name?: unknown;
        label?: unknown;
        ok?: unknown;
        summary?: unknown;
      };
      if (
        tool.phase === "start" &&
        typeof tool.id === "string" &&
        typeof tool.name === "string" &&
        typeof tool.label === "string"
      ) {
        onEvent({
          event: "tool",
          data: {
            phase: "start",
            id: tool.id,
            name: tool.name,
            label: tool.label,
          },
        });
      } else if (
        tool.phase === "result" &&
        typeof tool.id === "string" &&
        typeof tool.name === "string"
      ) {
        onEvent({
          event: "tool",
          data: {
            phase: "result",
            id: tool.id,
            name: tool.name,
            ok: tool.ok === true,
            summary: typeof tool.summary === "string" ? tool.summary : "",
          },
        });
      }
    } else if (event === "edit") {
      const edit = payload as {
        id?: unknown;
        action?: unknown;
        target?: unknown;
        docId?: unknown;
        label?: unknown;
        revision?: unknown;
      };
      if (
        typeof edit.id === "string" &&
        (edit.action === "create" ||
          edit.action === "append" ||
          edit.action === "replace" ||
          edit.action === "extract" ||
          edit.action === "cards") &&
        typeof edit.docId === "string" &&
        typeof edit.label === "string" &&
        typeof edit.revision === "string"
      ) {
        onEvent({
          event: "edit",
          data: {
            id: edit.id,
            action: edit.action,
            ...(edit.target === "cards" || edit.target === "document"
              ? { target: edit.target }
              : {}),
            docId: edit.docId,
            label: edit.label,
            revision: edit.revision,
          },
        });
      }
    } else if (event === "sources") {
      const sources = payload as { citations?: unknown };
      if (Array.isArray(sources.citations)) {
        onEvent({
          event: "sources",
          data: { citations: sources.citations as ChatCitationPayload[] },
        });
      }
    } else if (event === "done") {
      const done = payload as { mode?: unknown; chars?: unknown; toolCalls?: unknown };
      onEvent({
        event: "done",
        data: {
          ok: true,
          mode:
            done.mode === "agent"
              ? "agent"
              : done.mode === "extractive"
                ? "extractive"
                : done.mode === "general"
                  ? "general"
                  : "model",
          chars: typeof done.chars === "number" ? done.chars : 0,
          toolCalls: typeof done.toolCalls === "number" ? done.toolCalls : undefined,
        },
      });
    } else if (event === "error") {
      const failure = payload as { message?: unknown; code?: unknown };
      onEvent({
        event: "error",
        data: {
          message:
            typeof failure.message === "string"
              ? failure.message
              : "The assistant failed.",
          code: typeof failure.code === "string" ? failure.code : undefined,
        },
      });
      return false;
    }
    return true;
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let boundary = buffer.indexOf("\n\n");
      while (boundary >= 0) {
        const raw = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        if (!emit(raw)) return;
        boundary = buffer.indexOf("\n\n");
      }
    }
    if (buffer.trim()) emit(buffer);
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}
