# Using Knowledge OS

Knowledge OS has three surfaces that stay out of each other's way: a library on the left, a document in the middle, and an assistant on the right. The library is yours to shape. The assistant is optional. Your documents remain ordinary Markdown files.

This guide follows the working app from the library through writing, extracts, cards, review, and project context.

## The workspace

- The left rail holds the library tree and search. Drag its divider to resize it; double-click the divider to reset it. The same applies to the assistant rail.
- The center is the current document, card, project view, or review.
- The right rail is the assistant. It needs a connected, tool-capable model before it can chat.
- `Ctrl+B` hides or shows the library when focus is outside the rich editor. `Ctrl+Alt+B` toggles the assistant from anywhere.
- `Ctrl+K` or `/` focuses library search when the editor is not focused.
- `Ctrl+N` creates a new document and focuses its editor.

The desktop window opens maximized to the current monitor's work area. The Windows taskbar and normal window frame remain available.

## The library

The library is one expandable tree beneath a virtual collection root. The root name comes from the bundle's `index.md`; rename it with the pencil action beside the root.

- Any item can contain any item. Documents can sit under cards, cards under documents, and cards under cards.
- Entries use their explicit title when they have one. Untitled documents and extracts fall back to their first readable block, including a leading heading.
- Right-click a document or card and choose **Create new document** or **Create new card** to create inside it. There is no permanent New document button at the top of the library.
- Click a row to open it. Click a caret to expand or collapse a branch.
- Ctrl/Cmd-click toggles a row in the current selection.
- Shift-click selects every descendant of every row in the visible range. The selection bar reports descendants that are hidden by a collapsed branch.
- Drag selected rows onto another row or the collection root to move the selected branches together. Dragging an unselected row moves only that row. An item cannot be moved into its own branch.
- Delete from a row's options menu, or delete a selection from the selection bar. Delete cascades through descendants and shows the document and card counts plus a warning when the branch has children. Card schedule entries are removed with their cards.
- Search covers document labels and body passages. Selecting a search result opens the matching document.

The collection root is navigation, not a document. It does not appear in the review queue, search results, or the assistant's document tools.

## Writing

