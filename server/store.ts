import crypto from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import matter from "gray-matter";
import { seedDocs, slugifyFile, markdownToPlain, documentLabel, titleFromSelection, COLLECTION_ROOT_ID, type Doc, type DocKind, type DocSource } from "../src/data";
import type { HighlightDraft } from "../src/highlights";

const KINDS: DocKind[] = ["Note", "Proposition", "Source", "Guide", "Topic"];

const INDEX_MD = `---
okf_version: "0.3"
title: "Knowledge OS library"
description: "A local library of notes, propositions, and sources."
license: "CC-BY-4.0"
---

# Knowledge OS

A local, file-backed knowledge library.

- [Documents](documents/)
`;

export interface StoredDoc extends Omit<Doc, "revision"> {
  revision: string;
  fileName: string;
  frontmatter: Record<string, unknown>;
}

export interface CreateInput {
  title?: string;
  kind?: DocKind;
  content?: string;
  parentId?: string | null;
}

export interface UpdateInput {
  title?: string;
  kind?: DocKind;
  content?: string;
  parentId?: string | null;
  processed?: boolean;
  baseRevision?: string;
}

export interface MigrateLegacyExtractInput {
  /** Fill navigation only when the document has no explicit parent. */
  parentId?: string;
  /** Remove the old child-owned source block after sidecar backfill. */
  stripSource?: boolean;
}

export interface ExtractInput {
  quote: string;
  title?: string;
  heading?: string;
  baseRevision?: string;
}

export interface ExtractResult {
  document: StoredDoc;
  highlight: HighlightDraft;
}

export class NotFoundError extends Error {
  status = 404;
}

export class ConflictError extends Error {
  status = 409;

  constructor(public current: StoredDoc) {
    super("Document changed on disk");
  }
}

export class ValidationError extends Error {
  status = 400;
}

export interface CollectionInfo {
  name: string;
  revision: string;
}

export class CollectionConflictError extends Error {
  status = 409;

  constructor(public current: CollectionInfo) {
    super("Collection changed on disk");
  }
}

const COLLECTION_NAME_LIMIT = 120;

function hash(text: string): string {
  return crypto.createHash("sha256").update(text).digest("hex");
}

