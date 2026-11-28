import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const {
  buildContextMenu,
  normalizeFileName,
  revealLabel,
  sanitizeContextPayload,
} = require("../electron/context-menu.cjs") as {
  buildContextMenu: (
    payload: Record<string, unknown>,
    platform?: string,
  ) => Array<{ type: string; label?: string; command?: string; role?: string }>;
  normalizeFileName: (value: unknown) => string;
  revealLabel: (platform: string) => string;
  sanitizeContextPayload: (payload: unknown) => {
    kind: string;
    docId: string;
    label: string;
    fileName: string;
    selection: string;
    heading: string;
  };
};

describe("desktop context menus", () => {
  it("rejects paths and non-Markdown file names", () => {
    expect(normalizeFileName("topic.md")).toBe("topic.md");
    expect(normalizeFileName("../topic.md")).toBe("");
    expect(normalizeFileName("nested/topic.md")).toBe("");
    expect(normalizeFileName(".hidden.md")).toBe("");
    expect(normalizeFileName("topic.txt")).toBe("");
  });

  it("uses the platform-specific reveal label", () => {
    expect(revealLabel("win32")).toBe("Reveal in File Explorer");
    expect(revealLabel("darwin")).toBe("Show in Finder");
    expect(revealLabel("linux")).toBe("Show in Folder");
  });

  it("builds a library menu without document-body actions", () => {
    const items = buildContextMenu(
      { kind: "library", fileName: "topic.md", selection: "selected words" },
      "win32",
    );
    expect(
      items.map((item) =>
        item.type === "separator" ? "separator" : (item.label ?? item.role),
      ),
    ).toEqual([
      "Open document",
      "separator",
      "Copy citation",
      "Copy file path",
      "Reveal in File Explorer",
      "separator",
      "Delete document…",
    ]);
    expect(items.some((item) => item.command === "extract")).toBe(false);
  });

  it("only offers extraction for a document selection", () => {
    const withSelection = buildContextMenu({
      kind: "document",
      selection: "A selected proposition.",
      fileName: "topic.md",
    });
    const withoutSelection = buildContextMenu({
      kind: "document",
      selection: "",
      fileName: "topic.md",
    });
    expect(withSelection.map((item) => item.label)).toContain(
      "Extract selected text as topic",
    );
    expect(withSelection.map((item) => item.label)).toContain(
      "Copy quote with citation",
    );
    expect(withoutSelection.some((item) => item.command === "extract")).toBe(false);
    expect(withoutSelection.map((item) => item.label)).toContain("Copy citation");
  });

  it("returns native edit roles for the editor and text fields", () => {
    const editor = buildContextMenu({ kind: "editor" });
    const editorWithSelection = buildContextMenu({
      kind: "editor",
      selection: "A selected proposition.",
      fileName: "topic.md",
    });
    const editable = buildContextMenu({ kind: "editable" });
    expect(editor.filter((item) => item.role).map((item) => item.role)).toEqual([
      "undo",
      "redo",
      "cut",
      "copy",
      "paste",
      "selectAll",
    ]);
    expect(editorWithSelection.map((item) => item.label)).toEqual(
      expect.arrayContaining([
        "Extract selected text as topic",
        "Make cards from selected text",
        "Search library for selection",
      ]),
    );
    expect(editorWithSelection.some((item) => item.command === "extract")).toBe(true);
    expect(editorWithSelection.some((item) => item.command === "cards")).toBe(true);
    expect(editorWithSelection.filter((item) => item.role)).toHaveLength(6);
    expect(editable.filter((item) => item.role)).toHaveLength(6);
  });

  it("sanitizes payloads before they reach the main process", () => {
    const payload = sanitizeContextPayload({
      kind: "document",
      docId: 7,
      label: "A label",
      fileName: "nested/topic.md",
      selection: " selection ",
      heading: 12,
    });
    expect(payload).toMatchObject({
      kind: "document",
      docId: "",
      label: "A label",
      fileName: "",
      selection: " selection ",
      heading: "",
    });
  });
});
