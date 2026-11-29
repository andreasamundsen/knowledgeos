import crypto from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { HighlightDraft, HighlightRecord } from "../src/highlights";
import { ValidationError } from "./store";

function requiredText(value: unknown, name: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new ValidationError(`${name} is required.`);
  }
  return value.trim();
}

function optionalText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function parseHighlight(value: unknown): HighlightRecord | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const item = value as Record<string, unknown>;
  const required = ["id", "parentId", "childId", "quote", "createdAt"] as const;
  if (required.some((field) => typeof item[field] !== "string" || !item[field])) {
    return null;
  }

  const prefix = optionalText(item.prefix);
  const suffix = optionalText(item.suffix);
  const heading = optionalText(item.heading);
  const parentRevision = optionalText(item.parentRevision);

  return {
    id: item.id as string,
    parentId: item.parentId as string,
    childId: item.childId as string,
    quote: item.quote as string,
    ...(prefix ? { prefix } : {}),
    ...(suffix ? { suffix } : {}),
    ...(heading ? { heading } : {}),
    ...(parentRevision ? { parentRevision } : {}),
    createdAt: item.createdAt as string,
  };
}

/**
 * Append/read a parent-owned highlight index in the collection bundle.
 *
 * This is intentionally a sidecar rather than Markdown frontmatter: the
 * source document remains clean in external editors, while its extraction
 * anchors stay available to the app.
 */
export class HighlightStore {
  readonly path: string;
  private writes: Promise<unknown> = Promise.resolve();

  constructor(readonly root: string) {
    this.path = path.join(root, "highlights.jsonl");
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const next = this.writes.then(work, work);
    this.writes = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  async list(): Promise<HighlightRecord[]> {
    return this.enqueue(async () => this.readUnlocked());
  }

  async listForParent(parentId: string): Promise<HighlightRecord[]> {
    return (await this.list()).filter((highlight) => highlight.parentId === parentId);
  }

  async create(draft: HighlightDraft): Promise<HighlightRecord> {
    const parentId = requiredText(draft.parentId, "parentId");
    const childId = requiredText(draft.childId, "childId");
    const quote = requiredText(draft.quote, "quote");
    const prefix = optionalText(draft.prefix);
    const suffix = optionalText(draft.suffix);
    const heading = optionalText(draft.heading);
    const parentRevision = optionalText(draft.parentRevision);

    const record: HighlightRecord = {
      id: `hl_${crypto.randomUUID()}`,
      parentId,
      childId,
      quote,
      ...(prefix ? { prefix } : {}),
      ...(suffix ? { suffix } : {}),
      ...(heading ? { heading } : {}),
      ...(parentRevision ? { parentRevision } : {}),
      createdAt: new Date().toISOString(),
    };

    return this.enqueue(async () => {
      const existing = await this.readUnlocked();
      await this.writeUnlocked([...existing, record]);
      return record;
    });
  }

  async remove(id: string): Promise<boolean> {
    return this.enqueue(async () => {
      const existing = await this.readUnlocked();
      const kept = existing.filter((highlight) => highlight.id !== id);
      if (kept.length === existing.length) return false;
      await this.writeUnlocked(kept);
      return true;
    });
  }

  async removeForDocument(documentId: string): Promise<number> {
    return this.enqueue(async () => {
      const existing = await this.readUnlocked();
      const kept = existing.filter(
        (highlight) =>
          highlight.parentId !== documentId && highlight.childId !== documentId,
      );
      const removed = existing.length - kept.length;
      if (removed > 0) await this.writeUnlocked(kept);
      return removed;
    });
  }

  private async readUnlocked(): Promise<HighlightRecord[]> {
    let raw: string;
    try {
      raw = await fs.readFile(this.path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }

    const highlights: HighlightRecord[] = [];
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const parsed = parseHighlight(JSON.parse(line));
        if (parsed) highlights.push(parsed);
      } catch {
        /* Skip one malformed line rather than discarding the whole index. */
      }
    }
    return highlights.sort(
      (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
    );
  }

  private async writeUnlocked(highlights: HighlightRecord[]): Promise<void> {
    await fs.mkdir(this.root, { recursive: true });
    const temp = `${this.path}.${process.pid}.tmp`;
    const body = highlights.map((highlight) => JSON.stringify(highlight)).join("\n");
    await fs.writeFile(temp, body ? `${body}\n` : "", "utf8");
    await fs.rename(temp, this.path);
  }
}
