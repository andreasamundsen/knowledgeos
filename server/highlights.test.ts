import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HighlightStore } from "./highlights";

let root: string;
let store: HighlightStore;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "knowledge-highlights-"));
  store = new HighlightStore(root);
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

const draft = {
  parentId: "doc_parent",
  childId: "doc_child",
  quote: "The exact passage.",
  prefix: "Before ",
  suffix: " after.",
  parentRevision: "rev_1",
};

describe("HighlightStore", () => {
  it("stores parent-owned highlights in a bundle sidecar", async () => {
    const highlight = await store.create(draft);

    expect(highlight.id).toMatch(/^hl_/);
    expect(highlight.createdAt).toBeTruthy();
    expect(await store.list()).toEqual([highlight]);
    expect(await fs.readdir(root)).toContain("highlights.jsonl");
    expect(await fs.readdir(root)).not.toContain("documents");
  });

  it("filters by parent and removes highlights for a deleted item", async () => {
    const parentHighlight = await store.create(draft);
    const otherHighlight = await store.create({
      ...draft,
      parentId: "doc_other",
      childId: "doc_other_child",
    });

    expect(await store.listForParent("doc_parent")).toEqual([parentHighlight]);

    expect(await store.removeForDocument("doc_child")).toBe(1);
    expect(await store.list()).toEqual([otherHighlight]);
    expect(await store.removeForDocument("doc_other")).toBe(1);
    expect(await store.list()).toEqual([]);
  });

  it("skips a malformed line instead of discarding the highlight file", async () => {
    const highlight = await store.create(draft);
    await fs.appendFile(store.path, "{broken json\n", "utf8");

    expect(await store.list()).toEqual([highlight]);
  });

  it("rejects records without a parent, child, or quote", async () => {
    await expect(
      store.create({ ...draft, parentId: " " }),
    ).rejects.toThrow("parentId is required");
    await expect(
      store.create({ ...draft, childId: "" }),
    ).rejects.toThrow("childId is required");
    await expect(
      store.create({ ...draft, quote: "" }),
    ).rejects.toThrow("quote is required");
  });
});
