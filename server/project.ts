import crypto from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import matter from "gray-matter";
import { slugifyFile } from "../src/data";
import {
  PROJECT_LIMITS,
  type ProjectMemory,
  type ProjectSkill,
  type ProjectSkillSummary,
  type ProjectState,
} from "../src/project";
import { NotFoundError, ValidationError } from "./store";

export interface ProjectMemoryInput {
  content: string;
  baseRevision?: string;
}

export interface ProjectSkillInput {
  name: string;
  description?: string;
  content: string;
  baseRevision?: string;
}

export class ProjectConflictError extends Error {
  status = 409;

  constructor(public current: ProjectMemory | ProjectSkill) {
    super("Project context changed on disk.");
  }
}

function hash(text: string): string {
  return crypto.createHash("sha256").update(text).digest("hex");
}

function normalizeNewlines(text: string): string {
  return text.replace(/\r\n/g, "\n");
}

function textValue(value: unknown, fallback = ""): string {
  return typeof value === "string" ? normalizeNewlines(value).trim() : fallback;
}

function cleanName(value: unknown): string {
  const name = textValue(value).replace(/\s+/g, " ");
  if (!name) throw new ValidationError("A skill name is required.");
  if (name.length > PROJECT_LIMITS.skillNameChars) {
    throw new ValidationError(
      `Skill names are limited to ${PROJECT_LIMITS.skillNameChars} characters.`,
    );
  }
  return name;
}

function cleanDescription(value: unknown): string {
  const description = textValue(value).replace(/\s+/g, " ");
  if (description.length > PROJECT_LIMITS.skillDescriptionChars) {
    throw new ValidationError(
      `Skill descriptions are limited to ${PROJECT_LIMITS.skillDescriptionChars} characters.`,
    );
  }
  return description;
}

function cleanSkillContent(value: unknown): string {
  if (typeof value !== "string") {
    throw new ValidationError("Skill instructions are required.");
  }
  const content = normalizeNewlines(value).trim();
  if (!content) throw new ValidationError("Skill instructions are required.");
  if (content.length > PROJECT_LIMITS.skillContentChars) {
    throw new ValidationError(
      `Skill instructions are limited to ${PROJECT_LIMITS.skillContentChars} characters.`,
    );
  }
  return content;
}

function cleanMemory(value: unknown): string {
  if (typeof value !== "string") {
    throw new ValidationError("Project memory must be text.");
  }
  const content = normalizeNewlines(value);
  if (content.length > PROJECT_LIMITS.memoryChars) {
    throw new ValidationError(
      `Project memory is limited to ${PROJECT_LIMITS.memoryChars} characters.`,
    );
  }
  return content;
}

function fallbackName(id: string): string {
  return id
    .split("-")
    .filter(Boolean)
    .map((part) => `${part.slice(0, 1).toUpperCase()}${part.slice(1)}`)
    .join(" ") || "Untitled skill";
}

function serializeSkill(name: string, description: string, content: string): string {
  const body = content.endsWith("\n") ? content : `${content}\n`;
  return normalizeNewlines(matter.stringify(body, { name, description }));
}

export class ProjectStore {
  readonly dir: string;
  readonly skillsDir: string;
  readonly memoryPath: string;

  constructor(root: string) {
    this.dir = path.join(path.resolve(root), "project");
    this.skillsDir = path.join(this.dir, "skills");
    this.memoryPath = path.join(this.dir, "memory.md");
  }

  async state(): Promise<ProjectState> {
    return {
      memory: await this.readMemory(),
      skills: await this.listSkills(),
    };
  }

  async readMemory(): Promise<ProjectMemory> {
    try {
      const [raw, stat] = await Promise.all([
        fs.readFile(this.memoryPath, "utf8"),
        fs.stat(this.memoryPath),
      ]);
      const content = normalizeNewlines(raw);
      return {
        content,
        revision: hash(raw),
        updatedAt: stat.mtime.toISOString(),
      };
    } catch (error) {
      if (this.isMissing(error)) {
        return { content: "", revision: hash(""), updatedAt: null };
      }
      throw error;
    }
  }

  async writeMemory(input: ProjectMemoryInput): Promise<ProjectMemory> {
    const content = cleanMemory(input?.content);
    const current = await this.readMemory();
    if (
      (current.updatedAt !== null && input.baseRevision === undefined) ||
      (input.baseRevision !== undefined && input.baseRevision !== current.revision)
    ) {
      throw new ProjectConflictError(current);
    }
    await fs.mkdir(this.dir, { recursive: true });
    await atomicWrite(this.memoryPath, content);
    return this.readMemory();
  }

