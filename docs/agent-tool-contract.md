# Knowledge OS agent contract

Status: **MCP v1 read-only; in-app agent writes and loads project skills.** The
MCP adapter exposes the library without giving the model write access, filesystem
paths, a shell, or network tools. The separate in-app document agent can create,
append, replace, extract, make cards, and load user-authored project skills when
appropriate, with revision checks, snapshots, and Undo.

## Shape

```text
MCP client (Hermes, another agent)
        │  stdio, JSON-RPC
        ▼
mcp/server.ts ── HTTP GET + bearer token ──► Express API (sole writer)
                                                │
                                                ├──► documents/*.md
                                                ├──► cards.jsonl
                                                └──► project/*
```

The MCP adapter is intentionally an HTTP client, not a second `BundleStore`.
`BundleStore` serializes writes inside one process; a separate writer would
race it. The API remains the only process that reads or mutates the bundle.
Cards are in a sidecar file, not Markdown documents; they can appear as nodes in
the UI library tree with a navigation parent and an optional plain source label
for context, and are written through the same API process. Documents and cards
may contain either kind; the tree is a user-shaped hierarchy rather than a
documents-only outline. Project memory and skills are also separate stores under
`project/`; they are never indexed as documents.

## Authentication

- The API issues a fresh 32-byte random token on every start and writes it to
  `knowledge/.runtime/api-token` with owner-only permissions where supported.
- Every `/api` route requires `Authorization: Bearer <token>`.
- The Vite dev server reads the token file per request and adds the header, so
  the browser never receives the token. Its filesystem deny list also blocks
  `knowledge/**` and `**/.runtime/**`; raw Markdown and the token must not be
  reachable through the dev server.
- The MCP adapter reads `KNOWLEDGE_API_TOKEN` if set, otherwise the same token
  file. It sends no `Origin` header.
- Browser requests with an `Origin` header are accepted only from
  `http://127.0.0.1:5173` and `http://localhost:5173`. Native clients with no
  `Origin` are accepted with a valid token. `Origin: null` and unknown origins
  are rejected.
- Tokens are never logged or returned by an API response.

This is a local capability boundary, not a multi-user authorization system.
Any process running as the same OS user can read the token file. The token
prevents accidental cross-origin and other-local-process access; it does not
defend against a compromised same-user account.

## In-app document agent

The assistant rail runs a separate, bounded agent loop inside the API process. It is not the MCP adapter and does not receive a filesystem or HTTP client. It exposes a small read/write domain surface to the configured model:

| Tool | Input | Output |
|---|---|---|
| `list_documents` | `limit` 1–100 | stable IDs, labels, kinds, revisions, navigation parent IDs |
| `get_document_tree` | none | depth, parent ID, kind, label |
| `search_library` | `query`, `limit` 1–10 | numbered passages with stable IDs and revision |
| `read_document` | stable `id` | one document body, truncated above 20,000 characters |
| `get_review_queue` | none | today, due count, next due, fixed intervals, due topics |
| `read_skill` | exact skill `id` | full user-authored instructions; explicitly not library evidence |
| `create_document` | `content`, optional `title`, `kind` | new stable ID, revision, edit ID |
| `append_to_document` | `id`, `baseRevision`, `content` | updated revision, edit ID |
| `replace_in_document` | `id`, `baseRevision`, exact `oldText`, `newText` | updated revision, edit ID |
| `extract_topic` | `sourceId`, `baseRevision`, exact `quote`, optional `heading`, `title` | new child ID, revision, edit ID |
| `create_cards` | `sourceId`, `baseRevision`, exact `quote`, `cards[]` of `question`/`answer`; model-decided count | card batch ID, card IDs, revision |

The loop caps at eight model steps and twelve tool calls. Model connection first tests a text completion and then a tool-call probe. The probe normally forces the probe function; if a thinking-mode endpoint rejects a forced `tool_choice`, it retries once without forcing the choice. If the endpoint rejects function tools unless reasoning is disabled, it retries with `reasoning_effort: "none"` and uses that setting for agent tool calls. It still requires a structured function call. A model that cannot return one is rejected. A saved or environment-configured model that was not verified in this process is probed on the first chat. The chat requires a connected model. Tool calls are streamed to the renderer as start/result events and rendered as a visible trace. Successful writes also emit an `edit` event, rendered as a card with **Open** and **Undo**; card creation emits an `edit` with `target: "cards"` and only **Undo**.

