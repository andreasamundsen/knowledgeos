import crypto from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { CardBatch } from "../src/cards";

export interface CardBatchRecord extends CardBatch {
  version: 1;
  status: "applied" | "undone";
  undoneAt?: string;
}

function isBatchId(value: string): boolean {
  return /^cards_[0-9a-f-]{36}$/i.test(value);
}

export class CardEditHistory {
  readonly root: string;

  constructor(bundleRoot: string) {
    this.root = path.join(bundleRoot, ".runtime", "card-edits");
  }

  async create(input: Omit<CardBatch, "id">): Promise<CardBatchRecord> {
    const record: CardBatchRecord = {
      version: 1,
      id: `cards_${crypto.randomUUID()}`,
      ...input,
      status: "applied",
    };
    await fs.mkdir(this.root, { recursive: true });
    await this.writeRecord(record);
    return record;
  }

  async get(id: string): Promise<CardBatchRecord | null> {
    if (!isBatchId(id)) return null;
    try {
      const raw = await fs.readFile(path.join(this.root, `${id}.json`), "utf8");
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") return null;
      const item = parsed as Record<string, unknown>;
      if (
        item.version !== 1 ||
        typeof item.id !== "string" ||
        !Array.isArray(item.cardIds) ||
        item.cardIds.some((cardId) => typeof cardId !== "string") ||
        (typeof item.sourceId !== "string" && item.sourceId !== null) ||
        typeof item.label !== "string" ||
        typeof item.createdAt !== "string" ||
        (item.status !== "applied" && item.status !== "undone")
      ) {
        return null;
      }
      return {
        version: 1,
        id: item.id,
        cardIds: item.cardIds as string[],
        sourceId: item.sourceId,
        label: item.label,
        createdAt: item.createdAt,
        status: item.status,
        ...(typeof item.undoneAt === "string" ? { undoneAt: item.undoneAt } : {}),
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      return null;
    }
  }

  async markUndone(id: string): Promise<CardBatchRecord | null> {
    const current = await this.get(id);
    if (!current) return null;
    const record: CardBatchRecord = {
      ...current,
      status: "undone",
      undoneAt: new Date().toISOString(),
    };
    await this.writeRecord(record);
    return record;
  }

  async discard(id: string): Promise<void> {
    if (!isBatchId(id)) return;
    await fs.rm(path.join(this.root, `${id}.json`), { force: true });
  }

  private async writeRecord(record: CardBatchRecord): Promise<void> {
    const target = path.join(this.root, `${record.id}.json`);
    const temp = `${target}.${process.pid}.tmp`;
    await fs.writeFile(temp, `${JSON.stringify(record, null, 2)}\n`, "utf8");
    await fs.rename(temp, target);
  }
}
