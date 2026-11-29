import { documentTitle, type DocKind } from "../../src/data";
import {
  BundleStore,
  ConflictError,
  NotFoundError,
  ValidationError,
  type StoredDoc,
} from "../store";
import { EditHistory, type EditAction } from "../edits";
import { HighlightStore } from "../highlights";

export const MAX_WRITE_CHARS = 100_000;

const KINDS: DocKind[] = ["Note", "Proposition", "Source", "Guide", "Topic"];

export interface WriteResult {
  action: EditAction;
  document: StoredDoc;
  editId: string;
}

export interface CreateWriteInput {
  title?: string;
  kind?: DocKind;
  content: string;
}

export interface AppendWriteInput {
  id: string;
  content: string;
  baseRevision: string;
}

export interface ExtractWriteInput {
  sourceId: string;
  quote: string;
  title?: string;
  heading?: string;
  baseRevision: string;
}

export interface ReplaceWriteInput {
  id: string;
  oldText: string;
  newText: string;
  baseRevision: string;
}

export class AgentWrites {
  constructor(
    private readonly store: BundleStore,
    private readonly history: EditHistory,
    private readonly highlights?: HighlightStore,
  ) {}

  async create(input: CreateWriteInput): Promise<WriteResult> {
    const content = requireContent(input.content, "content");
    const title = input.title?.trim() || undefined;
    const kind = input.kind && KINDS.includes(input.kind) ? input.kind : "Note";

    const document = await this.store.create({
      content,
      ...(title ? { title } : {}),
      kind,
    });

    let staged;
    try {
      staged = await this.history.stage({
        docId: document.id,
        action: "create",
        label: labelFor(document),
        before: null,
      });
      await this.history.commit(staged.record.id, document.revision);
    } catch (error) {
      await this.history.discard(staged?.record.id ?? "").catch(() => undefined);
      await this.store.remove(document.id).catch(() => undefined);
      throw error;
    }

    return { action: "create", document, editId: staged.record.id };
  }

  async extract(input: ExtractWriteInput): Promise<WriteResult> {
    const source = await this.requireCurrent(input.sourceId);
    assertRevision(source, input.baseRevision);

    const extracted = await this.store.extractWithHighlight(source.id, {
      quote: input.quote,
      ...(input.title?.trim() ? { title: input.title.trim() } : {}),
      ...(input.heading?.trim() ? { heading: input.heading.trim() } : {}),
      baseRevision: source.revision,
    });
    const document = extracted.document;

    let staged;
    let highlightId: string | null = null;
    try {
      if (this.highlights) {
        const highlight = await this.highlights.create(extracted.highlight);
        highlightId = highlight.id;
      }
      staged = await this.history.stage({
        docId: document.id,
        action: "extract",
        label: labelFor(document),
        before: null,
      });
      await this.history.commit(staged.record.id, document.revision);
    } catch (error) {
      if (highlightId) {
        await this.highlights?.remove(highlightId).catch(() => undefined);
      }
      await this.history.discard(staged?.record.id ?? "").catch(() => undefined);
      await this.store.remove(document.id).catch(() => undefined);
      throw error;
    }

    return { action: "extract", document, editId: staged.record.id };
  }

  async append(input: AppendWriteInput): Promise<WriteResult> {
    const current = await this.requireCurrent(input.id);
    assertRevision(current, input.baseRevision);
    const addition = input.content.trim();
    if (!addition) throw new ValidationError("Appended content cannot be empty.");
    if (addition.length > MAX_WRITE_CHARS) {
      throw new ValidationError(`Appended content is limited to ${MAX_WRITE_CHARS} characters.`);
    }

    const base = current.content.trimEnd();
    const next = base ? `${base}\n\n${addition}` : addition;
    return this.applyUpdate(current, "append", next);
  }

  async replace(input: ReplaceWriteInput): Promise<WriteResult> {
    const current = await this.requireCurrent(input.id);
    assertRevision(current, input.baseRevision);

    if (!input.oldText.trim()) {
      throw new ValidationError("oldText must be a non-empty exact quote.");
    }
    if (input.oldText.length > MAX_WRITE_CHARS || input.newText.length > MAX_WRITE_CHARS) {
      throw new ValidationError(`Each replacement side is limited to ${MAX_WRITE_CHARS} characters.`);
    }

    const first = current.content.indexOf(input.oldText);
    if (first < 0) {
      throw new ValidationError(
        "oldText was not found exactly in the document. Read the document and quote the passage exactly.",
      );
    }
    if (current.content.indexOf(input.oldText, first + input.oldText.length) >= 0) {
      throw new ValidationError(
        "oldText appears more than once. Include more surrounding text so the replacement is unique.",
      );
    }

    const next =
      current.content.slice(0, first) +
      input.newText +
      current.content.slice(first + input.oldText.length);
    if (next === current.content) {
      throw new ValidationError("The replacement would not change the document.");
    }
    return this.applyUpdate(current, "replace", next);
  }

  private async requireCurrent(id: string): Promise<StoredDoc> {
    const document = await this.store.get(id);
    if (!document) throw new NotFoundError(`Document not found: ${id}`);
    return document;
  }

  private async applyUpdate(
    current: StoredDoc,
    action: "append" | "replace",
    next: string,
  ): Promise<WriteResult> {
    const staged = await this.history.stage({
      docId: current.id,
      action,
      label: labelFor(current),
      before: current,
    });

    let document: StoredDoc;
    try {
      document = await this.store.update(current.id, {
        content: next,
        baseRevision: current.revision,
      });
    } catch (error) {
      await this.history.discard(staged.record.id).catch(() => undefined);
      throw error;
    }

    await this.history.commit(staged.record.id, document.revision);
    return { action, document, editId: staged.record.id };
  }
}

function requireContent(value: string, name: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new ValidationError(`${name} must be a non-empty string.`);
  }
  if (value.length > MAX_WRITE_CHARS) {
    throw new ValidationError(`${name} is limited to ${MAX_WRITE_CHARS} characters.`);
  }
  return value;
}

function assertRevision(document: StoredDoc, baseRevision: string): void {
  if (!baseRevision) {
    throw new ValidationError(
      "baseRevision is required. Read the document immediately before editing it.",
    );
  }
  if (document.revision !== baseRevision) {
    throw new ConflictError(document);
  }
}

function labelFor(document: StoredDoc): string {
  return documentTitle(document, "Untitled");
}
