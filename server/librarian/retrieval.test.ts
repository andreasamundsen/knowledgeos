import { describe, expect, it } from "vitest";
import { seedDocs, type Doc } from "../../src/data";
import { chunkDocument, LibraryIndex, tokenize } from "./retrieval";

function doc(overrides: Partial<Doc> = {}): Doc {
  return {
    id: "doc_test",
    title: "Test document",
    kind: "Note",
    content: "",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    revision: "rev-1",
    fileName: "test-document.md",
    ...overrides,
  };
}

describe("chunkDocument", () => {
  it("keeps heading context on each paragraph", () => {
    const chunks = chunkDocument(
      doc({
        content: "## First section\n\nA paragraph about the first idea.\n\nAnother paragraph here.\n\n## Second section\n\nA paragraph about the second idea.",
      }),
    );

    expect(chunks).toHaveLength(3);
    expect(chunks[0].heading).toBe("First section");
    expect(chunks[1].heading).toBe("First section");
    expect(chunks[2].heading).toBe("Second section");
    expect(chunks[0].text).toContain("first idea");
    expect(chunks.every((chunk) => chunk.docId === "doc_test")).toBe(true);
  });

  it("splits long paragraphs into bounded passages", () => {
    const sentence = "This is a sentence with enough words to matter. ";
    const chunks = chunkDocument(doc({ content: sentence.repeat(90) }));
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((chunk) => chunk.text.length <= 1200)).toBe(true);
  });
});

describe("LibraryIndex", () => {
  const index = new LibraryIndex(seedDocs);

  it("finds the document that discusses the query", () => {
    const hits = index.search("Why keep a review history?");
    expect(hits[0]?.docId).toBe("doc_reading_list");
    expect(hits[0]?.text).toContain("review history");
    expect(hits[0]?.title).toBe("Reading list — spaced repetition");
  });

  it("finds a different document for a different concept", () => {
    const hits = index.search("MyLifeBits capture and hoarding");
    expect(hits.some((hit) => hit.docId === "doc_mylifebits")).toBe(true);
  });

  it("returns no hits for an unrelated query", () => {
    const hits = index.search("photosynthesis chlorophyll");
    expect(hits).toHaveLength(0);
  });

  it("caps results per document to keep sources diverse", () => {
    const hits = index.search("review history library", { limit: 6 });
    const counts = new Map<string, number>();
    for (const hit of hits) {
      counts.set(hit.docId, (counts.get(hit.docId) ?? 0) + 1);
    }
    expect([...counts.values()].every((count) => count <= 2)).toBe(true);
  });

  it("can return the first passage of the active document", () => {
    const first = index.firstPassage("doc_mylifebits");
    expect(first?.title).toContain("MyLifeBits");
    expect(first?.text.length).toBeGreaterThan(20);
  });

  it("reduces common words and simple plurals", () => {
    expect(tokenize("The libraries are conversations")).toEqual([
      "library",
      "conversation",
    ]);
  });
});