  async listSkills(): Promise<ProjectSkillSummary[]> {
    let entries: string[];
    try {
      entries = (await fs.readdir(this.skillsDir, { withFileTypes: true }))
        .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".md"))
        .map((entry) => entry.name)
        .sort((left, right) => left.localeCompare(right));
    } catch (error) {
      if (this.isMissing(error)) return [];
      throw error;
    }

    const skills: ProjectSkillSummary[] = [];
    for (const fileName of entries) {
      const id = fileName.replace(/\.md$/i, "");
      if (!this.validId(id)) continue;
      try {
        const skill = await this.readSkillFile(id, fileName);
        const { content: _content, ...summary } = skill;
        skills.push(summary);
      } catch {
        /* A malformed skill file is ignored rather than breaking the project view. */
      }
    }
    return skills.sort((left, right) => left.name.localeCompare(right.name));
  }

  async getSkill(id: string): Promise<ProjectSkill> {
    this.assertId(id);
    try {
      return await this.readSkillFile(id, `${id}.md`);
    } catch (error) {
      if (this.isMissing(error)) throw new NotFoundError(`Skill not found: ${id}`);
      throw error;
    }
  }

  async readSkill(id: string): Promise<ProjectSkill | null> {
    try {
      return await this.getSkill(id);
    } catch (error) {
      if (error instanceof NotFoundError) return null;
      throw error;
    }
  }

  async createSkill(input: ProjectSkillInput): Promise<ProjectSkill> {
    const name = cleanName(input?.name);
    const description = cleanDescription(input?.description);
    const content = cleanSkillContent(input?.content);
    const existing = await this.listSkills();
    if (existing.length >= PROJECT_LIMITS.maxSkills) {
      throw new ValidationError(
        `A project can have at most ${PROJECT_LIMITS.maxSkills} skills.`,
      );
    }

    const id = await this.nextId(name);
    await fs.mkdir(this.skillsDir, { recursive: true });
    await atomicWrite(
      path.join(this.skillsDir, `${id}.md`),
      serializeSkill(name, description, content),
    );
    return this.getSkill(id);
  }

  async updateSkill(id: string, input: ProjectSkillInput): Promise<ProjectSkill> {
    this.assertId(id);
    const current = await this.getSkill(id);
    if (input?.baseRevision === undefined || input.baseRevision !== current.revision) {
      throw new ProjectConflictError(current);
    }
    const name = cleanName(input?.name);
    const description = cleanDescription(input?.description);
    const content = cleanSkillContent(input?.content);
    await atomicWrite(
      path.join(this.skillsDir, `${id}.md`),
      serializeSkill(name, description, content),
    );
    return this.getSkill(id);
  }

  async removeSkill(id: string, baseRevision?: string): Promise<ProjectSkill> {
    this.assertId(id);
    const current = await this.getSkill(id);
    if (baseRevision === undefined || baseRevision !== current.revision) {
      throw new ProjectConflictError(current);
    }
    await fs.rm(path.join(this.skillsDir, `${id}.md`));
    return current;
  }

  private async readSkillFile(id: string, fileName: string): Promise<ProjectSkill> {
    const filePath = path.join(this.skillsDir, fileName);
    const [raw, stat] = await Promise.all([fs.readFile(filePath, "utf8"), fs.stat(filePath)]);
    const parsed = matter(raw);
    const data = parsed.data as Record<string, unknown>;
    const name = textValue(data.name).replace(/\s+/g, " ") || fallbackName(id);
    const description = textValue(data.description).replace(/\s+/g, " ");
    const content = textValue(parsed.content);
    return {
      id,
      name: name.slice(0, PROJECT_LIMITS.skillNameChars),
      description: description.slice(0, PROJECT_LIMITS.skillDescriptionChars),
      revision: hash(raw),
      updatedAt: stat.mtime.toISOString(),
      content,
    };
  }

  private async nextId(name: string): Promise<string> {
    const base = slugifyFile(name).replace(/\.md$/i, "");
    let candidate = base;
    let counter = 2;
    while (await this.exists(path.join(this.skillsDir, `${candidate}.md`))) {
      candidate = `${base}-${counter}`;
      counter += 1;
    }
    return candidate;
  }

  private validId(id: string): boolean {
    return /^[a-z0-9][a-z0-9-]{0,63}$/i.test(id);
  }

  private assertId(id: string): void {
    if (!this.validId(id)) throw new NotFoundError(`Skill not found: ${id}`);
  }

  private async exists(filePath: string): Promise<boolean> {
    try {
      await fs.access(filePath);
      return true;
    } catch {
      return false;
    }
  }

  private isMissing(error: unknown): boolean {
    return (
      error instanceof Error &&
      "code" in error &&
      (error as NodeJS.ErrnoException).code === "ENOENT"
    );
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
