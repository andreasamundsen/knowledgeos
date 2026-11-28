import { describe, expect, it } from "vitest";
import type { Card } from "./cards";
import type { Doc } from "./data";
import {
  buildLibraryBranchOptions,
  buildLibraryTree,
  documentAncestorIds,
  filterLibraryTree,
  flattenLibraryTree,
} from "./library";

function doc(id: string, content: string, options: { parentId?: string; sourceId?: string } = {}): Doc {
  return {
    id,
    title: id,
    kind: options.parentId || options.sourceId ? "Topic" : "Note",
    content,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...(options.parentId ? { parentId: options.parentId } : {}),
    ...(options.sourceId
      ? {
          source: {
            id: options.sourceId,
            title: "Source",
            fileName: "source.md",
            revision: "rev",
            selector: { quote: content },
          },
        }
      : {}),
  };
}

function card(id: string, question: string, options: { parentId?: string; sourceId?: string } = {}): Card {
  return {
    id,
    question,
    answer: "Answer",
    ...(options.parentId ? { parentId: options.parentId } : {}),
    ...(options.sourceId
      ? {
          sourceId: options.sourceId,
          sourceLabel: "Source",
          sourceRevision: "rev",
          sourceQuote: question,
        }
      : {}),
    createdAt: "2026-01-01T00:00:00.000Z",
    revision: "revision",
  };
}

describe("buildLibraryTree", () => {
  it("keeps old extraction nesting and files source-backed cards under their source", () => {
    const tree = buildLibraryTree(
      [
        doc("parent", "A source document."),
        doc("child", "An extract.", { sourceId: "parent" }),
        doc("other", "An unrelated note."),
      ],
      [card("card-source", "What is the source?", { sourceId: "parent" })],
    );

    expect(tree.map((node) => [node.kind, node.id])).toEqual([
      ["document", "parent"],
      ["document", "other"],
    ]);
    const parent = tree[0];
    expect(parent.children.map((node) => [node.kind, node.id])).toEqual([
      ["document", "child"],
      ["card", "card-source"],
    ]);
    expect(parent.children[0].depth).toBe(1);
    expect(parent.children[1].depth).toBe(1);
  });

  it("uses explicit navigation parents independently from provenance", () => {
    const tree = buildLibraryTree(
      [
        doc("source", "Source."),
        doc("target", "Target."),
        doc("child", "Child.", { sourceId: "source", parentId: "target" }),
      ],
      [card("card-child", "Where is this card?", { sourceId: "source", parentId: "target" })],
    );

    expect(tree.map((node) => node.id)).toEqual(["source", "target"]);
    expect(tree[0].children).toEqual([]);
    expect(tree[1].children.map((node) => [node.kind, node.id])).toEqual([
      ["document", "child"],
      ["card", "card-child"],
    ]);
  });

  it("falls back to a source when an explicit parent is missing and leaves orphans at the root", () => {
    const tree = buildLibraryTree(
      [
        doc("source", "Source."),
        doc("child", "Child.", { sourceId: "source", parentId: "missing" }),
      ],
      [],
    );

    expect(tree.map((node) => node.id)).toEqual(["source"]);
    expect(tree[0].children[0].id).toBe("child");

    const orphanTree = buildLibraryTree([], [card("orphan", "Orphan card.")]);
    expect(orphanTree.map((node) => node.id)).toEqual(["orphan"]);
  });

  it("survives a parent cycle without dropping documents", () => {
    const tree = buildLibraryTree(
      [
        doc("a", "A.", { parentId: "b" }),
        doc("b", "B.", { parentId: "a" }),
      ],
      [],
    );
    expect(flattenLibraryTree(tree, new Set()).map((node) => node.id).sort()).toEqual([
      "a",
      "b",
    ]);
  });
});

describe("flattenLibraryTree", () => {
  it("hides descendants of collapsed branches but keeps the branches visible", () => {
    const tree = buildLibraryTree(
      [
        doc("parent", "Parent."),
        doc("child", "Child.", { parentId: "parent" }),
        doc("grandchild", "Grandchild.", { parentId: "child" }),
      ],
      [card("card-child", "Card.", { parentId: "parent" })],
    );
    const flattened = flattenLibraryTree(tree, new Set(["parent"]));

    expect(flattened.map((node) => node.id)).toEqual(["parent"]);
    const expanded = flattenLibraryTree(tree, new Set());
    expect(expanded.map((node) => node.id)).toEqual([
      "parent",
      "child",
      "grandchild",
      "card-child",
    ]);
  });
});

describe("filterLibraryTree", () => {
  it("keeps matching nodes and their ancestors, including card matches", () => {
    const tree = buildLibraryTree(
      [
        doc("parent", "Parent content."),
        doc("child", "A distinctive child topic.", { parentId: "parent" }),
      ],
      [card("card-child", "What makes the child distinctive?", { parentId: "child" })],
    );

    const filtered = filterLibraryTree(tree, "distinctive");
    expect(filtered.map((node) => node.id)).toEqual(["parent"]);
    expect(filtered[0].children.map((node) => node.id)).toEqual(["child"]);
    expect(filtered[0].children[0].children.map((node) => node.id)).toEqual([
      "card-child",
    ]);
  });

  it("finds a card by its question and answer", () => {
    const tree = buildLibraryTree(
      [doc("parent", "Parent.")],
      [card("card-child", "A memorable question?", { parentId: "parent" })],
    );

    expect(filterLibraryTree(tree, "memorable")[0].children[0].id).toBe("card-child");
    expect(filterLibraryTree(tree, "answer")[0].children[0].id).toBe("card-child");
  });
});

describe("branch options", () => {
  it("lists every document as a destination with its path and depth", () => {
    const options = buildLibraryBranchOptions([
      doc("parent", "Parent label."),
      doc("child", "Child label.", { parentId: "parent" }),
    ]);

    expect(options).toEqual([
      { id: "parent", label: "Parent label.", path: ["Parent label."], depth: 0 },
      {
        id: "child",
        label: "Child label.",
        path: ["Parent label.", "Child label."],
        depth: 1,
      },
    ]);
  });

  it("returns ancestors for revealing a newly created child", () => {
    const docs = [
      doc("root", "Root."),
      doc("middle", "Middle.", { parentId: "root" }),
      doc("leaf", "Leaf.", { parentId: "middle" }),
    ];
    expect(documentAncestorIds(docs, "leaf")).toEqual(["root", "middle"]);
    expect(documentAncestorIds(docs, "root")).toEqual([]);
  });
});
