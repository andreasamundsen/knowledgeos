import { describe, expect, it } from "vitest";
import {
  collectSourceExtracts,
  findExtractMatch,
  normalizeQuote,
  normalizeWithOffsets,
} from "./extractions";
import type { Doc } from "./data";

function doc(overrides: Partial<Doc> & Pick<Doc, "id" | "content">): Doc {
  return {
    title: "",
    kind: "Note",
    createdAt: "2026-11-27T00:00:00.000Z",
    updatedAt: "2026-11-27T00:00:00.000Z",
    ...overrides,
  };
}

describe("extraction marks", () => {
  it("normalizes whitespace while preserving a map to raw offsets", () => {
    const projection = normalizeWithOffsets("  Alpha\n\n  beta  gamma ");

    expect(projection.text).toBe("Alpha beta gamma");
    expect(projection.starts).toHaveLength(projection.text.length);
    expect(projection.ends).toHaveLength(projection.text.length);
    expect(projection.text[6]).toBe("b");
    expect(projection.text[7]).toBe("e");
    expect(projection.starts[6]).toBe(11);
    expect(projection.ends[6]).toBe(12);
  });

  it("finds one exact passage even when the rendered text has different whitespace", () => {
    const match = findExtractMatch(
      "A source\n\n  with   an extract.",
      "with an extract.",
    );

    expect(match).toEqual({ start: 9, end: 25 });
  });

  it("does not guess when a quote is ambiguous", () => {
    expect(
      findExtractMatch("Repeated claim. Another claim. Repeated claim.", "Repeated claim."),
    ).toBeNull();
  });

  it("uses stored context to resolve repeated text safely", () => {
    const match = findExtractMatch(
      "First context. Repeated claim. Second context. Repeated claim.",
      "Repeated claim.",
      "Second context.",
      "",
    );

    expect(match).not.toBeNull();
    expect(match?.start).toBeGreaterThan(30);
  });

  it("still finds the passage after whitespace-only source edits", () => {
    const projection = normalizeWithOffsets("Before\n\nA   passage\n\nAfter");
    const match = findExtractMatch(projection.text, "A passage");

    expect(match).toEqual({ start: 7, end: 16 });
    expect(projection.starts[match!.start]).toBe(8);
    expect(projection.ends[match!.end - 1]).toBe(19);
  });

  it("collects only children of the active source", () => {
    const source = doc({ id: "doc_source", content: "Parent source." });
    const child = doc({
      id: "doc_child",
      content: "A child extract.",
      source: {
        id: "doc_source",
        title: "Parent source",
        revision: "rev_old",
        selector: {
          quote: "A child extract.",
          prefix: "Parent",
          suffix: "source.",
          heading: "Section",
        },
      },
    });
    const unrelated = doc({
      id: "doc_other",
      content: "Not a child.",
      source: { id: "doc_elsewhere", title: "Elsewhere" },
    });

    const extracts = collectSourceExtracts(
      [source, child, unrelated],
      "doc_source",
      "rev_new",
    );

    expect(extracts).toEqual([
      {
        id: "doc_child",
        label: "A child extract.",
        quote: "A child extract.",
        prefix: "Parent",
        suffix: "source.",
        heading: "Section",
        sourceRevision: "rev_old",
        revisionChanged: true,
      },
    ]);
  });

  it("falls back to the child body for older extracts without a selector", () => {
    const source = doc({ id: "doc_source", content: "Parent." });
    const child = doc({
      id: "doc_legacy",
      content: "A legacy extract.",
      source: { id: "doc_source", title: "Parent" },
    });

    const extracts = collectSourceExtracts([source, child], "doc_source");

    expect(extracts[0]?.quote).toBe("A legacy extract.");
    expect(extracts[0]?.label).toBe("A legacy extract.");
  });

  it("collects parent-owned sidecar highlights alongside legacy source children", () => {
    const source = doc({ id: "doc_source", content: "Parent source." });
    const child = doc({
      id: "doc_sidecar",
      content: "A sidecar extract.",
      parentId: "doc_source",
    });
    const legacy = doc({
      id: "doc_legacy",
      content: "A legacy extract.",
      source: {
        id: "doc_source",
        title: "Parent",
        selector: { quote: "A legacy extract." },
      },
    });
    const highlight = {
      id: "hl_1",
      parentId: "doc_source",
      childId: "doc_sidecar",
      quote: "A sidecar extract.",
      prefix: "Parent",
      suffix: "source.",
      heading: "Section",
      parentRevision: "rev_old",
      createdAt: "2026-11-27T00:00:00.000Z",
    };

    const extracts = collectSourceExtracts(
      [source, child, legacy],
      "doc_source",
      "rev_new",
      [highlight],
    );

    expect(extracts.map((extract) => extract.id)).toEqual([
      "doc_sidecar",
      "doc_legacy",
    ]);
    expect(extracts[0]).toMatchObject({
      quote: "A sidecar extract.",
      prefix: "Parent",
      suffix: "source.",
      heading: "Section",
      sourceRevision: "rev_old",
      revisionChanged: true,
    });
  });

  it("prefers a parent-owned highlight over legacy source metadata for the same child", () => {
    const source = doc({ id: "doc_source", content: "Parent source." });
    const child = doc({
      id: "doc_child",
      content: "The child body.",
      parentId: "doc_source",
      source: {
        id: "doc_source",
        title: "Parent",
        selector: { quote: "The old quote." },
      },
    });
    const highlight = {
      id: "hl_1",
      parentId: "doc_source",
      childId: "doc_child",
      quote: "The sidecar quote.",
      createdAt: "2026-11-27T00:00:00.000Z",
    };

    const extracts = collectSourceExtracts(
      [source, child],
      "doc_source",
      source.revision,
      [highlight],
    );

    expect(extracts).toHaveLength(1);
    expect(extracts[0]?.quote).toBe("The sidecar quote.");
  });

  it("normalizes quotes without leaving surrounding whitespace", () => {
    expect(normalizeQuote(" \n A  passage \t ")).toBe("A passage");
  });
});
