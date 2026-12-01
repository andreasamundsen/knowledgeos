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
    cardId: string;
    label: string;
    fileName: string;
    selection: string;
    heading: string;
    processed: boolean;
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

  it("builds a library menu with creation actions and without document-body actions", () => {
    const items = buildContextMenu(
      { kind: "library", fileName: "topic.md", selection: "selected words" },
      "win32",
    );
    expect(
      items.map((item) =>
        item.type === "separator" ? "separator" : (item.label ?? item.role),
      ),
    ).toEqual([
      "Create new document",
      "Create new card",
      "separator",
      "Copy citation",
      "Copy file path",
      "Reveal in File Explorer",
      "separator",
      "Mark as processed",
      "separator",
      "Delete document…",
    ]);
    expect(items.some((item) => item.label === "Open document")).toBe(false);
    expect(items.some((item) => item.command === "extract")).toBe(false);

    const processedItems = buildContextMenu(
      { kind: "library", fileName: "topic.md", processed: true },
      "win32",
    );
    expect(processedItems.map((item) => item.label)).toContain("Mark as unprocessed");
    expect(processedItems.some((item) => item.command === "toggle-processed")).toBe(true);
  });

  it("adds deletion only to a real card row, not the collection root", () => {
    const cardItems = buildContextMenu(
      { kind: "library-card", cardId: "card_1" },
      "win32",
    );
    expect(
      cardItems.map((item) =>
        item.type === "separator" ? "separator" : (item.label ?? item.role),
      ),
    ).toEqual([
      "Create new document",
      "Create new card",
      "separator",
      "Delete card…",
    ]);
    expect(cardItems.some((item) => item.label === "Open card")).toBe(false);

    const rootItems = buildContextMenu({ kind: "library-card" }, "win32");
    expect(rootItems.some((item) => item.command === "delete-card")).toBe(false);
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
      "Set selected text as document title",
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
        "Set selected text as document title",
        "Make cards from selected text",
        "Search library for selection",
      ]),
    );
    expect(editorWithSelection.some((item) => item.command === "extract")).toBe(true);
    expect(editorWithSelection.some((item) => item.command === "set-title")).toBe(true);
    expect(editorWithSelection.some((item) => item.command === "cards")).toBe(true);
    expect(editorWithSelection.filter((item) => item.role)).toHaveLength(6);
    expect(editable.filter((item) => item.role)).toHaveLength(6);
  });

  it("sanitizes payloads before they reach the main process", () => {
    const payload = sanitizeContextPayload({
      kind: "library-card",
      docId: 7,
      cardId: 9,
      label: "A label",
      fileName: "nested/topic.md",
      selection: " selection ",
      heading: 12,
      processed: true,
    });
    expect(payload).toMatchObject({
      kind: "library-card",
      docId: "",
      cardId: "",
      label: "A label",
      fileName: "",
      selection: " selection ",
      heading: "",
      processed: true,
    });
  });
});
