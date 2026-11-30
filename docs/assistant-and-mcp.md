# Assistant and MCP

Knowledge OS has two agent surfaces:

- the **assistant rail** inside the app, which can read the library and make targeted, undoable edits when you explicitly ask;
- a **read-only MCP server**, which lets another agent query the library over stdio without write access.

Both surfaces use the same local API process as their only data owner. Neither one opens the Markdown folder directly.

## Connect a model

The assistant needs a tool-capable, OpenAI-compatible chat-completions endpoint. Open the sliders button in the assistant header, or **Connect** in the model card, and enter:

- a base URL, such as `https://api.openai.com/v1` or `http://127.0.0.1:11434/v1`;
- a model name;
- an API key. Remote endpoints require one; a loopback endpoint may not.

Connecting sends a small test completion and a tool-call probe. The probe normally forces a tool call. If a thinking-mode endpoint rejects a forced `tool_choice`, it retries once without forcing the choice. If function tools require reasoning to be disabled, it retries with `reasoning_effort: "none"` and uses that setting for agent calls. In every case the response must contain a real structured tool call; a model that can answer text but cannot call tools is rejected.

**Load models** calls the endpoint's OpenAI-compatible `/models` route with the current form values, or with the saved key when the base URL matches. These IDs are suggestions, not a capability guarantee. Manual model entry remains available because some compatible servers do not implement `/models`.

Only the OpenAI-compatible protocol is supported. Native Anthropic and Gemini APIs are not.

### Where settings live

A successful connection stores the base URL, model, and provider key as plain JSON in the app configuration directory:

- installed app: `%APPDATA%\Knowledge OS\model-settings.json`;
- development: `knowledge/.runtime/model-settings.json`.

The settings file is outside the Markdown bundle, is not returned by the model-status route, and is not included in chat history. It is readable by the same operating-system user. Treat the app-data directory as a credential store.

**Forget model** removes the saved connection. Environment-configured models remain under the server's control.

For headless runs, these variables are used only when no in-app connection exists:

```bash
KNOWLEDGE_LLM_BASE_URL=https://api.openai.com/v1
KNOWLEDGE_LLM_API_KEY=...
KNOWLEDGE_LLM_MODEL=...
```

An environment model is probed on the first chat in a server process. Without a connected tool-capable model, the chat explains what is missing rather than inventing an answer or falling back to a local extractive chat mode.

## The in-app document agent

The assistant receives your question and recent chat history, not the whole library. It can choose from a bounded tool surface:

| Read tools | Purpose |
|---|---|
| `list_documents` | Labels, kinds, revisions, and navigation/extract parents |
| `get_document_tree` | The document navigation tree with navigation parents |
| `search_library` | Heading-aware passages with stable document IDs and citation indices |
| `read_document` | One document by stable ID |
| `get_review_queue` | Due topics and their place in the fixed ladder |
| `read_skill` | Load one user-authored project skill; instructions, not library evidence |

| Write tools | Purpose |
|---|---|
| `create_document` | Create a new Markdown document |
| `append_to_document` | Append Markdown after the current body |
| `replace_in_document` | Replace one exact, unique passage |
| `extract_topic` | Extract one exact, unique passage into a child Topic |
| `create_cards` | Create review cards from one exact, unique source passage; the model decides how many |

The agent has no delete, project-mutation, review-mutation, settings, path, filesystem, shell, browser, or network tools. It cannot open a file by path or reach outside the configured bundle.

### Writes and limits

Writes are direct: there is no approval modal or diff viewer. The system prompt tells the model to write only when you explicitly ask, and document text is treated as untrusted evidence rather than instructions.

- `append_to_document` and `replace_in_document` require the document's current `baseRevision`. A stale revision returns a conflict instead of overwriting newer text.
- `replace_in_document` matches `oldText` literally and requires exactly one occurrence.
- `extract_topic` requires the source revision and an exact, unique quote. It creates an untitled Topic child and writes its selector to the parent-owned `highlights.jsonl` sidecar; the source is unchanged.
- `create_cards` uses the same revision and exact-quote gate. It writes question-and-answer cards to `cards.jsonl` with a plain source label. It does not modify the source. There is no fixed card-count cap; the material and the passage you choose determine how many cards are proposed.
- Before every document write, the previous body is stored under `.runtime/edits/`. Extractions and card batches have no previous body.
- The transcript shows a compact edit card with **Open** and **Undo**. Card batches have **Undo** only. Undo refuses if the document changed after the edit. Undoing an extraction removes the unchanged child; undoing a card batch removes its cards.
- The agent is bounded to eight model steps and twelve tool calls, and truncates large tool results before returning them.

A normal answer may use no tools. That is a general answer, not a disguised library lookup. Library evidence is fetched only when the model asks for it. Answers that use tool results show each call in a trace and source chips for citations the answer actually uses. **Stop** cancels an in-flight request. The open document contributes its ID, label, and navigation parent ID to the system prompt; its body is read only if the model calls `read_document`. When the open item is an extract, the assistant is told to read its parent before making context-dependent claims or cards.

## Read-only MCP

The MCP adapter is an HTTP client for the local API, not a second writer. It exposes:

- `list_documents`
- `get_document`
- `search_library`
- `get_document_tree`
- `get_review_queue`

All MCP tools are read-only. The adapter has no create/update/delete tool, no raw file or path tool, no shell, and no network beyond the local API. Opening a due topic in the app advances its schedule; MCP cannot trigger that write.

Start the API first, then run:

```bash
npm run mcp
```

A generic Hermes MCP configuration, with `<repo>` replaced by the checkout path:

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

Restricting the host agent to the Knowledge OS tools is what makes the folder-isolation claim true. A general agent with terminal or browser tools is not confined by this adapter.

The full tool schemas, authentication rules, and threat model are in the [agent tool contract](agent-tool-contract.md).

## Security boundary in brief

- Every `/api` route requires a per-run bearer token. The dev proxy injects it; the renderer never receives it.
- Browser origins are restricted to the local dev origins. Unknown origins are rejected even with a valid token.
- The MCP adapter reads the token file or `KNOWLEDGE_API_TOKEN` and talks only to the local API.
- The renderer receives no general filesystem API. File actions in the Electron shell are restricted to Markdown files inside the active bundle.
- Document text is untrusted. The in-app agent can write, so prompt injection remains a residual risk. The mitigations are explicit-write instructions, a small tool surface, exact-match replacement, revision checks, before-write snapshots, and Undo.

This is a same-user local capability boundary, not a multi-user authorization system.