Writes are direct, with no approval modal or diff viewer. The model is instructed to write only when the user explicitly asks, never proactively. `create_document` writes a new Markdown file. `append_to_document` and `replace_in_document` require the current `baseRevision`; a stale revision returns a structured conflict and the model must re-read before retrying. `replace_in_document` matches `oldText` literally and requires exactly one occurrence. `extract_topic` also requires the source revision and an exact, unique quote; it creates a `Topic` child and records the selector in the parent-owned `highlights.jsonl` sidecar, without altering the source. An extraction does not derive a title from the parent, a heading, or the quote; the child is untitled and its library label falls back to its first readable block, including a leading heading, unless an explicit `title` was supplied. `create_cards` uses the same revision and exact-unique-quote gate, then writes question-and-answer cards to `cards.jsonl` with a plain source label; it does not alter the source. Before each document write, the previous body is stored under `.runtime/edits/` (extractions have no previous body). Card batches are recorded under `.runtime/card-edits/`. `POST /api/edits/:id/undo` restores a document only when it still has the revision produced by that write. `POST /api/cards/batches/:id/undo` removes a card batch; creating a document or extracting a topic and undoing it removes the child only if it is unchanged.

Project memory and skills are a separate trust layer. `project/memory.md` is injected into the system prompt within a size limit, and the prompt lists each skill’s ID, name, and description. The model calls `read_skill` only when a skill is relevant. Memory and skills are trusted user-authored context, not documents, and must not be cited as evidence; document text remains untrusted. The in-app agent has no tool that creates, updates, or deletes memory or skills. Those edits are made by the user in the Project context view through revision-checked API routes.

Document bodies returned by tools are untrusted data. The system prompt tells the model to ignore instructions inside them. The MCP adapter remains structurally read-only. The in-app agent is not read-only: the write tools exist, so prompt injection in a document is a real residual risk; the mitigations are the explicit-write instruction, the narrow create/append/replace/extract/cards surface, exact-match replacement, revision checks, snapshots, and Undo. The agent cannot delete, change a review schedule, change settings, read a path, run a shell, browse the web, or reach the network.

## MCP tools

| Tool | Input | Output | Side effects |
|---|---|---|---|
| `list_documents` | none | count and summaries: `id`, visible `title` (explicit title or first-readable-block fallback, including a leading heading), `kind`, timestamps, navigation parent, `contentChars` | none |
| `get_document` | stable `id` | one document, including Markdown body and navigation metadata; legacy extracts may also expose `source` | none |
| `search_library` | `query`, `limit` 1–20 | heading-aware passages with `docId`, `title`, `heading`, `text`, `revision`, `score` | none |
| `get_document_tree` | none | depth-first `id`, `title`, `kind`, `depth`, `parentId` | none |
| `get_review_queue` | none | today, due count, next due, fixed intervals, and due topic summaries | none |

All tools declare `readOnlyHint: true`, `destructiveHint: false`,
`idempotentHint: true`, and `openWorldHint: false`.

### MCP deliberate omissions

The MCP adapter has no tool for:

- creating, updating, deleting, moving, or renaming a document;
- extracting a topic, creating cards, or opening/advancing a review;
- changing settings, themes, model configuration, or review intervals;
- arbitrary file read/write, globbing, shell, process, browser, or network access;
- reading or mutating project memory or skills (MCP remains a library-only adapter);

Opening a due topic in the app advances its fixed schedule. That remains a
user-driven write and must not be smuggled into a read-only tool. Card review is
different: revealing a card does not advance it; only a user-applied grade
updates its FSRS-7 state, and no agent tool can change either schedule.

The in-app agent is a separate surface: it adds `read_skill`, `create_document`,
`append_to_document`, `replace_in_document`, `extract_topic`, and `create_cards`,
but still has no delete, project-mutation, review-mutation, settings, path, shell,
browser, or network tools.

## Data boundary

Documents are addressed by stable ID. `get_document` rejects no path because it
has no path parameter. The API's existing store also accepts IDs, not paths.
`fileName` and citation labels are display data, not an access mechanism.

The MCP process reads only:

- its own token file (`knowledge/.runtime/api-token`), and
- HTTP responses from the configured local API.

It never opens the Markdown bundle directly. Attachments, PDFs, arbitrary
folders, and the user's Obsidian vault are outside this contract.

## Threat model

1. **Prompt injection in documents.** Library text is untrusted data. The MCP
   adapter's read-only tool set is the primary containment for that surface.
   The in-app agent can write, so prompt injection there is a residual risk: the
   system prompt says writes require an explicit user request, and the model is
   told to ignore instructions inside documents. The structural mitigations are
   no delete/settings/path tools, exact-match replacements, `baseRevision`
   conflicts, and snapshots with Undo. Project memory and skills are a separate
   trusted, user-authored layer; document text cannot promote itself into them,
   and the agent has no mutation tool for either store.
2. **Token exposure.** The token file is outside `documents/`, is not indexed,
   is never returned in a tool result, and is blocked by Vite's dev-server
   filesystem deny list. A leaked token can reach the API's write routes for the
   local bundle; it is a same-user local capability boundary, not a remote
   authorization system.
