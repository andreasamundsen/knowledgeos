# Knowledge OS

> A place for what you read to become what you know.

Knowledge OS is a local-first environment for turning reading into durable, usable knowledge. It starts with ordinary Markdown documents, lets you pull the propositions that matter out of them, turns those propositions into questions, and brings them back through spaced review. An AI assistant can work alongside the library, but it is an assistant to the system, not a replacement for it.

[Using Knowledge OS](docs/using-knowledge-os.md) · [Assistant and MCP](docs/assistant-and-mcp.md) · [Development](docs/development.md) · [Documentation index](docs/README.md)

**Status:** early private build · Windows x64, unsigned · local-first · no cloud account · no auto-update. The long-term goal is an open-source, cross-platform system; the current repository is still a private evaluation build.

![The Knowledge OS workspace: a library tree, a highlighted source document, and the assistant](docs/screenshots/knowledge-os-workspace.jpg)

*A source document and its extracts live in the same tree. Extracted passages stay highlighted while the Markdown itself stays clean.*

## The idea

Most knowledge tools optimize one step. A read-later app is good at capture. A note app is good at storage. A flashcard app is good at review. A chat interface is good at producing an answer quickly. The hard part is the handoff between them: the distance between something you encountered and something you can explain, question, and use later.

Knowledge OS is an attempt to close that distance.

This is not a finished platform with a vision attached afterward. It is being built in small, usable slices, each one preserving the possibility of the larger system: a library that remembers where ideas came from, a review practice that respects how memory works, and an assistant that helps without taking over the thinking.

The unit is not the page, the highlight, or the chat message. It is the **knowledge proposition**: a claim small enough to state, test, and remember. Reading produces extracts. Extracts become propositions. Propositions become questions. Review changes what you can retrieve. Writing changes what the propositions mean. The library keeps the trail between all of them.

The project draws on four traditions:

- **SuperMemo-style incremental reading.** Break reading into small, reviewable pieces instead of pretending one pass is understanding.
- **Obsidian-style personal knowledge.** Keep the source of truth in plain files that outlive any one app.
- **LearnHarness-style personalized learning.** Let the system adapt the path to what the learner actually needs next.
- **A harness in the spirit of Hermes.** Give an AI real tools, visible actions, and clear boundaries instead of a chat box floating beside the work.

## The loop

1. **Capture.** Bring in something worth understanding. It stays a normal Markdown document.
2. **Extract.** Select the exact passage that carries the claim. It becomes a child topic, while the parent keeps a clean, inspectable record of what was taken.
3. **Turn it into a question.** A passage is not yet knowledge. A question makes the learner do the reconstruction.
4. **Review.** Topics keep a fixed reading cadence; cards use FSRS-7 scheduling with Again, Hard, Good, and Easy grades.
5. **Write again.** The library is not a warehouse. It is a place to revise your own thinking as the evidence changes.

## What is being built

The current slice is already useful, but it is deliberately a slice:

- A Markdown library with a unified document-and-card tree, search, drag-and-drop organization, and safe cascade deletion.
- A reading editor where exact passages become child topics and stay highlighted without putting markers in the Markdown.
- Spaced review for reading topics and questions, with FSRS-7 grading and one interleaved session.
- An AI document agent that can search, read, create, edit, extract, and make cards, with visible tool traces, citations, revision checks, and Undo.
- Project memory and reusable skills that guide the assistant without becoming library evidence.
- A read-only MCP adapter for other agents and a packaged Windows desktop shell.

The full contract is in [the agent tool contract](docs/agent-tool-contract.md).

## The long view

The goal is a system that can eventually answer questions like:

- What have I read that bears on this claim?
- Which propositions do I actually remember, and which ones only feel familiar?
- Where did this idea come from, and what changed my mind?
- What should I read or review next to make the next piece fit?
- Can an assistant help me think without quietly becoming the author of my knowledge?

That requires more than a chat model. It requires a library with provenance, a review system that respects memory, and an agent that can act on the library through a small, inspectable surface.

## Principles

**Local first.** The library is a folder. Documents, review state, attachments, and project context stay on your machine. There is no account, cloud sync, or telemetry.

**Markdown is the contract.** Documents are readable and editable with other tools. The app adds structure around them rather than hiding them inside a database.

**Propositions over pages.** The goal is not to store more text. It is to make claims explicit enough to examine, connect, and remember.

**Review is part of the work.** Spaced repetition is not a separate mode bolted on at the end; it is how reading becomes durable.

**AI with a narrow surface.** The assistant can search, read, and make targeted changes, but it has no delete, path, shell, browser, or network tools. Writes require an explicit request and can be undone.

## Start here

| Guide | What it covers |
|---|---|
| [Using Knowledge OS](docs/using-knowledge-os.md) | The library, editor, extracts, cards, review, project context, and shortcuts. |
| [Assistant and MCP](docs/assistant-and-mcp.md) | Connecting a model, the document agent, write boundaries, and the read-only MCP adapter. |
| [Install](docs/install.md) | Windows beta installation, first launch, data location, and source setup. |
| [Development and architecture](docs/development.md) | Code layout, storage, API, migrations, tests, and known limits. |
| [Documentation index](docs/README.md) | Every guide in one place. |

## Status and limits

This is an early private build, not a finished product or a public open-source release. The Windows installer is x64-only and unsigned, so SmartScreen may warn. There is no auto-update channel. The app stores model settings locally, including the provider key in plain JSON; protect the app data directory like any other credential store. When a model is connected, the content you send is handled by that provider.

No public license has been chosen yet. Third-party notices are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

For the current Windows build, see [GitHub Releases](https://github.com/andreasamundsen/knowledgeos/releases). To run from source, start with [Install](docs/install.md) or [Development](docs/development.md).
