import { describe, expect, it } from "vitest";
import { citedCitations } from "./citations";
import type { Citation } from "./data";

const citations: Citation[] = [
  { index: 1, docId: "doc_one", label: "one.md", heading: "First" },
  { index: 2, docId: "doc_two", label: "two.md", heading: "Second" },
  { index: 3, docId: "doc_three", label: "three.md", heading: "Third" },
];

describe("citedCitations", () => {
  it("keeps only sources referenced by an inline citation", () => {
    expect(citedCitations("Only this passage [2] matters.", citations)).toEqual([
      citations[1],
    ]);
  });

  it("supports grouped and ranged citation numbers", () => {
    expect(citedCitations("Both [1, 3] agree.", citations)).toEqual([
      citations[0],
      citations[2],
    ]);
    expect(citedCitations("See [1-2].", citations)).toEqual([
      citations[0],
      citations[1],
    ]);
  });

  it("deduplicates repeated references and preserves source order", () => {
    expect(citedCitations("[3] then [1] then [3].", citations)).toEqual([
      citations[0],
      citations[2],
    ]);
  });

  it("shows no sources when the answer does not cite any", () => {
    expect(citedCitations("A general answer without library evidence.", citations)).toEqual([]);
    expect(citedCitations("", citations)).toEqual([]);
    expect(citedCitations("[4]", citations)).toEqual([]);
    expect(citedCitations("[1]", undefined)).toEqual([]);
  });
});
