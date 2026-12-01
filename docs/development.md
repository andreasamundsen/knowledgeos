# Development and architecture

This guide covers the source checkout, the desktop shell, storage, the local API, migrations, tests, and the current limits. For the user-facing behavior, start with [Using Knowledge OS](using-knowledge-os.md).

## Requirements

- Windows for the packaged desktop installer.
- Node.js 22+ and npm for development. The server bundle targets Node 22; the project is developed on Node 26.
- A modern Chromium-based browser for the Vite development UI.

The app is local-first. It has no account system, cloud sync, telemetry, or auto-update channel.

## Run from source

```bash
npm install
npm run dev
```

Open `http://127.0.0.1:5173`. Vite proxies `/api` to the local API at `http://127.0.0.1:4317`.

Useful commands:

```bash
npm run dev:desktop    # Vite + API + Electron window
npm run dev:web        # Vite only
npm run dev:api        # local API with watch mode
npm run desktop        # Electron only, when Vite and the API are already running
npm run build:desktop  # typecheck, renderer build, and bundled production API
npm run build          # typecheck + production renderer build
npm run build:server   # bundled production API only
npm run dist           # build the NSIS installer in release/
npm run typecheck      # TypeScript, client and server
npm test               # full Vitest suite
npm run mcp            # read-only MCP server on stdio
npm run migrate:highlights -- --bundle="<path>"
```

Set `KNOWLEDGE_BUNDLE` to point the API at a different collection. `PORT` and `HOST` change the API listener; if you change the port, update the `/api` proxy target in `vite.config.ts`. `KNOWLEDGE_CONFIG_DIR` overrides the app configuration directory for headless runs.

To preserve an existing development collection when installing the packaged app, copy `knowledge/` to `%APPDATA%\Knowledge OS\data` before the first launch. The installer does not copy the repository's development collection for you.

## Install on Windows

