import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BundleStore } from "./store";

const roots: string[] = [];

async function makeStore(): Promise<BundleStore> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "knowledge-extract-highlight-"));
  roots.push(root);
  const store = new BundleStore(root);
  await store.init();
  return store;
}

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })),
  );
});

describe("BundleStore.extractWithHighlight", () => {
  it("creates a clean child and returns a parent-owned highlight draft", async () => {
    const store = await makeStore();
    const source = await store.create({
      title: "Source notes",
      content: "Alpha sentence. The exact passage is here. Omega sentence.",
    });

    const result = await store.extractWithHighlight(source.id, {
      quote: "The exact passage is here.",
      baseRevision: source.revision,
    });

    expect(result.document.parentId).toBe(source.id);
    expect(result.document.source).toBeUndefined();
    expect(result.highlight).toMatchObject({
      parentId: source.id,
      childId: result.document.id,
      quote: "The exact passage is here.",
      parentRevision: source.revision,
    });

    const raw = await fs.readFile(
      path.join(store.documentsDir, result.document.fileName),
      "utf8",
    );
    expect(raw).not.toContain("\nsource:");
    expect(raw).toContain(`parentId: ${source.id}`);
  });

  it("keeps the existing extract API as a document-only wrapper", async () => {
    const store = await makeStore();
    const source = await store.create({
      content: "A sentence with a unique fragment for extraction.",
    });

    const child = await store.extract(source.id, {
      quote: "unique fragment",
    });

    expect(child.parentId).toBe(source.id);
    expect(child.source).toBeUndefined();
  });
});
