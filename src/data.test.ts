import { describe, expect, it } from "vitest";
import {
  buildDocumentTree,
  documentLabel,
  documentTitle,
  type Doc,
} from "./data";

function doc(id: string, content: string, parent?: string): Doc {
  return {
    id,
    title: "Internal title",
    kind: parent ? "Topic" : "Note",
    content,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    source: parent
      ? {
          id: parent,
          title: "Parent",
          fileName: "parent.md",
          revision: "rev",
          selector: { quote: content },
        }
      : undefined,
  };
}

describe("documentLabel", () => {
  it("uses the first readable text for an untitled document", () => {
    expect(documentLabel("First line of the note.\n\nSecond paragraph.")).toBe(
      "First line of the note.",
    );
    expect(documentLabel("## Heading\n\n- A list item with meaning.")).toBe(
      "Heading",
    );
    expect(documentLabel("## Training stages\n\nIn pretraining, a model learns.")).toBe(
      "Training stages",
    );
    expect(documentLabel("   ", "Untitled")).toBe("Untitled");
  });
});

describe("documentTitle", () => {
  it("uses an explicit title when one is stored", () => {
    expect(
      documentTitle({
        title: "Section heading",
        content: "The body starts here.",
        hasTitle: true,
      }),
    ).toBe("Section heading");
  });

  it("keeps the first-text fallback for untitled documents", () => {
    expect(
      documentTitle({
        title: "Stale derived title",
        content: "New first words.\n\nThe body changed.",
        hasTitle: false,
      }),
    ).toBe("New first words.");
  });
});

describe("buildDocumentTree", () => {
  it("places extracts directly under their source document", () => {
    const tree = buildDocumentTree([
      doc("parent", "A source document."),
      doc("child-a", "First extract.", "parent"),
      doc("child-b", "Second extract.", "parent"),
      doc("other", "An unrelated note."),
    ]);

    expect(tree.map((entry) => [entry.doc.id, entry.depth])).toEqual([
      ["parent", 0],
      ["child-a", 1],
      ["child-b", 1],
      ["other", 0],
    ]);
  });

  it("keeps extracting recursively without losing a document", () => {
    const tree = buildDocumentTree([
      doc("parent", "A source document."),
      doc("child", "An extract.", "parent"),
      doc("grandchild", "A smaller extract.", "child"),
    ]);

    expect(tree.map((entry) => [entry.doc.id, entry.depth])).toEqual([
      ["parent", 0],
      ["child", 1],
      ["grandchild", 2],
    ]);
  });

  it("uses an explicit navigation parent before extraction provenance", () => {
    const source = doc("source", "A source document.");
    const target = doc("target", "A destination branch.");
    const child = {
      ...doc("child", "A filed extract.", "source"),
      parentId: "target",
    };
    const tree = buildDocumentTree([source, target, child]);

    expect(tree.map((entry) => [entry.doc.id, entry.depth])).toEqual([
      ["source", 0],
      ["target", 0],
      ["child", 1],
    ]);
  });

  it("treats a missing parent as a root and survives a cycle", () => {
    const orphanTree = buildDocumentTree([doc("orphan", "An orphaned extract.", "missing")]);
    expect(orphanTree).toEqual([{ doc: expect.objectContaining({ id: "orphan" }), depth: 0 }]);

    const cyclic = buildDocumentTree([
      doc("a", "First cycle node.", "b"),
      doc("b", "Second cycle node.", "a"),
    ]);
    expect(cyclic.map((entry) => entry.doc.id).sort()).toEqual(["a", "b"]);
  });
});