The current Windows build is an unsigned x64 per-user installer. The latest published tester build is on [GitHub Releases](https://github.com/andreasamundsen/knowledgeos/releases). Download the installer and its `.sha256` sidecar, close any running copy, back up `%APPDATA%\Knowledge OS\data`, and run the installer. SmartScreen may warn because the publisher is unknown; choose **More info → Run anyway** only when you trust the artifact and checksum.

To build the current source as an installer:

```bash
npm run dist
```

The artifact is written to `release/Knowledge-OS-Setup-<version>.exe`. The build uses the current package version. It installs under `%LOCALAPPDATA%\Programs\knowledge-os`, creates a desktop and Start Menu entry, and leaves the library at `%APPDATA%\Knowledge OS\data`. The data directory survives an uninstall unless you delete it.

The installed Electron process starts the bundled API on a free loopback port, serves the renderer from `knowledge://app/`, and injects the API token through the Electron session request hook. The renderer does not receive the token. Dev credentials from a parent shell are stripped from the packaged API process.

The installer is not code-signed and does not include an auto-updater. Verify a downloaded installer against the sidecar from the same release.

## Storage shape

The default development collection is `knowledge/`; the installed collection is `%APPDATA%\Knowledge OS\data`.

```text
knowledge/
  index.md                   collection metadata and root name
  documents/                 one Markdown file per document
    <slug>.md
  attachments/               bundle-owned images
  cards.jsonl                question/answer cards, not Markdown documents
  review-state.json          topic due dates and fixed stages
  reviews.jsonl              append-only topic-review history
  card-schedule.json         generated FSRS-7 card state
  card-reviews.jsonl         append-only graded-card history
  highlights.jsonl           parent-owned extraction selectors; not Markdown
  project/
    memory.md                project context for the assistant
    skills/                  user-authored skill Markdown
  .runtime/
    api-token                per-run local API credential
    edits/                   before-write snapshots and edit metadata
    card-edits/              card batch metadata for Undo
    card-v1-archive/         archived legacy card schedule and logs
```

`index.md` is the collection entry point. Each document is a standalone file with YAML frontmatter (`id`, `type`, `created`, `updated`, `status`, optional `parentId`, optional `title`, and optional `processed`). Unknown frontmatter keys are preserved when the app updates a document. A document without an explicit title is labelled from its first readable block, including a leading heading.

`processed: true` is a manual, reversible dismissal from topic review. Processed documents stay in the library and remain readable, but they are skipped by review enrollment, due counts, next-due calculation, and the open-topic route. Their existing review state is preserved, so clearing the flag resumes the previous schedule. Documents are never marked processed automatically.

`parentId` is navigation, not provenance. The extraction selector lives in `highlights.jsonl`, keyed by the parent document; the child Markdown stays clean. Legacy bundles may still carry child `source` frontmatter, which is read as a fallback. The migration command can backfill the sidecar and optionally strip the legacy block.

Cards use the same navigation idea but remain a separate store. `cards.jsonl` contains the card question, answer, optional `parentId`, optional plain `sourceLabel`, creation time, and revision. `card-schedule.json` contains their FSRS-7 memory state; `card-reviews.jsonl` is append-only review history. If a schedule file is removed, non-empty cards and documents are enrolled again as due now.

Project memory and skills live under `project/` and never enter the document index, search, extraction tree, or review queue. The assistant sees memory and a skill index; it loads a full skill with `read_skill` only when relevant. The agent has no tool that mutates either store.

Model settings live outside the Markdown collection:

- `%APPDATA%\Knowledge OS\model-settings.json` in the installed app;
- `knowledge/.runtime/model-settings.json` in development;
- `KNOWLEDGE_CONFIG_DIR` can override the configuration location for headless runs.

The settings file is local plain JSON. It is not part of the Markdown bundle and is not returned by the model-status route.

## API

The local API is bearer-token protected and intended for the app, the MCP adapter, and local integrations. It is not a public server.

```text
GET   /api/health
GET   /api/model
POST  /api/model/connect       { baseUrl, model, apiKey }
POST  /api/model/models        { baseUrl?, apiKey? }
POST  /api/model/disconnect
GET   /api/documents
GET   /api/highlights
GET   /api/collection
PATCH /api/collection          { name, baseRevision }
GET   /api/documents/:id
POST  /api/attachments         raw image bytes
GET   /attachments/:fileName   authenticated attachment bytes
GET   /api/search?q=&limit=
POST  /api/documents          { title?, kind?, content?, parentId? }
POST  /api/documents/:id/extract
PATCH /api/documents/:id      { title?, kind?, content?, baseRevision? }
DELETE /api/documents/:id
POST  /api/edits/:id/undo
GET   /api/review/queue
POST  /api/review/:id/open
GET   /api/cards
POST  /api/cards              { question, answer, parentId? }
PATCH /api/cards/:id          { question?, answer?, baseRevision }
DELETE /api/cards/:id         { baseRevision }
GET   /api/cards/queue
POST  /api/cards/draft
POST  /api/cards/extract     { sourceId, baseRevision }
POST  /api/cards/:id/review   { grade: "again"|"hard"|"good"|"easy" }
POST  /api/cards/batches/:id/undo
GET   /api/project
PUT   /api/project/memory     { content, baseRevision? }
GET   /api/project/skills/:id
POST  /api/project/skills     { name, description?, content }
PATCH /api/project/skills/:id { name, description?, content, baseRevision }
DELETE /api/project/skills/:id { baseRevision }
POST  /api/chat               { question, activeDocId?, history? }
GET   /api/events             Server-Sent Events stream
```

Every `/api` route requires `Authorization: Bearer <token>`. The token is generated at API startup in `.runtime/api-token`; the Vite proxy injects it for same-origin browser requests, and MCP reads the file or `KNOWLEDGE_API_TOKEN`. The token is never sent to the renderer. Browser requests with an `Origin` header are accepted only from the local dev origins; native clients without an origin are authenticated by token.

`POST /api/attachments` accepts raw PNG, JPEG, GIF, or WebP bytes up to 12 MB, validates the file signature, stores the file under `<bundle>/attachments/`, and returns its bundle-relative path. The editor writes a document-relative `../attachments/...` link. `GET /attachments/:fileName` serves the bytes with an image content type. The packaged shell provides the same paths through `knowledge://app/attachments/`; the renderer still has no general filesystem API.

`POST /api/chat` requires a connected tool-capable model and runs the document agent. It emits `meta`, `tool` start/result events, `edit` events with the edit ID, action, target, and revision, `delta`, `sources`, `done`, and `error`. Tool results are returned as JSON and are never treated as instructions. A stale revision returns `409`.

The exact tool schemas, MCP omissions, and threat model are in [agent-tool-contract.md](agent-tool-contract.md). The assistant behavior is described in [Assistant and MCP](assistant-and-mcp.md).

## Desktop shell

`npm run dev:desktop` starts Vite, the API, and a development Electron window. `npm run desktop` launches the Electron shell against a Vite and API that are already running. In a packaged install, the Electron main process starts the bundled API and serves the production renderer from `knowledge://app/`; Vite is not required.

Native Electron context menus provide:

- document library entry actions: create a document or card, copy citation, copy the file path, reveal in File Explorer, mark as processed or unprocessed, delete;
- card library entry actions: create a document or card, delete the card;
- selected editor text actions: extract as topic, set as document title, make cards, search the library, copy a quote with citation, and edit actions.

File actions are restricted to Markdown files inside the active bundle. The renderer never receives a general filesystem API. In a plain browser dev window, these native menus are not available.

## Legacy extract migration

Older extract documents stored their selector under a child-owned `source` block. Migration copies those selectors into the parent-owned `highlights.jsonl` sidecar and can remove the old block from the Markdown.

```bash
# Inspect what would change
npm run migrate:highlights -- --bundle="C:/path/to/data"

# Backfill the sidecar while leaving legacy source blocks in place
npm run migrate:highlights -- --bundle="C:/path/to/data" --apply

# Remove legacy source blocks after the sidecar-aware client is installed
npm run migrate:highlights -- --bundle="C:/path/to/data" --apply --strip-source
```

The command is dry-run by default and creates a sibling bundle backup before an applied migration. `--no-backup` skips the backup. Stop the app or any process that has the bundle open before `--apply`; the command does not coordinate with a running API. It is idempotent, skips extracts whose source document no longer exists, preserves explicit navigation parents and manual titles, and removes legacy generated titles when `--strip-source` is used.

`--strip-source` must only be used with a client that reads `highlights.jsonl`. Backfill, install the sidecar-aware client, verify that the installed UI still highlights extracts, stop writers, strip, and relaunch. Do not strip against an older client.

## Tests and gate

Before packaging:

```bash
npm run typecheck
npm test
npm run build:desktop
```

The suite covers the store and revision behavior, extraction matching, the sidecar, migration, review scheduling and processed documents, cards and FSRS, project memory and skills, auth and origin rules, MCP, the model adapter, card context, and agent writes. The current slice has 27 test files and 193 tests.

When packaging, inspect the production ASAR and server bundle for the changed renderer and API code. Build with `publish: null`; verify no `latest.yml` or `app-update.yml` is produced. The packaged app has no auto-update path.

## Current limits

- The repository is public under the MIT License. The Windows installer remains unsigned.
- Windows x64 is the packaging target. The Vite UI can be developed elsewhere, but the desktop installer and native menus are Windows-specific.
- The build is unsigned; SmartScreen may warn. There is no code signing, auto-update, or hosted update feed.
- Muya is pinned to `0.2.0`, a version whose upstream API is still changing. Upgrade it deliberately and rerun the editor round-trip, conflict, extraction, and attachment checks.
- There is no FSRS parameter optimizer, SuperMemo/Anki import, sync, CRDT, collaboration, or mobile/companion client.
- Model settings, including the provider key, are plain local JSON. The API is a same-user local capability boundary, not a multi-user authorization system.
- `npm audit --omit=dev` reports two low and one moderate advisory in the current dependency tree; there is no high-severity advisory. Recheck this before a distribution build.
- The editor may normalize some whitespace or table padding when Muya round-trips a document. The app preserves unknown frontmatter keys, but it is not a byte-for-byte editor for arbitrary Markdown.

Third-party notices are in [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md).

## File map

```text
src/App.tsx                  workspace, autosave, modes, selection, dialogs
src/CardEditor.tsx           direct card editor
src/library.ts               unified document/card tree and search
src/extractions.ts           quote matching and extraction projection
src/highlights.ts            parent-owned highlight record types
src/SourceExtractions.tsx    editor-only highlight layer (no visible rail)
src/api.ts                   browser API client
src/data.ts                  shared types and seed content
src/project.ts               project memory/skill types and limits
src/review.ts                topic review types and fixed intervals
src/review-session.ts        interleaved topic/card session builder
src/cards.ts                 card types and FSRS-7 grade metadata
src/desktop.ts               typed Electron preload bridge
src/markdown.ts              Markdown rendering helpers
src/editor/                  lazy Muya adapter and editor styling
src/styles.css               layout, palette, typography
server/store.ts              Markdown bundle, revisions, atomic writes
server/highlights.ts         sidecar store
server/migrate-highlights.ts legacy source-to-sidecar migration
server/review.ts             topic queue and fixed schedule
server/cards.ts              card sidecar store
server/card-review.ts        FSRS-7 card state and grading
server/card-edits.ts         card batch metadata for Undo
server/project.ts            project memory and skill store
server/index.ts              Express API, watcher, SSE, model settings, chat
server/auth.ts               bearer token and origin checks
server/api-token.ts          token issuance and rotation
server/agent/                document tools, bounded loop, targeted writes
server/librarian/            retrieval and OpenAI-compatible adapter
electron/app.cjs             Electron window, API lifecycle, protocol serving
electron/preload.cjs         isolated window.desktop bridge
electron/context-menu.cjs    native menu definitions
mcp/server.ts                read-only stdio MCP server
mcp/knowledge-client.ts      HTTP client for the local API
mcp/tools.ts                 read-only document/tree/review summaries
scripts/electron-dev.cjs     dev-shell launcher
scripts/make-ico.cjs         Windows icon builder
docs/                        user and developer guides
```

## Related guides

- [Using Knowledge OS](using-knowledge-os.md)
- [Assistant and MCP](assistant-and-mcp.md)
- [Agent tool contract](agent-tool-contract.md)
- [Install](install.md)