function normalizeSelection(text: string): string {
  return text.replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Recover the source Markdown for a selected plain-text quote.
 *
 * The editor hands us selection.toString(), which intentionally collapses
 * line breaks and Markdown markers. Writing that string straight into the
 * child document loses headings and block spacing. Match the quote against
 * individual source lines instead. When a selection covers whole lines, keep
 * their original Markdown so headings, lists, emphasis, and paragraph breaks
 * survive; partial-line selections keep the existing plain-text behavior.
 */
function markdownForSelection(source: string, quote: string): string {
  const normalizedQuote = normalizeSelection(quote);
  if (!normalizedQuote) return quote;

  const lines = source.split("\n");
  const segments: {
    lineStart: number;
    lineEnd: number;
    plain: string;
    start: number;
    end: number;
  }[] = [];
  let lineStart = 0;
  let normalizedCursor = 0;

  for (const line of lines) {
    const lineEnd = lineStart + line.length;
    const plain = normalizeSelection(markdownToPlain(line));
    if (plain) {
      segments.push({
        lineStart,
        lineEnd,
        plain,
        start: normalizedCursor,
        end: normalizedCursor + plain.length,
      });
      normalizedCursor += plain.length + 1;
    }
    lineStart = lineEnd + 1;
  }

  const joined = segments.map((segment) => segment.plain).join(" ");
  const quoteMatch = new RegExp(escapeRegExp(normalizedQuote), "i").exec(joined);
  if (!quoteMatch) return quote;
  const quoteStart = quoteMatch.index;
  const quoteEnd = quoteStart + quoteMatch[0].length;

  const first = segments.find(
    (segment) => quoteStart >= segment.start && quoteStart < segment.end,
  );
  const last = [...segments]
    .reverse()
    .find((segment) => quoteEnd > segment.start && quoteEnd <= segment.end);

  if (!first || !last) return quote;

  const startsAtLineStart = quoteStart === first.start;
  const endsAtLineEnd = quoteEnd === last.end;

  if (startsAtLineStart && endsAtLineEnd) {
    return source.slice(first.lineStart, last.lineEnd).trim();
  }

  // Keep a complete leading block (for example a heading) when the selection
  // continues into a later line. Otherwise the quote is a partial line, so
  // preserve the existing exact plain-text extraction.
  if (startsAtLineStart) {
    const tail = normalizedQuote.slice(last.start - quoteStart);
    return `${source.slice(first.lineStart, last.lineStart)}${tail}`.trim();
  }

  return quote;
}

function toIso(value: unknown, fallback: string): string {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString();
  }
  if (typeof value === "string") {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  return fallback;
}

function normalizeKind(value: unknown): DocKind {
  const raw = String(value ?? "").toLowerCase();
  return KINDS.find((kind) => kind.toLowerCase() === raw) ?? "Note";
}

function titleFromFileName(fileName: string): string {
  return fileName
    .replace(/\.md$/i, "")
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function publicDoc(doc: StoredDoc): Doc {
  const { frontmatter: _frontmatter, ...rest } = doc;
  return rest;
}

export { publicDoc };

function parseSource(value: unknown): DocSource | undefined {
  if (!value || typeof value !== "object") return undefined;
  const item = value as Record<string, unknown>;
  if (typeof item.id !== "string" || !item.id) return undefined;
  const selectorRaw = item.selector;
  let selector: DocSource["selector"];
  if (selectorRaw && typeof selectorRaw === "object") {
    const raw = selectorRaw as Record<string, unknown>;
    if (typeof raw.quote === "string" && raw.quote) {
      selector = {
        quote: raw.quote,
        prefix: typeof raw.prefix === "string" ? raw.prefix : undefined,
        suffix: typeof raw.suffix === "string" ? raw.suffix : undefined,
        heading: typeof raw.heading === "string" && raw.heading ? raw.heading : undefined,
      };
    }
  }
  return {
    id: item.id,
    title: typeof item.title === "string" && item.title ? item.title : "Untitled source",
    fileName: typeof item.fileName === "string" ? item.fileName : undefined,
    revision: typeof item.revision === "string" ? item.revision : undefined,
    selector,
  };
}

export class BundleStore {
  readonly root: string;
  readonly documentsDir: string;
  private writes: Promise<unknown> = Promise.resolve();

  constructor(root: string) {
    this.root = path.resolve(root);
    this.documentsDir = path.join(this.root, "documents");
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.writes.then(task, task);
    this.writes = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async init(): Promise<void> {
    await fs.mkdir(this.documentsDir, { recursive: true });
    const indexPath = path.join(this.root, "index.md");
    if (!(await exists(indexPath))) {
      await atomicWrite(indexPath, INDEX_MD);
      await this.seed();
    }
  }

  async getCollection(): Promise<CollectionInfo> {
    const indexPath = path.join(this.root, "index.md");
    let raw: string;
    try {
      raw = await fs.readFile(indexPath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      raw = INDEX_MD;
    }
    const parsed = matter(raw);
    const name =
      typeof parsed.data.title === "string" && parsed.data.title.trim()
        ? parsed.data.title.trim()
        : "Untitled collection";
    return { name, revision: hash(raw) };
  }

  async renameCollection(input: {
    name: unknown;
    baseRevision?: unknown;
  }): Promise<CollectionInfo> {
    const name = typeof input.name === "string" ? input.name.trim() : "";
    if (!name) throw new ValidationError("A collection name is required.");
    if (name.length > COLLECTION_NAME_LIMIT) {
      throw new ValidationError(
        `Collection names are limited to ${COLLECTION_NAME_LIMIT} characters.`,
      );
    }

    return this.enqueue(async () => {
      const indexPath = path.join(this.root, "index.md");
      let raw: string;
      try {
        raw = await fs.readFile(indexPath, "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        raw = INDEX_MD;
      }
      const revision = hash(raw);
      if (
        typeof input.baseRevision === "string" &&
        input.baseRevision &&
        input.baseRevision !== revision
      ) {
        throw new CollectionConflictError({
          name: (() => {
            const parsed = matter(raw);
            return typeof parsed.data.title === "string" && parsed.data.title.trim()
              ? parsed.data.title.trim()
              : "Untitled collection";
          })(),
          revision,
        });
      }

      const parsed = matter(raw);
      parsed.data.title = name;
      await atomicWrite(indexPath, matter.stringify(parsed.content, parsed.data));
      return { name, revision: hash(await fs.readFile(indexPath, "utf8")) };
    });
  }

  private async seed(): Promise<void> {
    for (const seed of seedDocs) {
      const now = new Date().toISOString();
      const fileName = await this.uniqueFileName(seed.title);
      const frontmatter: Record<string, unknown> = {
        id: seed.id,
        type: seed.kind,
        title: seed.title,
        created: seed.createdAt || now,
        updated: now,
        status: "draft",
      };
      await this.writeDocument(fileName, frontmatter, seed.content);
    }
  }

  private async uniqueFileName(title: string): Promise<string> {
    const base = slugifyFile(title);
    const stem = base.replace(/\.md$/i, "");
    let candidate = base;
    let counter = 2;
    while (await exists(path.join(this.documentsDir, candidate))) {
      candidate = `${stem}-${counter}.md`;
      counter += 1;
    }
    return candidate;
  }

  private async listFiles(): Promise<string[]> {
    const entries = await fs.readdir(this.documentsDir, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".md"))
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b));
  }

  private async readDocument(fileName: string): Promise<StoredDoc> {
    const filePath = path.join(this.documentsDir, fileName);
    const [raw, stat] = await Promise.all([fs.readFile(filePath, "utf8"), fs.stat(filePath)]);
    const parsed = matter(raw);
    const frontmatter = parsed.data as Record<string, unknown>;
    const fallbackTitle = titleFromFileName(fileName);
    const content = parsed.content.replace(/^\r?\n/, "");
    const explicitTitle =
      typeof frontmatter.title === "string" && frontmatter.title.trim()
        ? frontmatter.title.trim()
        : "";
    const source = parseSource(frontmatter.source);
    const kind = normalizeKind(frontmatter.type ?? frontmatter.kind);
    const selector = source?.selector;
    const manualTitle =
      frontmatter.titleManual === true || frontmatter.titleManual === "true";
    const autoQuoteTitle = selector?.quote
      ? titleFromSelection(selector.quote)
      : "";
    const autoHeadingTitle = selector?.heading?.trim().slice(0, 120) || "";
    // Older extracts wrote a generated title into frontmatter. Keep those
    // files readable, but do not let that generated title act as a manual
    // title in the library. New extracts omit title unless explicitly set.
    const legacyAutoTitle =
      kind === "Topic" &&
      Boolean(source) &&
      Boolean(explicitTitle) &&
      !manualTitle &&
      ((Boolean(autoQuoteTitle) && explicitTitle === autoQuoteTitle) ||
        (Boolean(autoHeadingTitle) && explicitTitle === autoHeadingTitle));
    const hasTitle = Boolean(explicitTitle) && !legacyAutoTitle;
    const title = hasTitle ? explicitTitle : documentLabel(content, fallbackTitle);
    const id =
      typeof frontmatter.id === "string" && frontmatter.id
        ? frontmatter.id
        : `doc_${hash(fileName).slice(0, 12)}`;
    const parentId =
      typeof frontmatter.parentId === "string" && frontmatter.parentId.trim()
        ? frontmatter.parentId.trim()
        : undefined;
    const processed =
      frontmatter.processed === true || frontmatter.processed === "true";

    return {
      id,
      title,
      kind,
      content,
      createdAt: toIso(frontmatter.created, stat.birthtime.toISOString()),
      updatedAt: stat.mtime.toISOString(),
      revision: hash(raw),
      status: typeof frontmatter.status === "string" ? frontmatter.status : "draft",
      fileName,
      source,
      hasTitle,
      ...(parentId ? { parentId } : {}),
      ...(processed ? { processed: true } : {}),
      frontmatter,
    };
  }

  async list(): Promise<StoredDoc[]> {
    const files = await this.listFiles();
    const docs = await Promise.all(files.map((fileName) => this.readDocument(fileName)));
    const seen = new Set<string>();
    for (const doc of docs) {
      if (seen.has(doc.id)) {
        throw new ValidationError(`Duplicate document id: ${doc.id}`);
      }
      seen.add(doc.id);
    }
    return docs.sort((a, b) => {
      const byUpdated = b.updatedAt.localeCompare(a.updatedAt);
      return byUpdated !== 0 ? byUpdated : a.title.localeCompare(b.title);
    });
  }

  async get(id: string): Promise<StoredDoc | null> {
    const docs = await this.list();
    return docs.find((doc) => doc.id === id) ?? null;
  }

  async create(input: CreateInput): Promise<StoredDoc> {
    return this.enqueue(async () => {
      const requestedTitle = typeof input.title === "string" ? input.title.trim() : "";
      const content = input.content ?? "";
      const title = requestedTitle || documentLabel(content, "Untitled note");
      const kind = input.kind && KINDS.includes(input.kind) ? input.kind : "Note";
      const parentId =
        typeof input.parentId === "string" && input.parentId.trim()
          ? input.parentId.trim()
          : "";
      const navigationParent =
        parentId === COLLECTION_ROOT_ID ? "" : parentId;
      const now = new Date().toISOString();
      const fileName = await this.uniqueFileName(title);
      const frontmatter: Record<string, unknown> = {
        id: `doc_${crypto.randomUUID()}`,
        type: kind,
        ...(requestedTitle ? { title: requestedTitle } : {}),
        ...(navigationParent ? { parentId: navigationParent } : {}),
        created: now,
        updated: now,
        status: "draft",
      };
      await this.writeDocument(fileName, frontmatter, content);
      return this.readDocument(fileName);
    });
  }

  async extract(sourceId: string, input: ExtractInput): Promise<StoredDoc> {
    const result = await this.extractWithHighlight(sourceId, input);
    return result.document;
  }

  async extractWithHighlight(
    sourceId: string,
    input: ExtractInput,
  ): Promise<ExtractResult> {
    return this.enqueue(async () => {
      const source = await this.get(sourceId);
      if (!source) throw new NotFoundError(`Document not found: ${sourceId}`);
      if (input.baseRevision && input.baseRevision !== source.revision) {
        throw new ConflictError(source);
      }

      const quote = typeof input.quote === "string" ? input.quote.trim() : "";
      if (!quote) throw new ValidationError("Select some text to extract.");
      if (quote.length > 20_000) {
        throw new ValidationError("A topic extract is limited to 20,000 characters.");
      }

      const normalizedQuote = normalizeSelection(markdownToPlain(quote));
      if (!normalizedQuote) {
        throw new ValidationError("The selection no longer matches the source document.");
      }
      const plainSource = markdownToPlain(source.content);
      const quoteMatches = Array.from(
        plainSource.matchAll(new RegExp(escapeRegExp(normalizedQuote), "gi")),
      );
      if (quoteMatches.length === 0) {
        throw new ValidationError("The selection no longer matches the source document.");
      }
      if (quoteMatches.length > 1) {
        throw new ValidationError(
          "The selection appears more than once in the source. Select more surrounding text to disambiguate it.",
        );
      }
      const sourceQuote = normalizeSelection(quoteMatches[0][0]);
      const index = quoteMatches[0].index ?? -1;

      const requestedTitle =
        typeof input.title === "string" ? input.title.trim().slice(0, 120) : "";
      const content = markdownForSelection(source.content, sourceQuote);
      const fileName = await this.uniqueFileName(
        requestedTitle || documentLabel(content, "Extracted topic"),
      );
      const now = new Date().toISOString();
      const selector: DocSource["selector"] = {
        quote: sourceQuote,
        prefix: plainSource.slice(Math.max(0, index - 80), index).trimStart(),
        suffix: plainSource
          .slice(index + sourceQuote.length, index + sourceQuote.length + 80)
          .trimEnd(),
        ...(input.heading?.trim() ? { heading: input.heading.trim() } : {}),
      };
      const childId = `doc_${crypto.randomUUID()}`;
      const frontmatter: Record<string, unknown> = {
        id: childId,
        type: "Topic",
        ...(requestedTitle ? { title: requestedTitle, titleManual: true } : {}),
        created: now,
        updated: now,
        status: "draft",
        parentId: source.id,
      };
      await this.writeDocument(fileName, frontmatter, content);
      const document = await this.readDocument(fileName);

      return {
        document,
        highlight: {
          parentId: source.id,
          childId,
          quote: sourceQuote,
          ...(selector.prefix ? { prefix: selector.prefix } : {}),
          ...(selector.suffix ? { suffix: selector.suffix } : {}),
          ...(selector.heading ? { heading: selector.heading } : {}),
          parentRevision: source.revision,
        },
      };
    });
  }

  async update(id: string, input: UpdateInput): Promise<StoredDoc> {
    return this.enqueue(async () => {
      const current = await this.get(id);
      if (!current) throw new NotFoundError(`Document not found: ${id}`);
      if (input.baseRevision && input.baseRevision !== current.revision) {
        throw new ConflictError(current);
      }

      const content = input.content !== undefined ? input.content : current.content;
      const kind = input.kind && KINDS.includes(input.kind) ? input.kind : null;
      const frontmatter: Record<string, unknown> = {
        ...current.frontmatter,
        id: current.id,
        type: kind ?? current.frontmatter.type ?? current.kind,
        created: current.createdAt,
        updated: new Date().toISOString(),
      };
      if (input.title !== undefined) {
        const requestedTitle = input.title.trim();
        if (requestedTitle) {
          frontmatter.title = requestedTitle;
          frontmatter.titleManual = true;
        } else {
          delete frontmatter.title;
          delete frontmatter.titleManual;
        }
      }
      if (input.parentId !== undefined) {
        const requestedParent =
          typeof input.parentId === "string" ? input.parentId.trim() : "";
        const navigationParent =
          requestedParent === COLLECTION_ROOT_ID ? "" : requestedParent;
        if (navigationParent) {
          frontmatter.parentId = navigationParent;
        } else {
          delete frontmatter.parentId;
        }
      }
      if (input.processed !== undefined) {
        if (input.processed === true) {
          frontmatter.processed = true;
        } else {
          delete frontmatter.processed;
        }
      }
      if (typeof frontmatter.status !== "string") frontmatter.status = "draft";

      await this.writeDocument(current.fileName, frontmatter, content);
      return this.readDocument(current.fileName);
    });
  }

  async migrateLegacyExtract(
    id: string,
    input: MigrateLegacyExtractInput,
  ): Promise<StoredDoc> {
    return this.enqueue(async () => {
      const current = await this.get(id);
      if (!current) throw new NotFoundError(`Document not found: ${id}`);
      const frontmatter: Record<string, unknown> = { ...current.frontmatter };
      let changed = false;

      const requestedParent =
        typeof input.parentId === "string" ? input.parentId.trim() : "";
      const navigationParent =
        requestedParent === COLLECTION_ROOT_ID ? "" : requestedParent;
      if (!current.parentId && navigationParent) {
        frontmatter.parentId = navigationParent;
        changed = true;
      }

      if (input.stripSource && current.source) {
        const explicitTitle =
          typeof frontmatter.title === "string" && frontmatter.title.trim()
            ? frontmatter.title.trim()
            : "";
        const manualTitle =
          frontmatter.titleManual === true || frontmatter.titleManual === "true";
        const selector = current.source.selector;
        const autoQuoteTitle = selector?.quote
          ? titleFromSelection(selector.quote)
          : "";
        const autoHeadingTitle = selector?.heading?.trim().slice(0, 120) || "";
        const legacyAutoTitle =
          current.kind === "Topic" &&
          Boolean(explicitTitle) &&
          !manualTitle &&
          ((Boolean(autoQuoteTitle) && explicitTitle === autoQuoteTitle) ||
            (Boolean(autoHeadingTitle) && explicitTitle === autoHeadingTitle));
        if (legacyAutoTitle) {
          delete frontmatter.title;
          delete frontmatter.titleManual;
        }
        delete frontmatter.source;
        changed = true;
      }

      if (!changed) return current;
      frontmatter.updated = new Date().toISOString();
      await this.writeDocument(current.fileName, frontmatter, current.content);
      return this.readDocument(current.fileName);
    });
  }

  async remove(id: string, baseRevision?: string): Promise<StoredDoc> {
    return this.enqueue(async () => {
      const current = await this.get(id);
      if (!current) throw new NotFoundError(`Document not found: ${id}`);
      if (baseRevision && baseRevision !== current.revision) {
        throw new ConflictError(current);
      }
      try {
        await fs.unlink(path.join(this.documentsDir, current.fileName));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          throw new NotFoundError(`Document not found: ${id}`);
        }
        throw error;
      }
      return current;
    });
  }

  private async writeDocument(
    fileName: string,
    frontmatter: Record<string, unknown>,
    content: string,
  ): Promise<void> {
    const filePath = path.join(this.documentsDir, fileName);
    const body = content.endsWith("\n") ? content : `${content}\n`;
    const raw = matter.stringify(body, frontmatter);
    await atomicWrite(filePath, raw);
  }
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function atomicWrite(filePath: string, content: string): Promise<void> {
  const temporary = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  await fs.writeFile(temporary, content, "utf8");
  try {
    await fs.rename(temporary, filePath);
  } catch (error) {
    await fs.rm(temporary, { force: true });
    throw error;
  }
}
