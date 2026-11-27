import crypto from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { StoredDoc } from "./store";

export type EditAction = "create" | "append" | "replace" | "extract";
export type EditStatus = "staged" | "applied" | "undone";

export interface EditRecord {
  version: 1;
  id: string;
  docId: string;
  action: EditAction;
  label: string;
  status: EditStatus;
  beforeRevision: string | null;
  afterRevision: string | null;
  beforeFile: string | null;
  createdAt: string;
  undoneAt?: string;
}

interface StageInput {
  docId: string;
  action: EditAction;
  label: string;
  before: StoredDoc | null;
}

interface StoredEdit {
  record: EditRecord;
  beforeContent: string | null;
}

export class EditHistory {
  readonly dir: string;

  constructor(root: string) {
    this.dir = path.join(path.resolve(root), ".runtime", "edits");
  }

  async stage(input: StageInput): Promise<StoredEdit> {
    await fs.mkdir(this.dir, { recursive: true });
    const id = crypto.randomUUID();
    const beforeFile = input.before ? `${id}.before.md` : null;
    const record: EditRecord = {
      version: 1,
      id,
      docId: input.docId,
      action: input.action,
      label: input.label,
      status: "staged",
      beforeRevision: input.before?.revision ?? null,
      afterRevision: null,
      beforeFile,
      createdAt: new Date().toISOString(),
    };

    try {
      if (beforeFile && input.before) {
        await atomicWrite(this.pathFor(beforeFile), input.before.content);
      }
      await this.writeRecord(record);
    } catch (error) {
      await this.discard(id);
      throw error;
    }

    return {
      record,
      beforeContent: input.before?.content ?? null,
    };
  }

  async commit(id: string, afterRevision: string): Promise<EditRecord> {
    const current = await this.readRecord(id);
    if (!current) throw new Error(`Edit not found: ${id}`);
    const record: EditRecord = {
      ...current,
      status: "applied",
      afterRevision,
    };
    await this.writeRecord(record);
    return record;
  }

  async discard(id: string): Promise<void> {
    if (!isEditId(id)) return;
    await Promise.all([
      unlinkIfPresent(this.pathFor(`${id}.json`)),
      unlinkIfPresent(this.pathFor(`${id}.before.md`)),
    ]);
  }

  async get(id: string): Promise<StoredEdit | null> {
    if (!isEditId(id)) return null;
    const record = await this.readRecord(id);
    if (!record) return null;
    const beforeContent = record.beforeFile
      ? await fs.readFile(this.pathFor(record.beforeFile), "utf8").catch(() => null)
      : null;
    return { record, beforeContent };
  }

  async markUndone(id: string): Promise<EditRecord> {
    const current = await this.readRecord(id);
    if (!current) throw new Error(`Edit not found: ${id}`);
    const record: EditRecord = {
      ...current,
      status: "undone",
      undoneAt: new Date().toISOString(),
    };
    await this.writeRecord(record);
    return record;
  }

  private pathFor(fileName: string): string {
    return path.join(this.dir, fileName);
  }

  private async readRecord(id: string): Promise<EditRecord | null> {
    try {
      const raw = await fs.readFile(this.pathFor(`${id}.json`), "utf8");
      return JSON.parse(raw) as EditRecord;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  private async writeRecord(record: EditRecord): Promise<void> {
    await fs.mkdir(this.dir, { recursive: true });
    await atomicWrite(this.pathFor(`${record.id}.json`), `${JSON.stringify(record, null, 2)}\n`);
  }
}

function isEditId(value: string): boolean {
  return /^[0-9a-f-]{36}$/.test(value);
}

async function unlinkIfPresent(filePath: string): Promise<void> {
  try {
    await fs.unlink(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

async function atomicWrite(filePath: string, content: string): Promise<void> {
  const temp = `${filePath}.${crypto.randomUUID()}.tmp`;
  try {
    await fs.writeFile(temp, content, "utf8");
    await fs.rename(temp, filePath);
  } catch (error) {
    await unlinkIfPresent(temp).catch(() => undefined);
    throw error;
  }
}
