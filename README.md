# Knowledge OS

## Vision

Knowledge OS is building toward an open-source knowledge management platform that combines the best of four traditions: **SuperMemo-style spaced repetition**, an **Obsidian-style personal wiki**, **LearnHarness-style AI-personalized learning**, and an **AI harness in the spirit of Hermes**. It is built on open, well-maintained standards and formats—Markdown for documents, with inspectable local data for cards and review state—so knowledge stays portable, understandable, and under the user's control. The long-term goal is one local-first system that runs on every major operating system and connects what you read, what you write, what you remember, and how AI helps you learn.

A local-first Markdown library with a three-pane reading surface, a rich Write editor, topic extraction, a unified interleaved review queue for fixed-interval topics and FSRS-7 cards, project memory and reusable skills, and a document agent that can read and make undoable edits in the assistant rail.

Documents are ordinary Markdown files with YAML frontmatter, stored in `documents/`. A small local Node service owns reads and writes; the React app never stores document bodies in browser storage. Documents do not need a title: an explicit title can be set from selected text and is stored in frontmatter; until then, the library names the entry from its first readable block, including a leading heading. Extracts are untitled when created and only get a title when you explicitly set one. Extracts appear as nested children of the document they came from. Images can be dropped onto the Write editor or pasted from the clipboard; the app stores them under the collection’s `attachments/` directory and inserts portable relative Markdown at the drop or cursor position. The library is one expandable tree of documents and cards beneath a virtual collection root named from the bundle's `index.md`. Any item may contain any item: documents can sit under cards, cards can sit under cards, and the tree is the user's to shape. Cards made from a passage start under that source document by default, manual cards sit under the branch selected when you create them, and a plain source label is kept as optional metadata—not a link. Selecting a card opens its own question-and-answer editor; cards are reached through the same library tree as documents. Ctrl/Cmd-click toggles a row in the selection, Shift-click selects every descendant of every row in the visible range, and selected branches can be dragged together or deleted together with a cascade warning. Write mode uses [Muya](https://github.com/marktext/marktext/tree/develop/packages/muya), the MIT-licensed editor core from MarkText, lazy-loaded so the initial app stays light. Passages already extracted from the open document are highlighted in Write and Review, with a slim right-margin extract rail and a header count; at narrow stage widths the rail collapses to the header count so the text column stays readable. Stale extracts are called out instead of being highlighted in the wrong place.

Review cards are stored separately from Markdown documents. A card can be grounded in one exact source passage or authored directly; both live in `cards.jsonl`. Every card is scheduled by FSRS-7 with Again/Hard/Good/Easy grades. Cards appear as navigable nodes in the library tree but are not Markdown topics. Review interleaves due topics and cards into one session, while their scheduling state stays separate, so neither scheduler has to pretend the other's intervals or grades apply. Card navigation uses `parentId`; a card may carry a plain `sourceLabel` for context but never links back to a source document, revision, or quote.

Project memory and skills are separate again: both live under `project/`, never enter the document index, search, extraction tree, or review queue, and are never cited as evidence. Memory is injected into the assistant’s system prompt. Skills are listed by name and description; the agent loads the full instructions with `read_skill` only when they are relevant.

## Run

```bash
npm install
npm run dev
```

Open `http://127.0.0.1:5173`. The Vite dev server proxies `/api` to the local service on `http://127.0.0.1:4317`.

Useful commands:

```bash
npm run dev:desktop # Vite + API + Electron window
npm run desktop     # Electron only, when Vite and the API are already running
npm run build:desktop # typecheck, renderer build, and bundled production API
npm run dist        # build the NSIS installer in release/
npm run mcp         # read-only MCP server on stdio
npm run typecheck   # TypeScript, client and server
npm test            # store, retrieval, model/tool-stream, review, cards, project, auth, agent/write, MCP, extract matching, and migration tests
npm run build       # typecheck + production renderer build
```

Set `KNOWLEDGE_BUNDLE` to point the service at a different bundle directory. `PORT` and `HOST` change the API listener; if you change the port, update the `/api` proxy target in `vite.config.ts` as well.

### Migrating legacy extracts

Older extract documents stored their selector under a child-owned `source` block. Migration copies those selectors into the parent-owned `highlights.jsonl` sidecar and can remove the old block from the Markdown. The command is a dry run unless `--apply` is passed, and an applied migration creates a sibling bundle backup by default.

```bash
# Inspect what would change
npm run migrate:highlights -- --bundle="C:/path/to/data"

# Backfill the sidecar while leaving legacy source blocks in place
npm run migrate:highlights -- --bundle="C:/path/to/data" --apply

# Remove legacy source blocks after the sidecar-aware client is installed
npm run migrate:highlights -- --bundle="C:/path/to/data" --apply --strip-source
```

`--strip-source` should only be used with a client that reads `highlights.jsonl`; the installed app must be updated first. `--no-backup` skips the automatic sibling backup. Stop the installed app or any other process that has the bundle open before `--apply`, since the command does not coordinate with a running API. The command is idempotent, skips extracts whose source document no longer exists, and does not rewrite documents that are already migrated.

### Install on Windows

Build a per-user Windows installer and install it with:

```bash
npm run dist
./release/Knowledge-OS-Setup-0.1.20.exe
```

The installer is an unsigned beta; Windows SmartScreen may warn until the build is code-signed. It installs per user, without administrator rights, under `%LOCALAPPDATA%\Programs\knowledge-os`. It creates a desktop shortcut and a Start Menu entry, installs the API bundle beside the app, and keeps your library at `%APPDATA%\Knowledge OS\data`. The data directory survives an uninstall unless you delete it yourself.

The installed app starts its own local API on a free loopback port. The renderer is served from a custom `knowledge://app/` protocol; the API token is injected by Electron's session request hook, not exposed to the renderer. Dev credentials from a parent shell are stripped from the packaged API process. To preserve an existing development library, copy `knowledge/` to `%APPDATA%\Knowledge OS\data` before the first launch. The installer is unsigned and not an auto-update channel.

### Desktop shell

`npm run dev:desktop` starts Vite, the local API, and a development Electron window. `npm run desktop` launches the Electron shell against an already-running Vite and API. In a packaged install, the same Electron main process starts the bundled API, serves the production renderer from `knowledge://app/`, and does not require Vite or a separate server. Right-click menus are native Electron menus, not browser menus:

- Library entries: create new document, create new card, copy citation, copy file path, reveal in File Explorer, delete. Left-click a row to open it.
- Select text in the Write editor and press `Alt+X` (or right-click the selection) to extract it into a new `Topic` child document. The child contains the selected text; its quote selector is recorded in the parent-owned `highlights.jsonl` sidecar instead of the child frontmatter, so the Markdown stays clean. The parent is not modified. Write mode stays on the source after extraction and paints the new extract in place. Exact quotes are highlighted; if later edits make a quote ambiguous or absent, the extract appears as stale in the rail and header instead of being highlighted in the wrong place. This marking is a view-only editor layer: it stores no offsets, does not change Markdown, and leaves export output unchanged.
- Selecting text no longer opens a floating action pill. In the native Electron shell, right-clicking a selection opens a native menu with **Extract selected text as topic**, **Set selected text as document title**, **Make cards from selected text**, **Search library for selection**, copy/citation, and edit actions. **Set selected text as document title** writes the title to frontmatter without changing the body, so the library tree and citations use the selected text immediately; untitled documents keep their first-text fallback. **Make cards** asks the connected tool-capable model for one to five cards from the exact selected passage, writes them to the separate card store, and offers **Undo** in a short-lived notice. Review extraction is also available from the right-click menu; during Review it stays in Review, and **Open** from the notice adds the new extract to the current session.
- Press `Ctrl+Z` to undo and `Ctrl+Shift+Z` or `Ctrl+Y` to redo in the rich editor and ordinary text fields; cut/copy/paste and select-all remain native. The rich editor uses Muya's document history; plain fields use a grouped text history, so one undo removes a typed run. Selected editor text also offers extraction and search.

The development shell and the packaged app share the same renderer and IPC boundary. File actions are restricted to Markdown files inside the active bundle, and the renderer never receives a general filesystem API.

### MCP access (read-only)

The app exposes a read-only MCP server over stdio. It lists documents, reads one document by stable ID, searches passages, returns the document navigation tree with navigation parents and extraction ancestry, and reads the due-topic queue. It has no create/update/delete tools, no raw file or path tool, no shell, and no external network beyond the local API. The full contract is in [docs/agent-tool-contract.md](docs/agent-tool-contract.md).

The API now issues a per-run token and writes it to `knowledge/.runtime/api-token`. Every `/api` route requires it. The Vite dev proxy adds the token to same-origin requests, so the browser UI works unchanged. The MCP adapter reads the same file (or `KNOWLEDGE_API_TOKEN`) and proxies the API rather than opening the bundle as a second writer. Browser origins other than `127.0.0.1:5173` and `localhost:5173` are rejected. Vite's filesystem deny list blocks `/knowledge/**`, so raw Markdown and the token are not served as static files.

For a local client, start the API first and run:

```bash
npm run mcp
```

Example Hermes MCP configuration:

```yaml
mcp_servers:
  knowledge_os:
    command: "node"
    args:
      - "C:/Users/andre/knowledge-os/node_modules/tsx/dist/cli.mjs"
      - "C:/Users/andre/knowledge-os/mcp/server.ts"
    env:
      KNOWLEDGE_BUNDLE: "C:/Users/andre/knowledge-os/knowledge"
      KNOWLEDGE_API_URL: "http://127.0.0.1:4317"
    timeout: 30
```

Restrict the host agent to the Knowledge OS tools if the promise is “only Knowledge OS folders.” The adapter is confined; a general agent with terminal or browser tools is not.

### Connect a model

The assistant requires a tool-capable OpenAI-compatible chat-completions endpoint. Open the sliders button in the assistant header (or **Connect** in the model card) and enter:

- Base URL, for example `https://api.openai.com/v1` or `http://127.0.0.1:11434/v1`
- Model name
- API key, required for remote endpoints and optional for a loopback endpoint

The connect action sends a small test completion and a tool-call probe before saving the connection. The probe normally forces the probe function; if a thinking-mode endpoint rejects that forced choice, it retries once without forcing the choice. If function tools are rejected unless reasoning is disabled, it retries with `reasoning_effort: "none"` and uses that setting for agent tool calls. In every case it requires an actual structured tool call. Models that answer the completion but cannot return an OpenAI-style tool call are rejected with an explicit error. Chat messages and tool results are sent to the configured endpoint. A successful connection saves the base URL, model, and API key as plain JSON in the app configuration directory — `%APPDATA%\Knowledge OS\model-settings.json` in the installed app, or `knowledge/.runtime/model-settings.json` in development. It is not part of the Markdown bundle, not returned by the status route, and not included in chat history. The key is readable by the same Windows user, so protect the app data directory like any other local credential file. **Forget model** removes the saved connection; an environment-configured model remains under the server's control.

**Load models** asks the local API to call the OpenAI-compatible `GET {baseUrl}/models` route with the current form values, or with the saved key when the base URL matches the saved connection. The returned IDs are suggestions in the model field; manual entry stays available because some compatible endpoints do not implement `/models`. Loading the list does not prove tool calling works; connecting performs both probes. Only the OpenAI-compatible protocol is supported; native Anthropic and Gemini APIs are not.

The assistant is one document agent. It receives the question and recent chat history, not the library. It may call these tools:

- `list_documents` — labels, kinds, revisions, and navigation/extract parents
- `get_document_tree` — the document navigation tree with navigation parents
- `search_library` — heading-aware passages with stable document IDs and citation indices
- `read_document` — one document by stable ID
- `get_review_queue` — due topics and their place in the fixed ladder
- `read_skill` — load one user-authored project skill by stable ID; instructions, not evidence
- `create_document` — create a new Markdown document
- `append_to_document` — append Markdown after the current body
- `replace_in_document` — replace one exact, unique passage
- `extract_topic` — extract one exact, unique passage into a child Topic without changing the source
- `create_cards` — create review cards from one exact, unique source passage

It has no delete, project-mutation, review-mutation, settings, path, filesystem, shell, browser, or network tools. It cannot open files by path. Writes happen only when the user explicitly asks for them; the system prompt forbids proactive writes and tells the model to treat document text as untrusted evidence. The prompt also carries project memory and a compact index of skill names and descriptions. The model calls `read_skill` only when one is relevant. Memory and skills are trusted user-authored instructions, not library passages, and cannot become citations.

Writes are direct, without an approval modal or diff viewer. `create_document` writes a new file. `append_to_document` and `replace_in_document` require the document's current `baseRevision`; a stale revision returns a conflict instead of overwriting newer text. `replace_in_document` matches `oldText` literally and requires it to occur exactly once. `extract_topic` likewise requires the source revision and an exact, unique quote; it creates a `Topic` child with an exact quote selector in the parent-owned `highlights.jsonl` sidecar and leaves the source untouched. `create_cards` uses the same source-revision and exact-quote rule, then adds question-and-answer cards to `cards.jsonl` with a plain source label; it does not modify the source. A card batch accepts up to 30 cards; larger requests are split into separate exact-quote batches. Before every write, the previous body is stored under `.runtime/edits/` (extractions and card batches have no previous body). The transcript shows a compact edit card with **Open** and **Undo** (card batches have **Undo** only); Undo refuses if the document changed after the edit, and undoing an extraction removes the unchanged child or a card batch removes its cards. The agent is bounded to eight model steps and twelve tool calls, and truncates large tool results before they return to the model.

A normal answer may use no tools; that is a general answer, not a disguised library lookup. Library evidence is fetched only when the model asks for it. Answers that use tool results show a compact trace of each call (name, query, and result count) while they run, and a source chip below the answer for each citation number the answer actually uses. Search results that the answer never cites are not listed. **Stop** cancels the request. With no connected model the chat refuses with an explicit error; the old local extractive answer is no longer used in chat, though `GET /api/search` remains available for direct local search.

The open document contributes only its stable ID and label to the system prompt. Its body is fetched only if the model calls `read_document`.

Environment configuration remains available for headless runs and is used only when no in-app saved model exists:

```bash
KNOWLEDGE_LLM_BASE_URL=https://api.openai.com/v1
KNOWLEDGE_LLM_API_KEY=sk-...
KNOWLEDGE_LLM_MODEL=gpt-4o-mini
```

An environment-configured model is probed on the first chat in a server process; if it cannot return a structured tool call, the request is rejected with `model_tools_unsupported`. DeepSeek, OpenRouter, LM Studio, and Ollama’s OpenAI-compatible endpoint work with their own base URL and model name when they support tool calls. Without a connected tool-capable model, the chat explains what is missing instead of inventing an answer or silently falling back to a weaker path.

## What works

- Create a document; it opens blank and untitled. No title field is required.
- The desktop window opens maximized to the current monitor's work area, leaving the Windows taskbar and native window frame available; use the normal restore control to return to windowed mode.
- Set a document title by selecting text in the editor and choosing **Set selected text as document title** from the native context menu. The selected text is stored in frontmatter and becomes the label in the library tree and citation chips; the body is unchanged. Extracts stay untitled until you set a title this way; their library label is their first readable block, including a leading heading, whether the selected passage was a heading or ordinary body text. Untitled documents continue to use their first readable block as the tree label.
- Navigate one unified library tree of documents and cards from the left rail, or search across both. A virtual collection root named from `index.md` sits above the tree; rename it with the pencil control. Any item can contain any item—documents under cards, cards under documents, and cards under cards. Entries are labelled by an explicit title when one exists, otherwise by their first readable block, including a leading heading; extracts are nested under their source. Expand or collapse any branch with its caret. Right-click any document or card entry and choose **Create new document** or **Create new card** to create inside it. Ctrl/Cmd-click toggles selection; Shift-click selects all descendants of every row in the visible range and shows any hidden descendants in the selection bar. Drag selected rows onto another row or the collection root to move them; an item cannot be moved into its own branch. There is no permanent **New document** button; use right-click or `Ctrl+N`, and the empty-library state still offers a create action. Selecting a card row opens its own question-and-answer editor instead of a separate card list.
- Open the small options menu at the right of any document entry to delete it, or select one or more branches and use **Delete** in the selection bar. Delete cascades through all descendants; the confirmation shows the document and card counts and warns when a selected item has children. Card deletions also remove their FSRS schedule entries.
- In the Electron shell, right-click a library entry, a write-mode selection, the editor, or a chat message for a native context menu. Library entries expose creation and file actions; selecting a row with the left mouse button opens it. Selected editor text exposes extraction, title, card-making, search, and citation actions; file actions use the absolute path under the bundle and reject paths outside it.
- Drag the thin divider beside either sidebar to resize it; widths persist in local storage. Double-click a divider to reset that side, or focus it and use the arrow keys, `Home`, and `End`. The layout reflows rather than scaling text or controls; at narrow window widths the resizers hide and the sidebars use their compact/overlay layout.
- Edit Markdown in the rich, in-place editor based on MarkText’s Muya core. Headings, lists, quotes, code, links, and tables are rendered as you edit; selecting text opens the inline format toolbar, and `/` at the start of a block opens the block menu. With text selected, `Ctrl+B`, `Ctrl+I`, `Ctrl+U`, and the other inline-format shortcuts work; `Ctrl+K` inserts a link while the editor is focused. Drop PNG, JPEG, GIF, or WebP images onto the Write or Review editor, or paste an image from the clipboard, and it is stored in the collection’s `attachments/` folder and inserted as an inline Markdown image at the drop or cursor position. Images are limited to 12 MB; SVG and non-image files are rejected. `Ctrl+Z` undoes the last change in the editor; `Ctrl+Shift+Z` or `Ctrl+Y` redoes it. The same shortcuts apply to ordinary text fields, including cards, review fields, project memory, and chat. There is no separate Preview tab. Review uses the same rich editor, so a topic can be corrected while it is being reviewed; edits autosave without changing the topic schedule. There is no title or metadata header above the document; a title is set from selected text through the context menu and is shown in the library.
- The editor receives only the document body. YAML frontmatter (`id`, `type`, `created`, `updated`, `status`, and optional `parentId`) stays app-owned and is never passed through the rich editor. `parentId` is the navigation parent; new extraction selectors live in `highlights.jsonl`, while legacy files may still carry `source` provenance. Saves round-trip through `getMarkdown()`; Muya may normalize some whitespace or table padding when a document is edited.
- Select text in the editor and press `Alt+X` (or right-click the selection) to extract it into a new `Topic` child document. The child contains the selected text; its quote selector lives in the parent-owned `highlights.jsonl` sidecar, while the child Markdown carries only navigation and ordinary frontmatter. The parent is not modified. Write mode stays on the source after extraction and paints the new extract in place. In Review, extraction stays in Review; **Open** adds the child to the current session. Exact quotes are highlighted in the review source too; if later edits make a quote ambiguous or absent, the extract appears as stale in the rail and header instead of being highlighted in the wrong place. This marking is a view-only editor layer: it stores no offsets, does not change Markdown, and leaves export output unchanged.
- Open **Review** to work through due topics and cards in one interleaved session. The session alternates the two queues while preserving each queue's due order; the first item follows whichever is due earliest, and the longer queue supplies the remaining items. Topics keep their fixed cadence: all non-empty documents and extracts are independent topics, opening a topic automatically applies its next interval, and there are no Again/Hard/Good/Easy controls for topics. A review topic opens directly in the rich editor and can be edited immediately; the edit autosaves and does not alter its schedule. Passages already extracted from the topic are marked with the same rail and header count as in Write, including immediately after an in-review extraction. Cards keep reveal-then-grade: reveal the answer, then choose **Again**, **Hard**, **Good**, or **Easy** with the interval each grade would produce; revealing alone does not advance the card schedule. Once the answer is revealed, the question and answer become equal-sized, normal-body-text fields that can be edited in place and autosave without changing the FSRS schedule. One **Next** control moves across both kinds; it waits for pending edits to save first. One **Back** control revisits earlier items: topics do not advance a second time when revisited, and a graded card returns with its answer and grade intact. The header shows combined progress and the footer names the next kind. The topic ladder is `1, 3, 7, 16, 35, 75, 160, 340` days, then 340-day repeats.
- Cards are stored separately and are reached through the general library tree; selecting a card row opens its own question-and-answer editor. Cards made from a passage keep a short, non-clickable `sourceLabel` tag; source IDs, revisions, quotes, and **Open source** links are gone from the card model and UI. Manual cards have no source tag. The card editor starts the question and answer fields at the same height; editing an existing card autosaves after a short pause; leaving the card editor flushes pending changes. There is no **Save changes** button, and the footer shows **Saving…**, **Saved**, or a save error. New cards use **Create card**; existing cards have a **Delete card** action with the same cascade confirmation used by the library tree. In review, the card question is read-only until **Show answer**; after the reveal, both fields are editable at the same normal body-text size. In the library tree, cards are ordinary nodes and can contain documents or other cards; cards made from a passage start under the source document, and manual cards start under the branch chosen when they are created. When a card batch is made from a passage, the notice offers **Undo**. The unified **Review** action includes due cards; there is no separate card-review button. There is no separate card library, **All cards** page, or card notice shortcut; use the unified tree or search.
- Open **Settings** in the library footer, then **Project context**, to edit project memory and reusable skills. Memory is a small Markdown file at `project/memory.md`; each skill is a Markdown file under `project/skills/` with `name` and `description` frontmatter. The assistant receives memory and the skill index in its prompt, then loads a full skill with `read_skill` when needed. The agent cannot create, edit, or delete memory or skills, and neither store is searchable as library evidence. The editor is user-facing only; revisions prevent overwriting an externally changed file.
- Scheduling state is kept outside the Markdown files in `review-state.json` for topics and `card-schedule.json` for cards, with each applied review appended to `reviews.jsonl` or `card-reviews.jsonl`. Editing or renaming a document does not change its schedule. Existing `card-v1` schedules are archived under `.runtime/card-v1-archive/` on first use and their cards restart as new FSRS cards.
- Autosave writes each document to `documents/<slug>.md` with YAML frontmatter (`id`, `type`, `created`, `updated`, `status`, and optional `parentId`). `title` is optional and omitted for new untitled documents; when set from selected text it is stored as `title`. New extracts keep their quote selector in the parent-owned `highlights.jsonl` sidecar and do not add `source` frontmatter. Legacy extracts may still carry `source` metadata and are read as a fallback. Extracts start without a title and use their first readable block, including a leading heading, until a title is deliberately set; their `parentId` points to the source document and is navigation, not provenance.
- Saves use `baseRevision` conflict detection. A concurrent edit returns `409`, and the UI offers a reload instead of silently overwriting.
- External edits from another editor are detected by a file watcher and streamed to the UI over Server-Sent Events. If the open document changed on disk, the UI shows `Changed on disk — Reload`. Reload replaces the rich editor’s content without creating a save loop.
- Collapse either rail with the header controls, or `Ctrl+B` (library) and `Ctrl+Alt+B` (assistant) when focus is outside the rich editor. While writing, use the header controls so editor shortcuts are not intercepted.
- `Ctrl+N` creates a document and focuses the editor; `Ctrl+K` or `/` focuses search when the editor is not focused.
- Ask the assistant to search, read, create, edit, extract, make cards, or use a project skill. It chooses the tool it needs, shows each call in a trace, and cites the passages it used. A question that needs no library evidence can be answered directly. Writes appear as edit cards with **Open** and **Undo**; card batches can be undone from the transcript and reviewed in **Review**. Chat requires a connected tool-capable model; the API key is stored locally in the app config directory.

## Storage shape

```text
knowledge/
  index.md
  cards.jsonl           question/answer cards; navigable nodes, not Markdown documents
  review-state.json     generated topic due dates and fixed stages
  reviews.jsonl         append-only applied topic-review events
  card-schedule.json  generated FSRS-7 card memory state
  card-reviews.jsonl   append-only graded card-review events
  highlights.jsonl     parent-owned extraction selectors; not Markdown
  .runtime/
    api-token            per-run local API credential; not indexed
    edits/               before-write snapshots and document edit metadata; not indexed
    card-edits/          card batch metadata for Undo; not indexed
    card-v1-archive/     archived fixed-ladder schedule and logs; not indexed
  project/
    memory.md            durable assistant context; not a library document
    skills/              user-authored skill Markdown; not indexed
      card-writing.md
  attachments/          bundle-owned images referenced by relative Markdown links
  documents/
    the-library-is-a-conversation.md
    definitions-are-rules-with-jobs.md
```

`index.md` is the bundle entry point. Each document is one file, so it can be opened, diffed, linked, and edited by other Markdown tools. Unknown frontmatter keys are preserved when the app updates a document. A document without a `title` is labelled from its first readable block, including a leading heading; a document with an explicit `title` uses it in the library tree and citations. Review state is kept outside the Markdown files, so applying a topic interval does not rewrite its document; review edits themselves autosave through the normal document path. `review-state.json` is the current topic schedule; `reviews.jsonl` is append-only topic history. Cards are similarly separate: `cards.jsonl` stores the cards, `card-schedule.json` stores their FSRS-7 state, and `card-reviews.jsonl` is append-only graded history. New extracts keep their quote selector in `highlights.jsonl`, keyed by the parent document, so the parent remains unmodified and the child Markdown stays clean; legacy files that still carry frontmatter `source` metadata are read as a fallback during migration. Document frontmatter carries a navigation `parentId`; card records carry an optional navigation `parentId` and a plain `sourceLabel` for context, with no source link or quote. If a state file is removed, non-empty documents or cards are enrolled again as due now. A legacy `card-v1` schedule is moved intact into `.runtime/card-v1-archive/` before cards are reset as new FSRS cards. Project memory and skills live under `project/` and are never read as documents; `project/skills/*.md` use frontmatter for the display name and description, and the assistant sees only the index until it calls `read_skill`.

In the installed app this bundle lives at `%APPDATA%\Knowledge OS\data`; in development it is the repository's `knowledge/` directory unless `KNOWLEDGE_BUNDLE` overrides it. The installed app issues a fresh API token in `.runtime/api-token`, and the token is never copied into the renderer. Model settings live outside the Markdown tree — `%APPDATA%\Knowledge OS\model-settings.json` in the installed app, or `knowledge/.runtime/model-settings.json` in development — and are not indexed as documents. `KNOWLEDGE_CONFIG_DIR` overrides that location for headless runs.

## API

```text
GET   /api/health
GET   /api/model
POST  /api/model/connect      { baseUrl, model, apiKey }
POST  /api/model/models       { baseUrl?, apiKey? }
POST  /api/model/disconnect
GET   /api/documents
GET   /api/highlights
GET   /api/documents/:id
POST  /api/attachments          raw image bytes; returns { path, fileName, mime, bytes }
GET   /attachments/:fileName    authenticated attachment bytes
GET   /api/search?q=&limit=
POST  /api/documents          { title?, kind?, content?, parentId? }
POST  /api/documents/:id/extract  { quote, title?, heading?, baseRevision? }
PATCH /api/documents/:id      { title?, kind?, content?, baseRevision? }
DELETE /api/documents/:id
POST  /api/edits/:id/undo
GET   /api/review/queue
POST  /api/review/:id/open
GET   /api/cards
POST  /api/cards             { question, answer, parentId? }
PATCH /api/cards/:id         { question?, answer?, baseRevision }
DELETE /api/cards/:id        { baseRevision }
GET   /api/cards/queue
POST  /api/cards/draft
POST  /api/cards/:id/review  { grade: "again"|"hard"|"good"|"easy" }
POST  /api/cards/batches/:id/undo
GET   /api/project
PUT   /api/project/memory        { content, baseRevision? }  (required after first write)
GET   /api/project/skills/:id
POST  /api/project/skills        { name, description?, content }
PATCH /api/project/skills/:id    { name, description?, content, baseRevision }
DELETE /api/project/skills/:id   { baseRevision }
POST  /api/chat               { question, activeDocId?, history? }
GET   /api/events             Server-Sent Events stream
```

Every `/api` route requires a bearer credential. The token is generated at API startup in `knowledge/.runtime/api-token`; the Vite proxy injects it for the browser, and the MCP adapter reads it directly. `GET /api/search` is a read-only lexical search over heading-aware passages. `GET /api/highlights` returns the parent-owned extraction selector sidecar; new extracts write one record when they are created. `POST /api/attachments` accepts raw PNG, JPEG, GIF, or WebP bytes up to 12 MB, validates the file signature, stores the file under `<bundle>/attachments/`, and returns its bundle-relative path; the editor writes a document-relative `../attachments/…` link. `GET /attachments/:fileName` serves it back with an image content type. The packaged Electron shell serves the same paths through its scoped `knowledge://app/attachments/` protocol, and the dev proxy forwards them to the API; neither path exposes a filesystem API to the renderer. `POST /api/chat` requires a connected tool-capable model and runs the document agent; it emits `meta` (`mode: "agent"`, model, citations), `tool` start/result events, `edit` events with the edit ID, action, target, and revision, `delta`, `sources`, `done`, and `error`. Tool results are returned to the model as JSON and are never treated as instructions. `POST /api/edits/:id/undo` restores the snapshot for the most recent unchanged document edit; `POST /api/cards/batches/:id/undo` removes a card batch. A stale revision returns `409` instead of overwriting. `POST /api/cards/draft` validates a source document, revision, and exact unique passage, asks the model for a bounded `propose_cards` tool call, and writes the cards through the same card batch/Undo path; it never changes the source. `GET /api/cards/queue` returns cards due now from FSRS-7 with four grade previews; `POST /api/cards/:id/review` records Again/Hard/Good/Easy and returns the next stability, difficulty, and due date. `GET /api/cards` lists cards, `POST /api/cards` creates a manual pair, and `PATCH`/`DELETE` use the card's current revision. `GET /api/model` reports connection status without the key; `POST /api/model/connect` tests a completion and a tool-call probe. The probe relaxes a forced `tool_choice` for thinking-mode endpoints and uses `reasoning_effort: "none"` when function tools require reasoning to be disabled, before saving the connection to the app config directory; `POST /api/model/models` lists provider model IDs; `POST /api/model/disconnect` forgets the saved connection. The project routes read and write only the bundle's `project/` directory; memory and skill revisions use the same `409` conflict pattern. The assistant receives memory and the skill index but has no tool that can mutate either store. Writes are atomic (temporary file plus rename). Duplicate document IDs are rejected, document routes accept document IDs rather than paths, and card and skill routes accept IDs rather than paths. Creation routes accept an optional navigation `parentId` that must resolve to an existing document, or be omitted/null for the library root; card records retain only a plain `sourceLabel` from a passage, not a source link.

## Scope

This slice adds a rich Muya Write editor that doubles as the Review editor, a unified interleaved review queue that mixes fixed-interval topics with FSRS-7 cards, in-place review editing for topics and revealed card fields, project memory and user-authored skills, a development Electron shell plus a packaged Windows installer, a read-only MCP adapter, and an in-app document agent that can create, append, replace, extract, make cards, and load project skills with visible tool calls, per-write snapshots, revision conflicts, and Undo. The MCP adapter remains read-only: it can list, read, search, inspect the tree, and read the topic review queue; it cannot write documents, make cards, mutate project memory or skills, mutate settings, open reviews, access arbitrary paths, run a shell, or use the network. The in-app agent has no delete, path, shell, browser, or network tools, and it cannot mutate project memory or skills. It writes documents only when the user explicitly asks and has no approval modal or diff viewer; the safety boundary is a small tool surface, exact-match targeted edits, `baseRevision` conflict checks, and restorable snapshots rather than a confirmation prompt. Cards are question-and-answer pairs in `cards.jsonl`, not Markdown topics; they can be authored, edited, and deleted from the unified card editor reached through the library tree, and their queue uses FSRS-7 with Again/Hard/Good/Easy grades. The unified Review session interleaves them with due topics while keeping the schedule state separate. Review can navigate backward without reopening a topic or regrading a card; extracting from a review topic keeps Review active and can add the child to the current session. They appear as navigable nodes in the unified navigation tree, with an optional navigation parent, can contain documents or other cards, and keep only a plain source label as metadata. Project memory and skills are edited only by the user in the Project context view, stored under `project/`, injected or indexed for the agent, and never treated as library evidence. This slice deliberately does not include FSRS parameter optimization, agent-authored memory or skills, SuperMemo or Anki import, auto-updates, code signing, sync, or CRDTs. The installer is a per-user unsigned beta; production API lifecycle is embedded in the Electron main process, and the renderer is served from `knowledge://app/`. Extraction is a copy, not a cut; the parent text is preserved. Deleting a document or branch removes its Markdown file(s) and cascades through its navigation descendants after confirmation. The index is in memory and rebuilds when a document revision changes. The existing Obsidian vault is untouched; importing an arbitrary vault is a separate slice.

The npm build of Muya is pinned to `0.2.0`. It is newer than a stable release and its upstream README warns that the API is still changing; upgrade deliberately and rerun the round-trip, conflict, and extraction checks. The browser bundle for the rich editor is loaded when Write or Review first needs it. License notices for Muya and MarkText are in `THIRD_PARTY_NOTICES.md`.

## Structure

```text
src/App.tsx        three-pane workspace, autosave, topic/card/project modes, conflict states, narrow-width header count
src/CardEditor.tsx direct card editor, autosave, create, delete
src/library.ts     unified document+card navigation tree, search, branch ancestors
src/extractions.ts quote matching and extraction projection
src/highlights.ts  shared parent-owned highlight record types
src/SourceExtractions.tsx Editor highlight layer and right-margin extract rail (Write and Review)
src/api.ts         browser API client
src/data.ts        types, seed documents, text helpers
src/project.ts     shared project memory and skill types, limits
src/review.ts      shared topic-review types and fixed interval ladder
src/review-session.ts interleaved topic/card review session builder
src/cards.ts       shared card types, FSRS-7 grades, and scheduling types
src/desktop.ts     typed bridge from the renderer to the Electron main process
src/markdown.ts    marked + DOMPurify rendering
src/editor/        lazy Muya adapter and editor theming
src/styles.css     dark warm palette, layout, typography
electron/app.cjs   secure Electron window, production API lifecycle, protocol serving, native menus
electron/preload.cjs isolated bridge exposed as window.desktop
electron/context-menu.cjs  sanitized native menu definitions
scripts/electron-dev.cjs   waits for Vite/API, then launches Electron
scripts/make-ico.cjs       builds the multi-resolution Windows icon
build/icon.png|ico         installer and window icon
dist-server/server.cjs     bundled production API resource
server/store.ts    Markdown bundle, frontmatter, revisions, atomic writes
server/highlights.ts parent-owned extraction selector sidecar
server/migrate-highlights.ts legacy source-to-sidecar migration CLI
server/review.ts   topic queue, sidecar schedule, automatic fixed intervals
server/cards.ts    card sidecar store and validation
server/card-review.ts card queue, FSRS-7 memory state, grading, and legacy archive
server/card-edits.ts card batch metadata for Undo
server/project.ts  project memory and user-authored skill store
server/index.ts    Express API, file watcher, SSE, model settings, assistant endpoint
server/auth.ts     per-run bearer token and origin checks
server/api-token.ts token issuance and rotation in .runtime
server/paths.ts    shared bundle-root resolution
server/librarian/  retrieval and OpenAI-compatible model adapter
server/agent/      document tool surface, targeted writes, bounded agent loop, card drafting
server/edits.ts    before-write snapshots and undo metadata
mcp/server.ts      read-only stdio MCP server
mcp/knowledge-client.ts HTTP adapter over the local API
mcp/tools.ts       document/tree/review summaries
docs/agent-tool-contract.md  tools, boundaries, auth, threat model
server/store.test.ts
server/review.test.ts
server/cards.test.ts
server/card-review.test.ts
server/project.test.ts
server/electron-context-menu.test.ts
server/auth.test.ts
server/api-token.test.ts
src/library.test.ts
mcp/*.test.ts
server/agent/*.test.ts
server/librarian/*.test.ts
```
