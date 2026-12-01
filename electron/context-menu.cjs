const path = require("node:path");

const CONTEXT_KINDS = new Set([
  "library",
  "library-card",
  "document",
  "editor",
  "editable",
  "chat",
]);

function normalizeFileName(value) {
  if (typeof value !== "string") return "";
  const name = value.trim();
  if (!name || name.startsWith(".")) return "";
  if (name.includes("/") || name.includes("\\")) return "";
  if (name !== path.basename(name)) return "";
  if (!name.toLowerCase().endsWith(".md")) return "";
  return name;
}

function sanitizeContextPayload(raw) {
  const source = raw && typeof raw === "object" ? raw : {};
  return {
    kind: CONTEXT_KINDS.has(source.kind) ? source.kind : "document",
    docId: typeof source.docId === "string" ? source.docId.slice(0, 128) : "",
    cardId: typeof source.cardId === "string" ? source.cardId.slice(0, 128) : "",
    label: typeof source.label === "string" ? source.label.slice(0, 240) : "",
    fileName: normalizeFileName(source.fileName),
    selection:
      typeof source.selection === "string" ? source.selection.slice(0, 20_000) : "",
    heading: typeof source.heading === "string" ? source.heading.slice(0, 240) : "",
    processed: source.processed === true,
  };
}

function revealLabel(platform = process.platform) {
  if (platform === "win32") return "Reveal in File Explorer";
  if (platform === "darwin") return "Show in Finder";
  return "Show in Folder";
}

function buildContextMenu(payload, platform = process.platform) {
  const items = [];
  const separator = { type: "separator" };
  const command = (label, value) => ({ type: "command", label, command: value });
  const action = (label, value) => ({ type: "action", label, action: value });
  const role = (value) => ({ type: "role", role: value });
  const hasFile = Boolean(payload.fileName);
  const hasSelection =
    typeof payload.selection === "string" && payload.selection.trim().length >= 2;

  if (payload.kind === "library") {
    items.push(command("Create new document", "new-document"));
    items.push(command("Create new card", "new-card"));
    items.push(separator);
    items.push(action("Copy citation", "copy-citation"));
    if (hasFile) {
      items.push(action("Copy file path", "copy-path"));
      items.push(action(revealLabel(platform), "reveal"));
    }
    items.push(separator);
    items.push(
      command(
        payload.processed ? "Mark as unprocessed" : "Mark as processed",
        "toggle-processed",
      ),
    );
    items.push(separator);
    items.push(command("Delete document…", "delete"));
    return items;
  }

  if (payload.kind === "library-card") {
    items.push(command("Create new document", "new-document"));
    items.push(command("Create new card", "new-card"));
    if (payload.cardId) {
      items.push(separator);
      items.push(command("Delete card…", "delete-card"));
    }
    return items;
  }

  if (payload.kind === "document") {
    if (hasSelection) {
      items.push(command("Extract selected text as topic", "extract"));
      items.push(command("Set selected text as document title", "set-title"));
      items.push(command("Search library for selection", "search"));
      items.push(separator);
      items.push(action("Copy quote with citation", "copy-quote"));
      items.push(role("copy"));
    }
    items.push(action("Copy citation", "copy-citation"));
    if (hasFile) {
      items.push(action("Copy file path", "copy-path"));
      items.push(action(revealLabel(platform), "reveal"));
    }
    items.push(separator);
    items.push(command("Delete document…", "delete"));
    return items;
  }

  if (payload.kind === "editor") {
    if (hasSelection) {
      items.push(command("Extract selected text as topic", "extract"));
      items.push(command("Set selected text as document title", "set-title"));
      items.push(command("Make cards from selected text", "cards"));
      items.push(command("Search library for selection", "search"));
      items.push(separator);
    }
    items.push(role("undo"));
    items.push(role("redo"));
    items.push(separator);
    items.push(role("cut"));
    items.push(role("copy"));
    items.push(role("paste"));
    items.push(role("selectAll"));
    return items;
  }

  if (payload.kind === "editable") {
    items.push(role("undo"));
    items.push(role("redo"));
    items.push(separator);
    items.push(role("cut"));
    items.push(role("copy"));
    items.push(role("paste"));
    items.push(role("selectAll"));
    return items;
  }

  return [role("copy"), role("selectAll")];
}

module.exports = {
  buildContextMenu,
  normalizeFileName,
  revealLabel,
  sanitizeContextPayload,
};
