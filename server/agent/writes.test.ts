import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BundleStore, ConflictError, ValidationError } from "../store";
import { EditHistory } from "../edits";
import { HighlightStore } from "../highlights";
import { AgentWrites } from "./writes";
import { CitationRegistry, executeAgentTool } from "./tools";
import { LibraryIndex } from "../librarian/retrieval";

let root: string;
let store: BundleStore;
let history: EditHistory;
let highlights: HighlightStore;
let writes: AgentWrites;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "knowledge-writes-"));
  store = new BundleStore(root);
  await store.init();
  history = new EditHistory(root);
  highlights = new HighlightStore(root);
  writes = new AgentWrites(store, history, highlights);
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe("AgentWrites", () => {
  it("creates a document and records an undoable edit", async () => {
    const result = await writes.create({
      title: "A new note",
      kind: "Note",
      content: "A small claim worth keeping.",
    });

    const stored = await store.get(result.document.id);
    expect(stored?.content).toContain("A small claim");
    expect(result.action).toBe("create");

    const edit = await history.get(result.editId);
    expect(edit?.record.status).toBe("applied");
    expect(edit?.record.action).toBe("create");
    expect(edit?.record.beforeRevision).toBeNull();
    expect(edit?.beforeContent).toBeNull();
  });

  it("extracts an exact quote into an undoable child topic", async () => {
    const source = await store.create({
      title: "Source note",
      kind: "Source",
      content: "First sentence. Second sentence.",
    });

    const result = await writes.extract({
      sourceId: source.id,
      quote: "Second sentence.",
      heading: "Body",
      baseRevision: source.revision,
    });

    expect(result.action).toBe("extract");
    expect(result.document.kind).toBe("Topic");
    expect(result.document.parentId).toBe(source.id);
    expect(result.document.source).toBeUndefined();
    expect(result.document.content.trim()).toBe("Second sentence.");
    const records = await highlights.listForParent(source.id);
    expect(records).toHaveLength(1);
    expect(records[0]?.childId).toBe(result.document.id);
    expect(records[0]?.quote).toBe("Second sentence.");

    const edit = await history.get(result.editId);
    expect(edit?.record.action).toBe("extract");
    expect(edit?.beforeContent).toBeNull();

    await expect(
      writes.extract({
        sourceId: source.id,
        quote: "First sentence.",
        baseRevision: "stale",
      }),
    ).rejects.toBeInstanceOf(ConflictError);
    expect((await store.list()).filter((doc) => doc.parentId === source.id)).toHaveLength(1);
  });

  it("executes a write tool and refreshes the agent context", async () => {
    let docs = await store.list();
    const context = {
      docs,
      index: new LibraryIndex(docs),
      citations: new CitationRegistry(),
      writes,
      refresh: async () => {
        docs = await store.list();
        return { docs, index: new LibraryIndex(docs) };
      },
    };

    const result = await executeAgentTool(
      "create_document",
      {
        title: "Tool-made note",
        content: "Created through the tool surface.",
      },
      context,
    );

    expect(result.ok).toBe(true);
    expect(result.edit?.action).toBe("create");
    expect(result.edit?.docId).toBeTruthy();
    expect(context.docs.some((doc) => doc.id === result.edit?.docId)).toBe(true);
    expect(context.citations.list()).toHaveLength(0);
  });

  it("executes an extract tool and refreshes the document tree", async () => {
    const source = await store.create({
      title: "Source",
      content: "A first claim. A second claim.",
    });
    let docs = await store.list();
    const context = {
      docs,
      index: new LibraryIndex(docs),
      citations: new CitationRegistry(),
      writes,
      refresh: async () => {
        docs = await store.list();
        return { docs, index: new LibraryIndex(docs) };
      },
    };

    const result = await executeAgentTool(
      "extract_topic",
      {
        sourceId: source.id,
        baseRevision: source.revision,
        quote: "A second claim.",
      },
      context,
    );

    expect(result.ok).toBe(true);
    expect(result.edit?.action).toBe("extract");
    const child = context.docs.find((doc) => doc.id === result.edit?.docId);
    expect(child?.kind).toBe("Topic");
    expect(child?.parentId).toBe(source.id);
    expect(child?.source).toBeUndefined();
    expect(await highlights.listForParent(source.id)).toHaveLength(1);
  });

  it("appends content and rejects a stale revision without writing", async () => {
    const created = await store.create({ title: "Seed", content: "First line." });
    const result = await writes.append({
      id: created.id,
      content: "Second line.",
      baseRevision: created.revision,
    });

    expect(result.document.content.trimEnd()).toBe("First line.\n\nSecond line.");
    expect(result.action).toBe("append");
    const edit = await history.get(result.editId);
    expect(edit?.record.action).toBe("append");
    expect(edit?.beforeContent?.trimEnd()).toBe("First line.");

    await expect(
      writes.append({
        id: created.id,
        content: "Too late.",
        baseRevision: created.revision,
      }),
    ).rejects.toBeInstanceOf(ConflictError);

    const unchanged = await store.get(created.id);
    expect(unchanged?.content.trimEnd()).toBe("First line.\n\nSecond line.");
  });

  it("replaces one exact passage and rejects ambiguous quotes", async () => {
    const created = await store.create({
      title: "Seed",
      content: "Alpha beta beta.",
    });

    await expect(
      writes.replace({
        id: created.id,
        oldText: "beta",
        newText: "gamma",
        baseRevision: created.revision,
      }),
    ).rejects.toBeInstanceOf(ValidationError);

    const result = await writes.replace({
      id: created.id,
      oldText: "Alpha beta",
      newText: "Alpha gamma",
      baseRevision: created.revision,
    });
    expect(result.document.content.trimEnd()).toBe("Alpha gamma beta.");
    expect(result.action).toBe("replace");
    expect((await history.get(result.editId))?.beforeContent?.trimEnd()).toBe(
      "Alpha beta beta.",
    );
  });

  it("does not write when the revision is omitted", async () => {
    const created = await store.create({ title: "Seed", content: "Original." });
    await expect(
      writes.append({
        id: created.id,
        content: "Appended.",
        baseRevision: "",
      }),
    ).rejects.toBeInstanceOf(ValidationError);

    expect((await store.get(created.id))?.content.trimEnd()).toBe("Original.");
  });
});