The rich editor is built on [Muya](https://github.com/marktext/marktext/tree/develop/packages/muya), the MIT-licensed editor core from MarkText. It is loaded lazily so the initial window stays light.

- Documents open blank and do not require a title.
- Headings, lists, quotes, code, links, and tables render as you type.
- The editor receives only the document body. YAML frontmatter (`id`, `type`, `created`, `updated`, `status`, and optional `parentId`) stays app-owned and is not shown in the editor.
- Autosave writes each change after a short pause. A save conflict returns a reload action instead of overwriting newer text.
- An external edit from another Markdown editor is detected by a file watcher. When the open document changes on disk, the UI shows **Changed on disk — Reload**.
- There is no separate Preview tab; the editor is the writing and reading surface.
- Undo works with `Ctrl+Z`; redo is `Ctrl+Shift+Z` or `Ctrl+Y`. The same shortcuts work in ordinary text fields such as cards, project memory, and chat.
- With text selected, `Ctrl+B`, `Ctrl+I`, `Ctrl+U`, and the other inline-format shortcuts apply. `Ctrl+K` inserts a link while the editor is focused. `/` at the start of a block opens the block menu.
- Drop or paste a PNG, JPEG, GIF, or WebP image up to 12 MB to store it in the collection's `attachments/` folder and insert a relative Markdown image at the drop or cursor position. SVG and non-image files are rejected. Images stay inside the portable collection.

### Titles

A document does not need a title. To set one, select text and use **Set selected text as document title** from the native context menu. The title is stored in frontmatter without changing the body, and the library and citations use it immediately.

Extracts do not inherit a parent title. Until you deliberately set a title, an extract is labelled from its first readable block, including a heading.

## Extracts

Extraction is the core reading action. Select a passage in Write or Review and press `Alt+X`, or choose **Extract selected text as topic** from the native context menu.

- The selection becomes a new child `Topic` document containing the selected text.
- The child's `parentId` records navigation. The source is not modified.
- The exact quote selector is stored in the parent-owned `highlights.jsonl` sidecar, not in the child Markdown. This keeps the `.md` files clean in MarkText, VS Code, Obsidian, and other editors.
- The source keeps the extract highlighted in Write and Review. The header reports how many extracts belong to the open document and how many no longer match.
- If an edit makes a quote ambiguous or removes it, the extract is marked stale in the header instead of being highlighted in the wrong place.
- Extraction is a copy, not a cut. The source passage stays in place.
- In Review, extraction keeps Review active. **Open** on the extract notice adds the new child to the current review session.

Extracts are ordinary Markdown topics. You can edit them, move them, nest them, review them, and extract from them again.

## Cards

Cards are question-and-answer pairs stored separately in `cards.jsonl`. They are not Markdown documents, but they appear as nodes in the same library tree.

- A card can be made from an exact source passage or authored directly.
- Open an extract and choose **Make cards** to ask the connected model to turn the whole extract into review cards. The model can read the extract's parent context and existing cards, follows SuperMemo's principles for atomic questions, and decides how many cards the material warrants. Cards are created immediately under the extract; the library tree shows them. Use **Undo** in the notice to remove the batch.
- Select a passage and choose **Make cards from selected text** to ask the connected model for cards from that passage. The source and its revision must still match; the model cannot write partial cards from an ambiguous quote.
- A unified tree can contain cards, documents, or other cards. Cards made from a passage start under the source document; manual cards start under the branch that was active when you created them.
- Selecting a card opens its own question-and-answer editor. The fields start at the same height and autosave. There is no Save button.
- Cards made from a passage keep a short, non-clickable `sourceLabel`. The source link, source revision, and quote are not stored on the card.
- The card editor supports **Create card**. To delete a card, right-click its row in the library or open its options menu and choose **Delete card…**; deletion uses the same cascade warning as the library.

There is no separate card library or **All cards** page. Use the unified tree or search.

## Review

**Review** is available from the upper-right of both document and card views. It combines due topics and due cards into one interleaved session.

### Topics

Every non-empty, unprocessed document and extract is an independent topic. Opening a due topic automatically applies its next fixed interval. The ladder is:

```text
1, 3, 7, 16, 35, 75, 160, 340 days
```

After 340 days, the interval repeats. Topic review has no Again/Hard/Good/Easy grades; the reading event itself is the review. A topic opens directly in the rich editor and can be edited while reviewing. The edit autosaves and does not change its schedule.

### Processed documents

To retire a document from scheduled review without deleting it, right-click its library row or open its options menu and choose **Mark as processed**. The document keeps its place in the tree, remains readable and editable, and its extracts and cards remain in the library and continue to review independently.

Processed documents are excluded from due counts, the review queue, and next-due calculations. Their review history is preserved. Their library entry and status dot are muted so they read as retired. Opening the document from the library is passive review: it does not appear in the queue and does not change the schedule.

Choose **Mark as unprocessed** to return it to review with its previous schedule and history. Processing is always manual; extracting text or making cards never marks a document processed.

### Cards

Cards use FSRS-7 with 90% desired retention. A card starts with its question; choose **Show answer**, then **Again**, **Hard**, **Good**, or **Easy**. Each grade previews its next interval. Revealing the answer does not advance the schedule; only the grade does.

After the answer is revealed, the question and answer are editable at normal body-text size. Editing autosaves without changing the current schedule.

### The session

- The first item follows whichever queue is due earliest; the longer queue supplies the rest.
- **Next** waits for pending edits to save before moving on.
- **Back** revisits earlier items without reopening a topic or regrading a card.
- A topic does not advance a second time when revisited. A graded card returns with its answer and grade intact.
- The header shows combined progress. The footer names the next kind.
- Due topics and cards are separate schedulers; one review session does not make their intervals interchangeable.

## Project context

Open **Settings** in the library footer, then **Project context**. This is a separate space for things the assistant should know about the project, not library documents.

- `project/memory.md` is durable project memory. It is injected into the assistant's system prompt within a size limit.
- `project/skills/*.md` are user-authored skills. Each has `name` and `description` frontmatter. The assistant sees the index and loads the full skill with `read_skill` only when it is relevant.
- Memory and skills are trusted user-authored instructions. They are never searchable library evidence and cannot be cited.
- The assistant can read memory and skills but has no tool to create, edit, or delete either store. Those edits are user-facing and revision-checked.
- Project context survives in the collection; it is not a separate cloud service.

## Keyboard shortcuts

| Shortcut | Action |
|---|---|
| `Ctrl+N` | Create a document and focus the editor |
| `Ctrl+K` or `/` | Focus library search when the editor is not focused |
| `Ctrl+B` | Toggle the library rail |
| `Ctrl+Alt+B` | Toggle the assistant rail |
| `Alt+X` | Extract the selected text into a child topic |
| `Ctrl+Shift+Enter` | Mark or unmark the current document as processed |
| `Ctrl+Z` | Undo the current editor or text field |
| `Ctrl+Shift+Z` / `Ctrl+Y` | Redo |
| `Ctrl+B` / `Ctrl+I` / `Ctrl+U` | Bold / italic / underline in the editor |
| `Ctrl+K` | Insert a link while the editor is focused |

Right-click menus are native Electron menus. A browser-only dev window does not provide the same native file and selection actions.

## Data ownership

The Markdown files are the primary documents. Cards, schedules, review history, project context, and the extraction sidecar live beside them in the collection; they are not hidden in browser storage. The exact bundle layout and API are in [Development and architecture](development.md).

In the installed app the collection lives at `%APPDATA%\Knowledge OS\data`. Back it up by copying the folder. If you want to inspect or edit the documents, they are already ordinary Markdown files.
