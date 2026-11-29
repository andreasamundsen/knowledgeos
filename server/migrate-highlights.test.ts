import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import matter from "gray-matter";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HighlightStore } from "./highlights";
import { migrateHighlights } from "./migrate-highlights";
import { BundleStore } from "./store";

let root: string;
let documentsDir: string;

const source = {
  id: "doc_source",
  title: "A source",
  revision: "rev_source",
  selector: {
    quote: "The passage to extract.",
    prefix: "Before ",
    suffix: " after.",
    heading: "A heading",
  },
};

async function writeDoc(
  fileName: string,
  frontmatter: Record<string, unknown>,
  content: string,
): Promise<void> {
  const data = Object.fromEntries(
    Object.entries(frontmatter).filter(([, value]) => value !== undefined),
  );
  await fs.writeFile(
    path.join(documentsDir, fileName),
    matter.stringify(content, data),
    "utf8",
  );
}

async function writeLegacyExtract(
  overrides: Record<string, unknown> = {},
  content = "The passage to extract.",
): Promise<void> {
  await writeDoc(
    "extract.md",
    {
      id: "doc_child",
      type: "Topic",
      created: "2026-11-01T00:00:00.000Z",
      updated: "2026-11-01T00:00:00.000Z",
      status: "draft",
      parentId: source.id,
      source,
      ...overrides,
    },
    content,
  );
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "knowledge-migrate-"));
  documentsDir = path.join(root, "documents");
  await fs.mkdir(documentsDir, { recursive: true });
  await fs.writeFile(
    path.join(root, "index.md"),
    '---\ntitle: "Test collection"\n---\n\n# Test\n',
    "utf8",
  );
  await writeDoc(
    "source.md",
    {
      id: source.id,
      type: "Topic",
      title: "A source",
      created: "2026-11-01T00:00:00.000Z",
      updated: "2026-11-01T00:00:00.000Z",
      status: "draft",
    },
    "Before The passage to extract. after.",
  );
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe("legacy highlight migration", () => {
  it("reports a dry run without writing a sidecar or changing documents", async () => {
    await writeLegacyExtract();
    const before = await fs.readFile(path.join(documentsDir, "extract.md"), "utf8");

    const result = await migrateHighlights(root);

    expect(result).toMatchObject({
      legacyExtracts: 1,
      sidecarAdded: 1,
      sidecarExisting: 0,
      parentIdsSet: 0,
      sourcesStripped: 0,
      applied: false,
    });
    expect(await fs.readFile(path.join(documentsDir, "extract.md"), "utf8")).toBe(before);
    await expect(fs.access(path.join(root, "highlights.jsonl"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("backfills a parent-owned sidecar and fills a missing navigation parent", async () => {
    await writeLegacyExtract({ parentId: undefined });

    const result = await migrateHighlights(root, { apply: true });

    expect(result).toMatchObject({
      legacyExtracts: 1,
      sidecarAdded: 1,
      parentIdsSet: 1,
      sourcesStripped: 0,
      applied: true,
    });
    const highlights = await new HighlightStore(root).list();
    expect(highlights).toHaveLength(1);
    expect(highlights[0]).toMatchObject({
      parentId: source.id,
      childId: "doc_child",
      quote: source.selector.quote,
      prefix: source.selector.prefix.trim(),
      suffix: source.selector.suffix.trim(),
      heading: source.selector.heading,
      parentRevision: source.revision,
    });

    const child = await new BundleStore(root).get("doc_child");
    expect(child?.parentId).toBe(source.id);
    expect(child?.source).toEqual(source);
  });

  it("strips legacy source metadata and is idempotent", async () => {
    await writeLegacyExtract();

    const first = await migrateHighlights(root, { apply: true, stripSource: true });
    expect(first).toMatchObject({
      sidecarAdded: 1,
      sourcesStripped: 1,
      skipped: [],
    });

    const child = await new BundleStore(root).get("doc_child");
    expect(child?.source).toBeUndefined();
    expect(child?.frontmatter).not.toHaveProperty("source");
    expect(child?.content).toBe("The passage to extract.\n");

    const second = await migrateHighlights(root, { apply: true, stripSource: true });
    expect(second).toMatchObject({
      legacyExtracts: 0,
      sidecarAdded: 0,
      sourcesStripped: 0,
    });
    expect(await new HighlightStore(root).list()).toHaveLength(1);
  });

  it("preserves an explicit navigation parent", async () => {
    await writeLegacyExtract({ parentId: "doc_other" });

    await migrateHighlights(root, { apply: true, stripSource: true });

    const child = await new BundleStore(root).get("doc_child");
    expect(child?.parentId).toBe("doc_other");
    expect(child?.source).toBeUndefined();
  });

  it("removes a legacy generated title but keeps a manual title when stripping source", async () => {
    await writeLegacyExtract({ title: "The passage to extract" });
    await migrateHighlights(root, { apply: true, stripSource: true });
    const generated = await new BundleStore(root).get("doc_child");
    expect(generated?.frontmatter).not.toHaveProperty("title");
    expect(generated?.hasTitle).toBe(false);

    await fs.rm(path.join(root, "highlights.jsonl"), { force: true });
    await fs.rm(path.join(documentsDir, "extract.md"), { force: true });
    await writeLegacyExtract({ title: "My title", titleManual: true });
    await migrateHighlights(root, { apply: true, stripSource: true });
    const manual = await new BundleStore(root).get("doc_child");
    expect(manual?.frontmatter.title).toBe("My title");
    expect(manual?.hasTitle).toBe(true);
  });

  it("does not migrate an extract whose source document is missing", async () => {
    await writeLegacyExtract({
      parentId: undefined,
      source: { ...source, id: "doc_missing", title: "Missing" },
    });

    const result = await migrateHighlights(root, { apply: true, stripSource: true });

    expect(result).toMatchObject({
      legacyExtracts: 1,
      sidecarAdded: 0,
      sourcesStripped: 0,
    });
    expect(result.skipped).toEqual([
      { documentId: "doc_child", reason: "source document not found" },
    ]);
    const child = await new BundleStore(root).get("doc_child");
    expect(child?.source?.id).toBe("doc_missing");
  });
});
