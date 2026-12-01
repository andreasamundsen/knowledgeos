import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  BundleStore,
  CollectionConflictError,
  ConflictError,
  NotFoundError,
  ValidationError,
} from "./store";
import { COLLECTION_ROOT_ID, seedDocs, titleFromSelection } from "../src/data";

const roots: string[] = [];

async function makeStore(): Promise<BundleStore> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "knowledge-store-"));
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

describe("BundleStore", () => {
  it("seeds the bundled Markdown documents with YAML frontmatter and an index", async () => {
    const store = await makeStore();
    const docs = await store.list();
    const index = await fs.readFile(path.join(store.root, "index.md"), "utf8");

    expect(docs).toHaveLength(seedDocs.length);
    expect(index).toContain("okf_version: \"0.3\"");

    for (const doc of docs) {
      const raw = await fs.readFile(
        path.join(store.documentsDir, doc.fileName),
        "utf8",
      );
      expect(raw.startsWith("---\n")).toBe(true);
      expect(raw).toContain(`id: ${doc.id}`);
      expect(raw).toContain(`type: ${doc.kind}`);
      expect(doc.revision).toMatch(/^[a-f0-9]{64}$/);
    }
  });

  it("creates a document in its own file and reads it back", async () => {
    const store = await makeStore();
    const created = await store.create({
      title: "A New Proposition",
      kind: "Proposition",
      content: "Claims need reasons.",
    });

    expect(created.fileName).toBe("a-new-proposition.md");
    expect(created.id).toMatch(/^doc_/);
    expect(created.kind).toBe("Proposition");
    expect(created.hasTitle).toBe(true);
    expect(created.content.trim()).toBe("Claims need reasons.");

    const files = await fs.readdir(store.documentsDir);
    expect(files).toContain("a-new-proposition.md");

    const fetched = await store.get(created.id);
    expect(fetched?.title).toBe("A New Proposition");
    expect(fetched?.revision).toBe(created.revision);
  });

  it("persists and clears a document's processed state", async () => {
    const store = await makeStore();
    const doc = await store.create({ content: "This topic has been fully processed." });

    const processed = await store.update(doc.id, {
      processed: true,
      baseRevision: doc.revision,
    });
    expect(processed.processed).toBe(true);
    const processedRaw = await fs.readFile(
      path.join(store.documentsDir, doc.fileName),
      "utf8",
    );
    expect(processedRaw).toContain("processed: true");

    const cleared = await store.update(doc.id, {
      processed: false,
      baseRevision: processed.revision,
    });
    expect(cleared.processed).toBeUndefined();
    const clearedRaw = await fs.readFile(
      path.join(store.documentsDir, doc.fileName),
      "utf8",
    );
    expect(clearedRaw).not.toContain("processed:");
  });

  it("persists navigation parents without adding legacy source provenance", async () => {
    const store = await makeStore();
    const parent = await store.create({ content: "A branch." });
    const child = await store.create({
      content: "A filed note.",
      parentId: parent.id,
    });

    expect(child.parentId).toBe(parent.id);
    const raw = await fs.readFile(
      path.join(store.documentsDir, child.fileName),
      "utf8",
    );
    expect(raw).toContain(`parentId: ${parent.id}`);

    const extract = await store.extract(parent.id, { quote: "A branch." });
    expect(extract.parentId).toBe(parent.id);
    expect(extract.source).toBeUndefined();

    const updated = await store.update(child.id, { content: "Still filed." });
    expect(updated.parentId).toBe(parent.id);
    expect(updated.source).toBeUndefined();
  });

  it("reads and renames the collection manifest with revision checking", async () => {
    const store = await makeStore();
    const initial = await store.getCollection();
    expect(initial.name).toBe("Knowledge OS library");

    const renamed = await store.renameCollection({
      name: "Research collection",
      baseRevision: initial.revision,
    });
    expect(renamed.name).toBe("Research collection");
    expect((await store.getCollection()).name).toBe("Research collection");

    await expect(
      store.renameCollection({
        name: "Stale name",
        baseRevision: initial.revision,
      }),
    ).rejects.toBeInstanceOf(CollectionConflictError);
  });

  it("normalizes the root sentinel to a top-level document without changing provenance", async () => {
    const store = await makeStore();
    const doc = await store.create({
      content: "At the root.",
      parentId: COLLECTION_ROOT_ID,
    });
    expect(doc.parentId).toBeUndefined();
    expect(doc.source).toBeUndefined();

    const parent = await store.create({ content: "A branch." });
    const moved = await store.update(doc.id, {
      parentId: parent.id,
      baseRevision: doc.revision,
    });
    expect(moved.parentId).toBe(parent.id);
    const rooted = await store.update(doc.id, {
      parentId: COLLECTION_ROOT_ID,
      baseRevision: moved.revision,
    });
    expect(rooted.parentId).toBeUndefined();
  });

  it("creates a document without persisting a title and derives its label from text", async () => {
    const store = await makeStore();
    const created = await store.create({
      kind: "Note",
      content: "A document without a title.\n\nIt still has a body.",
    });

    expect(created.title).toBe("A document without a title.");
    expect(created.hasTitle).toBe(false);
    const filePath = path.join(store.documentsDir, created.fileName);
    const raw = await fs.readFile(filePath, "utf8");
    expect(raw).not.toMatch(/^title:/m);

    const updated = await store.update(created.id, {
      content: "New first words.\n\nThe body changed.",
    });
    expect(updated.title).toBe("New first words.");
    expect(updated.hasTitle).toBe(false);
    expect(await fs.readFile(filePath, "utf8")).not.toMatch(/^title:/m);
  });

  it("removes a document file without touching its extracts", async () => {
    const store = await makeStore();
    const source = await store.create({
      kind: "Source",
      content: "A source with an extract.",
    });
    const child = await store.extract(source.id, { quote: "A source with an extract." });

    await store.remove(source.id);
    expect(await store.get(source.id)).toBeNull();
    expect(await store.get(child.id)).not.toBeNull();
    expect(await fs.readdir(store.documentsDir)).not.toContain(source.fileName);
    await expect(store.remove(source.id)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("refuses to remove a document whose revision changed", async () => {
    const store = await makeStore();
    const doc = await store.create({ content: "Keep me." });
    await expect(store.remove(doc.id, "stale-revision")).rejects.toBeInstanceOf(
      ConflictError,
    );
    expect(await store.get(doc.id)).not.toBeNull();
    await store.remove(doc.id, doc.revision);
    expect(await store.get(doc.id)).toBeNull();
  });

  it("updates a document when the base revision is current", async () => {
    const store = await makeStore();
    const before = await store.list();
    const target = before[0];

    const updated = await store.update(target.id, {
      title: "Revised title",
      content: "Revised content.",
      baseRevision: target.revision,
    });

    expect(updated.id).toBe(target.id);
    expect(updated.title).toBe("Revised title");
    expect(updated.hasTitle).toBe(true);
    expect(updated.content.trim()).toBe("Revised content.");
    expect(updated.createdAt).toBe(target.createdAt);
    expect(updated.revision).not.toBe(target.revision);
    expect(updated.fileName).toBe(target.fileName);
  });

  it("rejects a stale revision without touching the file", async () => {
    const store = await makeStore();
    const target = (await store.list())[0];
    const filePath = path.join(store.documentsDir, target.fileName);
    const rawBefore = await fs.readFile(filePath, "utf8");

    await store.update(target.id, {
      content: "First writer.",
      baseRevision: target.revision,
    });

    await expect(
      store.update(target.id, {
        content: "Second writer.",
        baseRevision: target.revision,
      }),
    ).rejects.toBeInstanceOf(ConflictError);

    const current = await store.get(target.id);
    expect(current?.content.trim()).toBe("First writer.");
    expect(await fs.readFile(filePath, "utf8")).not.toBe(rawBefore);
  });

  it("returns the current document on a conflict", async () => {
    const store = await makeStore();
    const target = (await store.list())[0];
    const current = await store.update(target.id, {
      title: "Winner",
      baseRevision: target.revision,
    });

    try {
      await store.update(target.id, {
        title: "Loser",
        baseRevision: target.revision,
      });
      throw new Error("Expected a conflict");
    } catch (error) {
      expect(error).toBeInstanceOf(ConflictError);
      expect((error as ConflictError).current.title).toBe("Winner");
      expect((error as ConflictError).current.revision).toBe(current.revision);
    }
  });

  it("serializes concurrent writes so one stale writer loses", async () => {
    const store = await makeStore();
    const target = (await store.list())[0];
    const results = await Promise.allSettled([
      store.update(target.id, { content: "Writer A.", baseRevision: target.revision }),
      store.update(target.id, { content: "Writer B.", baseRevision: target.revision }),
    ]);

    const fulfilled = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result) => result.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(ConflictError);

    const final = await store.get(target.id);
    expect(["Writer A.", "Writer B."]).toContain(final?.content.trim());
  });

  it("picks up external edits and preserves unknown frontmatter on update", async () => {
    const store = await makeStore();
    const target = (await store.list())[0];
    const filePath = path.join(store.documentsDir, target.fileName);
    const raw = await fs.readFile(filePath, "utf8");
    const edited = raw.replace(
      "status: draft",
      "status: reviewed\ncustom_field: keep-me",
    );
    await fs.writeFile(filePath, edited, "utf8");

    const external = await store.get(target.id);
    expect(external?.revision).not.toBe(target.revision);
    expect(external?.status).toBe("reviewed");

    const updated = await store.update(target.id, {
      content: "Internal edit.",
      baseRevision: external?.revision,
    });
    const rawAfter = await fs.readFile(filePath, "utf8");
    expect(updated.content.trim()).toBe("Internal edit.");
    expect(rawAfter).toContain("custom_field: keep-me");
  });

  it("extracts a selection into a new topic with a parent-owned highlight", async () => {
    const store = await makeStore();
    const source = (await store.list()).find((doc) => doc.id === "doc_library_conversation");
    expect(source).toBeDefined();
    const quote = "Capture a source without pretending you have understood it.";

    const extracted = await store.extractWithHighlight(source!.id, {
      quote,
      heading: "The loop",
      baseRevision: source!.revision,
    });
    const child = extracted.document;

    expect(child.kind).toBe("Topic");
    expect(child.content.trim()).toBe(
      "1. **Capture** a source without pretending you have understood it.",
    );
    expect(child.hasTitle).toBe(false);
    expect(child.title).toBe(
      "Capture a source without pretending you have understood it.",
    );
    expect(child.source).toBeUndefined();
    expect(extracted.highlight.parentId).toBe(source!.id);
    expect(extracted.highlight.childId).toBe(child.id);
    expect(extracted.highlight.quote).toBe(quote);
    expect(extracted.highlight.heading).toBe("The loop");
    expect(extracted.highlight.parentRevision).toBe(source!.revision);

    const raw = await fs.readFile(
      path.join(store.documentsDir, child.fileName),
      "utf8",
    );
    expect(raw).not.toMatch(/^title:/m);
    expect(raw).not.toMatch(/^titleManual:/m);
    expect(raw).not.toMatch(/^source:/m);

    const parentAfter = await store.get(source!.id);
    expect(parentAfter?.content).toBe(source!.content);
  });

  it("matches formatted selections whose rendered headings change case", async () => {
    const store = await makeStore();
    const markdown = [
      "## Training stages",
      "",
      "### Pretraining",
      "",
      "In pretraining, a model learns from data.",
      "",
      "### Instruction tuning",
      "",
      "Instruction tuning uses examples.",
      "",
      "## Ongoing evaluation",
      "",
      "Evaluation is evidence.",
    ].join("\n");
    const source = await store.create({ kind: "Note", content: markdown });
    const selection = [
      "## Training stages",
      "",
      "### PRETRAINING",
      "",
      "In pretraining, a model learns from data.",
      "",
      "### INSTRUCTION TUNING",
      "",
      "Instruction tuning uses examples.",
      "",
      "## Ongoing evaluation",
      "",
      "Evaluation is evidence.",
    ].join("\n");

    const extracted = await store.extractWithHighlight(source.id, {
      quote: selection,
      heading: "Ongoing evaluation",
      baseRevision: source.revision,
    });
    const child = extracted.document;

    expect(child.content.trim()).toBe(markdown);
    expect(child.hasTitle).toBe(false);
    expect(child.title).toBe("Training stages");
    expect(extracted.highlight.quote).toBe(
      "Training stages Pretraining In pretraining, a model learns from data. Instruction tuning Instruction tuning uses examples. Ongoing evaluation Evaluation is evidence.",
    );
  });

  it("prefers an explicit extraction title over the heading", async () => {
    const store = await makeStore();
    const source = await store.create({
      kind: "Note",
      content: "## The loop\n\nA body sentence for extraction.",
    });

    const extracted = await store.extractWithHighlight(source.id, {
      quote: "A body sentence for extraction.",
      heading: "The loop",
      title: "A custom title",
    });
    const child = extracted.document;

    expect(child.title).toBe("A custom title");
    expect(child.hasTitle).toBe(true);
    expect(extracted.highlight.heading).toBe("The loop");
    const raw = await fs.readFile(
      path.join(store.documentsDir, child.fileName),
      "utf8",
    );
    expect(raw).toMatch(/^titleManual: true$/m);
  });

  it("ignores an old generated extract title unless it was set manually", async () => {
    const store = await makeStore();
    const source = await store.create({
      kind: "Note",
      content: "## The loop\n\nA body sentence for extraction.",
    });
    const quote = "A body sentence for extraction.";
    const child = await store.extract(source.id, { quote });
    const filePath = path.join(store.documentsDir, child.fileName);
    const raw = await fs.readFile(filePath, "utf8");
    const autoTitle = titleFromSelection(quote);
    const sourceBlock = [
      "source:",
      `  id: ${JSON.stringify(source.id)}`,
      `  title: ${JSON.stringify(source.title)}`,
      `  revision: ${JSON.stringify(source.revision)}`,
      "  selector:",
      `    quote: ${JSON.stringify(quote)}`,
    ].join("\n");
    await fs.writeFile(
      filePath,
      raw.replace(
        /^---\n/,
        `---\ntitle: ${JSON.stringify(autoTitle)}\n${sourceBlock}\n`,
      ),
      "utf8",
    );

    const legacy = await store.get(child.id);
    expect(legacy?.title).toBe("A body sentence for extraction.");
    expect(legacy?.hasTitle).toBe(false);

    const manuallyTitled = await store.update(child.id, {
      title: "A chosen title",
      baseRevision: legacy?.revision,
    });
    expect(manuallyTitled.hasTitle).toBe(true);
    expect(manuallyTitled.title).toBe("A chosen title");
  });

  it("preserves heading formatting and paragraph breaks in an extract", async () => {
    const store = await makeStore();
    const source = await store.create({
      kind: "Note",
      content:
        "## The loop\n\n1. **Capture** a source.\n2. **Extract** what matters.\n\nA closing line.",
    });

    const extracted = await store.extractWithHighlight(source.id, {
      quote: "The loop Capture a source. Extract what matters.",
    });
    const child = extracted.document;

    expect(child.content.trim()).toBe(
      "## The loop\n\n1. **Capture** a source.\n2. **Extract** what matters.",
    );
    expect(extracted.highlight.quote).toBe(
      "The loop Capture a source. Extract what matters.",
    );

    const headingOnly = await store.extract(source.id, { quote: "The loop" });
    expect(headingOnly.content.trim()).toBe("## The loop");

    const partial = await store.extract(source.id, { quote: "what matters" });
    expect(partial.content.trim()).toBe("what matters");
  });

  it("rejects an ambiguous extraction quote", async () => {
    const store = await makeStore();
    const source = await store.create({
      title: "Repeated",
      content: "Same sentence. Same sentence.",
    });

    await expect(
      store.extract(source.id, { quote: "Same sentence." }),
    ).rejects.toBeInstanceOf(ValidationError);

    const child = await store.extract(source.id, {
      quote: "Same sentence. Same",
    });
    expect(child.content.trim()).toBe("Same sentence. Same");
  });

  it("extracts a topic from another topic and rejects text that is not in the source", async () => {
    const store = await makeStore();
    const source = (await store.list()).find((doc) => doc.id === "doc_library_conversation");
    const child = await store.extract(source!.id, {
      quote: "A note is a place to think.",
    });

    const extracted = await store.extractWithHighlight(child.id, {
      quote: "A note is a place",
    });
    const grandchild = extracted.document;
    expect(extracted.highlight.parentId).toBe(child.id);
    expect(extracted.highlight.childId).toBe(grandchild.id);

    await expect(
      store.extract(source!.id, {
        quote: "This sentence is not in the source.",
      }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      store.extract(source!.id, {
        quote: "A note is a place to think.",
        baseRevision: "stale-revision",
      }),
    ).rejects.toBeInstanceOf(ConflictError);
  });

  it("refuses unknown document ids", async () => {
    const store = await makeStore();
    await expect(
      store.update("doc_missing", { content: "Nope", baseRevision: "abc" }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it("rejects duplicate ids instead of silently overwriting one", async () => {
    const store = await makeStore();
    const docs = await store.list();
    const source = await fs.readFile(
      path.join(store.documentsDir, docs[0].fileName),
      "utf8",
    );
    const duplicate = source.replace(docs[0].id, docs[1].id);
    await fs.writeFile(path.join(store.documentsDir, "duplicate.md"), duplicate, "utf8");

    await expect(store.list()).rejects.toBeInstanceOf(ValidationError);
  });

  it("leaves no temporary files after writes", async () => {
    const store = await makeStore();
    const target = (await store.list())[0];
    await store.update(target.id, {
      content: "Atomic.",
      baseRevision: target.revision,
    });

    const files = await fs.readdir(store.documentsDir);
    expect(files.some((file) => file.endsWith(".tmp"))).toBe(false);
  });
});