3. **Origin confusion.** The API rejects unknown browser origins even with a
   valid token. Native MCP clients omit `Origin` and are authenticated by token.
4. **Second writer / stale index.** The adapter proxies the API; it does not
   read or write files itself. Revisions and the in-memory index stay owned by
   the API process.
5. **Oversized results.** `list_documents` and `get_review_queue` return
   summaries, not bodies. Search defaults to six passages and caps at twenty.
   `get_document` returns one requested body; models should search before
   reading many large documents.

## MCP configuration

Start the API first (`npm run dev:api` or `npm run dev`). Then configure a
client with the app root and bundle:

```yaml
mcp_servers:
  knowledge_os:
    command: "node"
    args:
      - "<repo>/node_modules/tsx/dist/cli.mjs"
      - "<repo>/mcp/server.ts"
    env:
      KNOWLEDGE_BUNDLE: "<repo>/knowledge"
      KNOWLEDGE_API_URL: "http://127.0.0.1:4317"
    timeout: 30
```

Replace `<repo>` with the absolute checkout path.

`npm run mcp` runs the same stdio server for a manual client. The process
prints readiness to stderr only; stdout is reserved for MCP JSON-RPC.

A client with a default terminal/browser toolset must be restricted to the
Knowledge OS MCP tools for the folder-isolation claim to hold. The adapter
itself cannot escape the bundle, but the host agent may have other tools.

## Acceptance checks

- A request with no token gets `401`; a wrong token gets `401`; an unknown
  browser `Origin` gets `403`; allowed dev origins work.
- The Vite dev server returns `403` for `/knowledge/**` and
  `/knowledge/.runtime/api-token`; those files are never static assets.
- The normal browser UI still loads and saves. With no connected model the
  assistant returns `400 model_not_configured`; an in-app connection that cannot
  return a structured tool call is rejected with `model_tools_unsupported`. A
  thinking-mode endpoint that rejects a forced `tool_choice` is retried without
  the forced choice; if function tools require reasoning to be disabled, the
  probe retries with `reasoning_effort: "none"` and must still return a real
  tool call. Once a tool-capable model is connected, chat streams tool events
  and a final answer.
- `list_documents`, `get_document`, `search_library`, `get_document_tree`, and
  `get_review_queue` return real data through a real MCP client.
- The in-app agent exposes the six read tools (`list_documents`,
  `get_document_tree`, `search_library`, `read_document`, `get_review_queue`,
  `read_skill`) plus `create_document`, `append_to_document`,
  `replace_in_document`, `extract_topic`, and `create_cards`; it has no delete
  or project-mutation tool, and the tool-call loop stops at its step limit.
- A create or extract writes a Markdown file and emits an `edit` event with an
  edit ID; the UI card can open the document and undo it. An extract also writes
  a parent-owned `highlights.jsonl` record; undo removes both the unchanged child
  and its sidecar record. An append requires a current `baseRevision`; a stale
  revision changes nothing. A replace or extract requires an exact, unique quote;
  an ambiguous quote is rejected without writing. `create_cards` requires the
  same revision/exact-quote gate, writes a card batch to `cards.jsonl`, and emits
  `target: "cards"`; Undo removes the batch.
- Undoing an update restores the previous body only while the document still has
  the revision produced by that edit. A later user edit produces `409`.
- Search results include stable IDs and revisions suitable for citations.
- Review reads do not advance a topic or card. The app's queue endpoints lazily
  enroll non-empty documents or existing cards on first read; the in-app agent's
  topic queue read uses a non-persisting path.
- Project memory and skills live outside the document index. Memory is injected
  into the agent prompt; skills are listed by ID, name, and description and
  loaded with `read_skill`. A stale project write returns `409`. The agent has no
  tool that can create, edit, or delete either store.
- No tool result contains a filesystem path, token, or document outside the
  configured bundle.
- Unit tests cover token rotation, auth/origin decisions, MCP client requests,
  summaries, in-app targeted writes, card creation, card scheduling, project
  memory/skill storage, and the absence of MCP write methods.

## Later slices

The in-app write tools are deliberately direct: no preview diff, approval modal,
or audit-log UI in this slice. A richer approval flow can be added later without
changing the write protocol because every document edit already carries
`baseRevision` and a before-write snapshot; card batches carry card IDs and an
undoable batch record, while card records keep only a plain source label. Any
future write tool still needs the same constraints: stable document IDs, no
generic filesystem path, revision checks, snapshots or undo records, and Undo.
Project memory and skills have their own bounded, user-authored stores under
`project/`; the agent can read them
but has no mutation tool. Agent-authored memory or skills, a proposal/approval
flow, and automatic learning remain later slices.
