import { describe, expect, it } from "vitest";
import type { Card } from "../../src/cards";
import type { Doc } from "../../src/data";
import type { HighlightRecord } from "../../src/highlights";
import { buildExtractCardContext } from "./card-context";

function doc(overrides: Partial<Doc> & Pick<Doc, "id" | "content">): Doc {
  return {
    title: overrides.title ?? "",
    kind: "Topic",
    createdAt: "2026-11-01T10:00:00.000Z",
    updatedAt: "2026-11-02T10:00:00.000Z",
    revision: "rev-1",
    ...overrides,
  };
}

function card(overrides: Partial<Card> & Pick<Card, "id" | "question">): Card {
  return {
    answer: "An answer.",
    parentId: "doc_parent",
    createdAt: "2026-11-01T10:00:00.000Z",
    revision: "card-rev-1",
    ...overrides,
  };
}

describe("buildExtractCardContext", () => {
  it("includes the ancestor path, the highlighted parent excerpt, and existing cards", () => {
    const root = doc({ id: "doc_root", title: "Root", content: "Root context." });
    const parent = doc({
      id: "doc_parent",
      title: "Parent article",
      parentId: root.id,
      content: "Before the selection. The selected claim is here. After the selection.",
    });
    const extract = doc({
      id: "doc_extract",
      content: "The selected claim is here.",
      parentId: parent.id,
    });
    const highlight: HighlightRecord = {
      id: "highlight_1",
      parentId: parent.id,
      childId: extract.id,
      quote: "The selected claim is here.",
      heading: "A heading",
      createdAt: "2026-11-01T10:00:00.000Z",
    };

    const context = buildExtractCardContext(
      extract,
      [root, parent, extract],
      [card({ id: "card_1", parentId: extract.id, question: "What was selected?" })],
      [highlight],
    );

    expect(context).toContain("Parent path: Root > Parent article");
    expect(context).toContain("Parent context (A heading):");
    expect(context).toContain("The selected claim is here.");
    expect(context).toContain("Existing cards under this extract");
    expect(context).toContain("What was selected?");
  });

  it("uses a parent card as context when the extract is nested under a card", () => {
    const parentCard = card({ id: "card_parent", question: "What is the thesis?" });
    const extract = doc({
      id: "doc_extract",
      content: "A supporting extract.",
      parentId: parentCard.id,
    });

    const context = buildExtractCardContext(extract, [extract], [parentCard], []);

    expect(context).toContain("Parent path: What is the thesis?");
    expect(context).toContain("Parent card context:");
    expect(context).toContain("What is the thesis?");
  });
});
