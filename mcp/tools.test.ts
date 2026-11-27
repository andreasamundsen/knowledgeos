import { describe, expect, it } from "vitest";
import type { Doc } from "../src/data";
import type { ReviewQueue } from "../src/review";
import {
  summarizeDocument,
  summarizeDocumentTree,
  summarizeDocuments,
  summarizeReviewQueue,
} from "./tools";

const source: Doc = {
  id: "doc_source",
  title: "Source",
  kind: "Source",
  content: "A source body.",
  createdAt: "2026-11-01T00:00:00.000Z",
  updatedAt: "2026-11-02T00:00:00.000Z",
  source: undefined,
};

const child: Doc = {
  id: "doc_child",
  title: "Child",
  kind: "Topic",
  content: "An extracted body.",
  createdAt: "2026-11-02T00:00:00.000Z",
  updatedAt: "2026-11-03T00:00:00.000Z",
  source: {
    id: "doc_source",
    title: "Source",
    fileName: "source.md",
  },
};

describe("MCP tool summaries", () => {
  it("summarizes a document without its body", () => {
    const summary = summarizeDocument(child);

    expect(summary).toMatchObject({
      id: "doc_child",
      title: "Child",
      kind: "Topic",
      sourceId: "doc_source",
      contentChars: child.content.length,
    });
    expect("content" in summary).toBe(false);
  });

  it("summarizes a list and preserves order", () => {
    expect(summarizeDocuments([child, source]).map((doc) => doc.id)).toEqual([
      "doc_child",
      "doc_source",
    ]);
  });

  it("returns a depth-first source/extract tree", () => {
    const tree = summarizeDocumentTree([source, child]);

    expect(tree).toEqual([
      {
        id: "doc_source",
        title: "Source",
        kind: "Source",
        depth: 0,
        parentId: null,
      },
      {
        id: "doc_child",
        title: "Child",
        kind: "Topic",
        depth: 1,
        parentId: "doc_source",
      },
    ]);
  });

  it("summarizes the review queue without mutating or listing bodies", () => {
    const queue: ReviewQueue = {
      today: "2026-11-24",
      dueCount: 1,
      nextDue: null,
      intervals: [1, 3, 7],
      scheduleVersion: "topic-v1",
      items: [
        {
          document: child,
          due: "2026-11-24",
          stage: 0,
          lastReviewedAt: null,
        },
      ],
    };

    const summary = summarizeReviewQueue(queue);
    expect(summary).toMatchObject({
      today: "2026-11-24",
      dueCount: 1,
      items: [
        {
          id: "doc_child",
          due: "2026-11-24",
          stage: 0,
          lastReviewedAt: null,
        },
      ],
    });
    expect("document" in summary.items[0]).toBe(false);
    expect("content" in summary.items[0]).toBe(false);
  });
});
