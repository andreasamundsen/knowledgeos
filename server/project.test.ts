import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PROJECT_LIMITS } from "../src/project";
import {
  ProjectConflictError,
  ProjectStore,
} from "./project";

let root: string;
let store: ProjectStore;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "knowledge-project-"));
  store = new ProjectStore(root);
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe("ProjectStore", () => {
  it("starts with empty memory and no skills, outside the document tree", async () => {
    const state = await store.state();
    expect(state.memory.content).toBe("");
    expect(state.memory.updatedAt).toBeNull();
    expect(state.skills).toEqual([]);
    expect(await fs.readdir(root)).toEqual([]);
  });

  it("writes memory atomically and rejects a stale revision", async () => {
    const first = await store.writeMemory({ content: "Prefer concise cards." });
    expect(first.content).toBe("Prefer concise cards.");
    expect(first.revision).not.toBe("");
    expect(await fs.readFile(path.join(root, "project", "memory.md"), "utf8")).toBe(
      "Prefer concise cards.",
    );

    const second = await store.writeMemory({
      content: "Prefer concise cards and British spelling.",
      baseRevision: first.revision,
    });
    expect(second.content).toContain("British spelling");

    await expect(
      store.writeMemory({ content: "Stale write", baseRevision: first.revision }),
    ).rejects.toBeInstanceOf(ProjectConflictError);
  });

  it("requires a current revision after the first memory write", async () => {
    await store.writeMemory({ content: "Initial." });
    await expect(store.writeMemory({ content: "Overwrite without revision." })).rejects.toBeInstanceOf(
      ProjectConflictError,
    );
  });

  it("limits project memory length", async () => {
    await expect(
      store.writeMemory({ content: "x".repeat(PROJECT_LIMITS.memoryChars + 1) }),
    ).rejects.toThrow("limited to");
  });

  it("creates, lists, reads, updates, and deletes user-authored skills", async () => {
    const created = await store.createSkill({
      name: "Card writing",
      description: "Turn a grounded passage into review cards.",
      content: "1. Read the passage.\n2. Ask one question.\n3. Quote the source exactly.",
    });

    expect(created.id).toBe("card-writing");
    expect(created.name).toBe("Card writing");
    expect(created.content).toContain("Read the passage");
    expect(await fs.readFile(
      path.join(root, "project", "skills", "card-writing.md"),
      "utf8",
    )).toContain("description: Turn a grounded passage into review cards.");

    const state = await store.state();
    expect(state.skills).toHaveLength(1);
    expect(state.skills[0]).toMatchObject({
      id: "card-writing",
      name: "Card writing",
      description: "Turn a grounded passage into review cards.",
    });
    expect(state.skills[0]).not.toHaveProperty("content");

    const updated = await store.updateSkill("card-writing", {
      name: "Card writing",
      description: "Make atomic cards.",
      content: "One idea per card.",
      baseRevision: created.revision,
    });
    expect(updated.description).toBe("Make atomic cards.");
    expect((await store.getSkill("card-writing")).content).toBe("One idea per card.");

    await expect(
      store.updateSkill("card-writing", {
        name: "Card writing",
        description: "Stale update",
        content: "Stale.",
        baseRevision: created.revision,
      }),
    ).rejects.toBeInstanceOf(ProjectConflictError);

    const removed = await store.removeSkill("card-writing", updated.revision);
    expect(removed.id).toBe("card-writing");
    expect(await store.readSkill("card-writing")).toBeNull();
  });

  it("validates skill input and rejects path-like IDs", async () => {
    await expect(
      store.createSkill({ name: "", description: "", content: "Instructions" }),
    ).rejects.toThrow("name is required");

    await expect(
      store.createSkill({ name: "Empty", description: "", content: "  " }),
    ).rejects.toThrow("instructions are required");

    expect(await store.readSkill("../../outside")).toBeNull();
    await expect(store.getSkill("../../outside")).rejects.toThrow("not found");
  });
});
