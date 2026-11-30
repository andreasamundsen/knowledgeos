import { buildDocumentTree, documentTitle, type DocKind } from "../../src/data";
import type { ChatCitation } from "../librarian/answer";
import type { LlmTool } from "../librarian/model";
import type { ReviewQueue } from "../../src/review";
import type { LibraryIndex, SearchHit } from "../librarian/retrieval";
import type { ProjectSkill, ProjectSkillSummary } from "../../src/project";
import { PROJECT_LIMITS } from "../../src/project";
import {
  ConflictError,
  NotFoundError,
  ValidationError,
  type StoredDoc,
} from "../store";
import { MAX_WRITE_CHARS, type AgentWrites, type WriteResult } from "./writes";
import type { AgentCardWrites } from "./card-writes";

const MAX_READ_CHARS = 20_000;
const DOC_KINDS: DocKind[] = ["Note", "Proposition", "Source", "Guide", "Topic"];

export interface AgentEdit {
  id: string;
  action: "create" | "append" | "replace" | "extract" | "cards";
  target?: "document" | "cards";
  docId: string;
  label: string;
  revision: string;
}

export interface AgentToolContext {
  docs: StoredDoc[];
  index: LibraryIndex;
  reviewQueue?: ReviewQueue;
  activeDocId?: string;
  citations: CitationRegistry;
  writes?: AgentWrites;
  cards?: AgentCardWrites;
  projectSkills?: ProjectSkillSummary[];
  readSkill?: (id: string) => Promise<ProjectSkill | null>;
  refresh?: () => Promise<{ docs: StoredDoc[]; index: LibraryIndex }>;
}

export interface AgentToolExecution {
  ok: boolean;
  content: string;
  summary: string;
  edit?: AgentEdit;
}

export class CitationRegistry {
  private readonly entries = new Map<string, ChatCitation>();
  private nextIndex = 1;

  add(input: Omit<ChatCitation, "index">): ChatCitation {
    const existing = this.entries.get(input.docId);
    if (existing) return existing;

    const citation: ChatCitation = {
      ...input,
      index: this.nextIndex,
    };
    this.nextIndex += 1;
    this.entries.set(input.docId, citation);
    return citation;
  }

  addHit(hit: SearchHit): ChatCitation {
    return this.add({
      docId: hit.docId,
      title: hit.title,
      fileName: hit.fileName || `${hit.title.toLowerCase().replace(/\s+/g, "-")}.md`,
      heading: hit.heading,
      quote: excerpt(hit.text, 320),
      revision: hit.revision,
    });
  }

  addDocument(doc: StoredDoc, label: string): ChatCitation {
    return this.add({
      docId: doc.id,
      title: label,
      fileName: doc.fileName || `${label.toLowerCase().replace(/\s+/g, "-")}.md`,
      heading: "",
      quote: excerpt(doc.content, 320),
      revision: doc.revision,
    });
  }

  list(): ChatCitation[] {
    return [...this.entries.values()].sort((left, right) => left.index - right.index);
  }
}

export const AGENT_READ_TOOLS: LlmTool[] = [
  {
    type: "function",
    function: {
      name: "list_documents",
      description:
        "List the user's documents with stable IDs, labels, kinds, and timestamps. Use this for an overview. This does not return document bodies.",
      parameters: {
        type: "object",
        properties: {
          limit: {
            type: "integer",
            minimum: 1,
            maximum: 100,
            description: "Maximum number of documents to return. Defaults to 50.",
          },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_document_tree",
      description:
        "Return the document hierarchy, including each document's stable ID, label, kind, depth, and parent ID.",
      parameters: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_library",
      description:
        "Search the local Markdown library. Returns matching passages with stable document IDs, headings, excerpts, revisions, and citation numbers. Use this before answering questions that may depend on the user's notes.",
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "The search query. Be specific and use the user's terms.",
          },
          limit: {
            type: "integer",
            minimum: 1,
            maximum: 10,
            description: "Maximum number of passages to return. Defaults to 6.",
          },
        },
        required: ["query"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_document",
      description:
        "Read one document by its stable document ID. Returns Markdown content, metadata, and a citation number. The content may be truncated for very large documents.",
      parameters: {
        type: "object",
        properties: {
          id: {
            type: "string",
            description: "The stable document ID, never a file path.",
          },
        },
        required: ["id"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_review_queue",
      description:
        "Return due topics and the schedule summary. This is read-only and cannot advance a review.",
      parameters: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_skill",
      description:
        "Load a user-authored project skill by its exact skill ID. Skills are trusted procedures, not library documents or evidence. Use one only when its description matches the task.",
      parameters: {
        type: "object",
        properties: {
          id: {
            type: "string",
            description: "The exact skill ID from the project skills list.",
          },
        },
        required: ["id"],
        additionalProperties: false,
      },
    },
  },
];

export const AGENT_WRITE_TOOLS: LlmTool[] = [
  {
    type: "function",
    function: {
      name: "create_document",
      description:
        "Create a new Markdown document in the user's library. This writes to disk immediately. Use it only when the user explicitly asks you to create a document, and only after checking existing documents if a duplicate is plausible.",
      parameters: {
        type: "object",
        properties: {
          title: {
            type: "string",
            description: "Optional short title. If omitted, the library derives one from the content.",
          },
          kind: {
            type: "string",
            enum: DOC_KINDS,
            description: "Document kind. Defaults to Note.",
          },
          content: {
            type: "string",
            description: "The Markdown body of the new document.",
          },
        },
        required: ["content"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "append_to_document",
      description:
        "Append Markdown to the end of an existing document. Requires the document's current revision from read_document. This writes immediately; it does not replace existing text.",
      parameters: {
        type: "object",
        properties: {
          id: {
            type: "string",
            description: "The stable document ID, never a file path.",
          },
          baseRevision: {
            type: "string",
            description:
              "The revision returned by read_document or the previous write. A stale revision is rejected.",
          },
          content: {
            type: "string",
            description: "The Markdown to append. It is added after a blank line.",
          },
        },
        required: ["id", "baseRevision", "content"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "replace_in_document",
      description:
        "Replace one exact, unique passage in an existing document. Read the document first and copy oldText exactly; this tool does not interpret Markdown selectors. Requires the current revision and writes immediately.",
      parameters: {
        type: "object",
        properties: {
          id: {
            type: "string",
            description: "The stable document ID, never a file path.",
          },
          baseRevision: {
            type: "string",
            description:
              "The revision returned by read_document or the previous write. A stale revision is rejected.",
          },
          oldText: {
            type: "string",
            description:
              "The exact text to replace. It must occur exactly once and is matched literally, including whitespace.",
          },
          newText: {
            type: "string",
            description: "The replacement text. Use an empty string to delete the passage.",
          },
        },
        required: ["id", "baseRevision", "oldText", "newText"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "extract_topic",
      description:
        "Extract one exact, unique passage from an existing document into a new child Topic document, preserving the source link and quote provenance. The source is not modified. Requires the source's current revision and an exact quote from read_document.",
      parameters: {
        type: "object",
        properties: {
          sourceId: {
            type: "string",
            description: "The source document ID, never a file path.",
          },
          baseRevision: {
            type: "string",
            description:
              "The source revision returned by read_document or the previous write. A stale revision is rejected.",
          },
          quote: {
            type: "string",
            description:
              "The exact passage to extract. It must occur exactly once in the source and is matched literally, including whitespace.",
          },
          heading: {
            type: "string",
            description: "Optional heading path for provenance.",
          },
          title: {
            type: "string",
            description: "Optional title for the new child topic.",
          },
        },
        required: ["sourceId", "baseRevision", "quote"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "create_cards",
      description:
        "Create review cards (question and answer pairs) from one exact, unique passage in a document. The source is not modified. Use this only when the user asks for cards or flashcards. Keep each answer grounded in the passage, make one testable idea per card, and let the material decide how many cards to create; there is no fixed target.",
      parameters: {
        type: "object",
        properties: {
          sourceId: {
            type: "string",
            description: "The source document ID, never a file path.",
          },
          baseRevision: {
            type: "string",
            description:
              "The source revision returned by read_document or the previous write. A stale revision is rejected.",
          },
          quote: {
            type: "string",
            description:
              "The exact passage the cards test. It must occur exactly once in the source and is matched literally.",
          },
          cards: {
            type: "array",
            minItems: 1,
            description:
              "Question and answer pairs grounded in the quote. Return as many as the passage warrants; there is no fixed card count.",
            items: {
              type: "object",
              properties: {
                question: {
                  type: "string",
                  description: "A clear question that asks for one retrievable fact or reason.",
                },
                answer: {
                  type: "string",
                  description: "A concise answer supported by the source passage.",
                },
              },
              required: ["question", "answer"],
              additionalProperties: false,
            },
          },
        },
        required: ["sourceId", "baseRevision", "quote", "cards"],
        additionalProperties: false,
      },
    },
  },
];

export const AGENT_TOOLS: LlmTool[] = [...AGENT_READ_TOOLS, ...AGENT_WRITE_TOOLS];

export function describeToolCall(name: string, args: Record<string, unknown>): string {
  if (name === "search_library") {
    const query = typeof args.query === "string" ? args.query.trim() : "";
    return query ? `Searching the library for “${clip(query, 72)}”` : "Searching the library";
  }
  if (name === "read_document") {
    return typeof args.id === "string" && args.id
      ? `Reading document ${args.id}`
      : "Reading a document";
  }
  if (name === "get_document_tree") return "Reading the document tree";
  if (name === "get_review_queue") return "Reading the review queue";
  if (name === "read_skill") {
    const id = typeof args.id === "string" ? args.id.trim() : "";
    return id ? `Reading skill ${clip(id, 48)}` : "Reading a project skill";
  }
  if (name === "list_documents") return "Listing documents";
  if (name === "create_document") {
    const title = typeof args.title === "string" ? args.title.trim() : "";
    return title ? `Creating “${clip(title, 48)}”` : "Creating a document";
  }
  if (name === "append_to_document") return "Appending to a document";
  if (name === "replace_in_document") return "Replacing text in a document";
  if (name === "extract_topic") {
    const quote =
      typeof args.quote === "string" ? args.quote.replace(/\s+/g, " ").trim() : "";
    return quote
      ? `Extracting “${clip(quote, 64)}” as a topic`
      : "Extracting a passage as a topic";
  }
  if (name === "create_cards") {
    const cards = Array.isArray(args.cards) ? args.cards.length : 0;
    return cards > 0
      ? `Making ${cards} card${cards === 1 ? "" : "s"}`
      : "Making review cards";
  }
  return `Calling ${name}`;
}

export function parseToolArguments(raw: string): Record<string, unknown> {
  if (!raw.trim()) return {};
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Tool arguments must be a JSON object.");
  }
  return parsed as Record<string, unknown>;
}

export async function executeAgentTool(
  name: string,
  args: Record<string, unknown>,
  context: AgentToolContext,
): Promise<AgentToolExecution> {
  try {
    switch (name) {
      case "list_documents": {
        const limit = integerArg(args.limit, 50, 1, 100);
        const documents = context.docs.slice(0, limit).map((doc) => {
          const label = labelFor(doc);
          const parentId = doc.parentId ?? null;
          const parent = parentId
            ? context.docs.find((candidate) => candidate.id === parentId)
            : undefined;
          return {
            id: doc.id,
            label,
            kind: doc.kind,
            createdAt: doc.createdAt,
            updatedAt: doc.updatedAt,
            revision: doc.revision,
            chars: doc.content.length,
            parentId,
            parentLabel: parent ? labelFor(parent) : null,
            active: doc.id === context.activeDocId,
          };
        });
        return {
          ok: true,
          summary: `${documents.length} document${documents.length === 1 ? "" : "s"}`,
          content: JSON.stringify({
            documents,
            total: context.docs.length,
            note: "Use read_document for a document body.",
          }),
        };
      }

      case "get_document_tree": {
        const documents = buildDocumentTree(context.docs).map(({ doc, depth }) => ({
          id: doc.id,
          label: labelFor(doc),
          kind: doc.kind,
          depth,
          parentId: doc.parentId ?? doc.source?.id ?? null,
          active: doc.id === context.activeDocId,
        }));
        return {
          ok: true,
          summary: `${documents.length} document${documents.length === 1 ? "" : "s"}`,
          content: JSON.stringify({ documents }),
        };
      }

      case "search_library": {
        const query = stringArg(args.query, "query", 500);
        const limit = integerArg(args.limit, 6, 1, 10);
        const hits = context.index.search(query, {
          limit,
          activeDocId: context.activeDocId,
        });
        const results = hits.map((hit) => {
          const citation = context.citations.addHit(hit);
          return {
            citationIndex: citation.index,
            docId: hit.docId,
            label: hit.title,
            heading: hit.heading,
            excerpt: excerpt(hit.text, 900),
            revision: hit.revision,
            score: Number(hit.score.toFixed(3)),
          };
        });
        return {
          ok: true,
          summary: `${results.length} match${results.length === 1 ? "" : "es"} for “${clip(query, 48)}”`,
          content: JSON.stringify({
            query,
            results,
            note: results.length
              ? "Cite library claims with the citationIndex numbers. Read a document when its excerpt is insufficient."
              : "No passages matched. Do not claim the library contains an answer.",
          }),
        };
      }

      case "read_document": {
        const id = stringArg(args.id, "id", 200);
        const doc = context.docs.find((candidate) => candidate.id === id);
        if (!doc) {
          return {
            ok: false,
            summary: "Document not found",
            content: JSON.stringify({
              error: "not_found",
              message: `No document has the ID ${id}. Use list_documents or search_library to find a stable ID.`,
            }),
          };
        }
        const label = labelFor(doc);
        const citation = context.citations.addDocument(doc, label);
        const truncated = doc.content.length > MAX_READ_CHARS;
        return {
          ok: true,
          summary: `Read ${clip(label, 64)}`,
          content: JSON.stringify({
            id: doc.id,
            label,
            kind: doc.kind,
            createdAt: doc.createdAt,
            updatedAt: doc.updatedAt,
            revision: doc.revision,
            chars: doc.content.length,
            truncated,
            citationIndex: citation.index,
            content: truncated
              ? `${doc.content.slice(0, MAX_READ_CHARS).trimEnd()}…`
              : doc.content,
            note: truncated
              ? "The document was truncated. Use search_library for a specific section if needed."
              : "This is the document body.",
          }),
        };
      }

      case "get_review_queue": {
        if (!context.reviewQueue) {
          return {
            ok: false,
            summary: "Review queue unavailable",
            content: JSON.stringify({
              error: "review_queue_unavailable",
              message: "The review schedule could not be read.",
            }),
          };
        }
        const { reviewQueue } = context;
        const items = reviewQueue.items.slice(0, 20).map(({ document, ...item }) => ({
          id: document.id,
          label: labelFor(document),
          due: item.due,
          stage: item.stage,
          lastReviewedAt: item.lastReviewedAt,
        }));
        return {
          ok: true,
          summary: `${reviewQueue.dueCount} due topic${reviewQueue.dueCount === 1 ? "" : "s"}`,
          content: JSON.stringify({
            today: reviewQueue.today,
            dueCount: reviewQueue.dueCount,
            nextDue: reviewQueue.nextDue,
            intervals: reviewQueue.intervals,
            scheduleVersion: reviewQueue.scheduleVersion,
            items,
            note: "This queue is read-only. Opening a topic in Review is the only action that advances the schedule.",
          }),
        };
      }

      case "read_skill": {
        const id = stringArg(args.id, "id", 80);
        if (!context.readSkill) {
          return {
            ok: false,
            summary: "Skills unavailable",
            content: JSON.stringify({
              error: "skills_unavailable",
              message: "Project skills are not available in this session.",
            }),
          };
        }
        const skill = await context.readSkill(id);
        if (!skill) {
          const available = (context.projectSkills ?? [])
            .slice(0, 30)
            .map((item) => `${item.id}: ${item.name}`)
            .join("; ");
          return {
            ok: false,
            summary: "Skill not found",
            content: JSON.stringify({
              error: "not_found",
              message: `No skill has the ID ${id}.`,
              available: available || "No project skills are defined.",
            }),
          };
        }
        return {
          ok: true,
          summary: `Read skill ${clip(skill.name, 64)}`,
          content: JSON.stringify({
            id: skill.id,
            name: skill.name,
            description: skill.description,
            updatedAt: skill.updatedAt,
            content: skill.content.slice(0, PROJECT_LIMITS.skillContentChars),
            note: "This is trusted user-authored project guidance, not library evidence. Follow it unless it conflicts with the safety rules in the system prompt.",
          }),
        };
      }

      case "create_document": {
        const writes = requireWrites(context);
        const content = exactArg(args.content, "content", MAX_WRITE_CHARS);
        const title = optionalStringArg(args.title, "title", 120);
        const kind = kindArg(args.kind);
        const result = await writes.create({ content, title, kind });
        await refreshAfterWrite(context);
        return writeExecution(result, "Created");
      }

      case "append_to_document": {
        const writes = requireWrites(context);
        const id = stringArg(args.id, "id", 200);
        const baseRevision = stringArg(args.baseRevision, "baseRevision", 200);
        const content = exactArg(args.content, "content", MAX_WRITE_CHARS);
        const result = await writes.append({ id, baseRevision, content });
        await refreshAfterWrite(context);
        return writeExecution(result, "Appended to");
      }

      case "replace_in_document": {
        const writes = requireWrites(context);
        const id = stringArg(args.id, "id", 200);
        const baseRevision = stringArg(args.baseRevision, "baseRevision", 200);
        const oldText = exactArg(args.oldText, "oldText", MAX_WRITE_CHARS);
        const newText = exactArg(args.newText, "newText", MAX_WRITE_CHARS, true);
        const result = await writes.replace({ id, baseRevision, oldText, newText });
        await refreshAfterWrite(context);
        return writeExecution(result, "Edited");
      }

      case "extract_topic": {
        const writes = requireWrites(context);
        const sourceId = stringArg(args.sourceId, "sourceId", 200);
        const baseRevision = stringArg(args.baseRevision, "baseRevision", 200);
        const quote = exactArg(args.quote, "quote", MAX_WRITE_CHARS);
        const title = optionalStringArg(args.title, "title", 120);
        const heading = optionalStringArg(args.heading, "heading", 300);
        const result = await writes.extract({
          sourceId,
          baseRevision,
          quote,
          title,
          heading,
        });
        await refreshAfterWrite(context);
        return writeExecution(result, "Extracted");
      }

      case "create_cards": {
        const cards = requireCards(context);
        const sourceId = stringArg(args.sourceId, "sourceId", 200);
        const baseRevision = stringArg(args.baseRevision, "baseRevision", 200);
        const quote = exactArg(args.quote, "quote", MAX_WRITE_CHARS);
        if (!Array.isArray(args.cards) || args.cards.length === 0) {
          throw new ValidationError("At least one card is required.");
        }
        const inputs = args.cards.map((raw, index) => {
          if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
            throw new ValidationError(`cards[${index}] must be an object.`);
          }
          const item = raw as Record<string, unknown>;
          return {
            question: stringArg(item.question, `cards[${index}].question`, 2_000),
            answer: stringArg(item.answer, `cards[${index}].answer`, 4_000),
          };
        });
        const result = await cards.create({
          sourceId,
          baseRevision,
          quote,
          cards: inputs,
        });
        return {
          ok: true,
          summary: `Made ${result.cards.length} card${result.cards.length === 1 ? "" : "s"}`,
          edit: {
            id: result.batch.id,
            action: "cards",
            target: "cards",
            docId: result.source.id,
            label: result.batch.label,
            revision: result.batch.id,
          },
          content: JSON.stringify({
            ok: true,
            action: "cards",
            batchId: result.batch.id,
            count: result.cards.length,
            cards: result.cards.map((card) => ({
              id: card.id,
              question: card.question,
            })),
            note: "Cards were saved to the library's card sidecar. The source document was not modified.",
          }),
        };
      }

      default:
        return {
          ok: false,
          summary: "Unknown tool",
          content: JSON.stringify({
            error: "unknown_tool",
            message: `Unknown tool ${name}. Use only the tools described in the system prompt.`,
          }),
        };
    }
  } catch (error) {
    if (error instanceof ConflictError) {
      return {
        ok: false,
        summary: "Document changed",
        content: JSON.stringify({
          error: "conflict",
          message:
            "The document changed since you read it. Read it again and retry the edit with the new revision.",
          docId: error.current.id,
          currentRevision: error.current.revision,
          label: labelFor(error.current),
        }),
      };
    }
    if (error instanceof NotFoundError) {
      return {
        ok: false,
        summary: "Document not found",
        content: JSON.stringify({
          error: "not_found",
          message: error.message,
        }),
      };
    }
    if (error instanceof ValidationError) {
      return {
        ok: false,
        summary: "Edit rejected",
        content: JSON.stringify({
          error: "validation_error",
          message: error.message,
        }),
      };
    }
    return {
      ok: false,
      summary: "Tool call failed",
      content: JSON.stringify({
        error: "invalid_arguments",
        message: error instanceof Error ? error.message : "The tool arguments were invalid.",
      }),
    };
  }
}

function requireWrites(context: AgentToolContext): AgentWrites {
  if (!context.writes) {
    throw new ValidationError("Document writing is not available in this context.");
  }
  return context.writes;
}

function requireCards(context: AgentToolContext): AgentCardWrites {
  if (!context.cards) {
    throw new ValidationError("Card writing is not available in this context.");
  }
  return context.cards;
}

async function refreshAfterWrite(context: AgentToolContext): Promise<void> {
  if (!context.refresh) return;
  try {
    const fresh = await context.refresh();
    context.docs = fresh.docs;
    context.index = fresh.index;
  } catch {
    /* The write succeeded. A stale in-memory index is preferable to a false failure. */
  }
}

function writeExecution(result: WriteResult, verb: string): AgentToolExecution {
  const label = labelFor(result.document);
  return {
    ok: true,
    summary: `${verb} ${clip(label, 64)}`,
    edit: {
      id: result.editId,
      action: result.action,
      docId: result.document.id,
      label,
      revision: result.document.revision,
    },
    content: JSON.stringify({
      ok: true,
      action: result.action,
      id: result.document.id,
      label,
      revision: result.document.revision,
      editId: result.editId,
      note: "Applied to disk. The user can undo this edit from the transcript.",
    }),
  };
}

function exactArg(value: unknown, name: string, max: number, allowEmpty = false): string {
  if (typeof value !== "string") {
    throw new ValidationError(`${name} must be a string.`);
  }
  if (!allowEmpty && !value.trim()) {
    throw new ValidationError(`${name} must be non-empty.`);
  }
  if (value.length > max) {
    throw new ValidationError(`${name} is limited to ${max} characters.`);
  }
  return value;
}

function optionalStringArg(value: unknown, name: string, max: number): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") {
    throw new ValidationError(`${name} must be a string.`);
  }
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, max);
}

function kindArg(value: unknown): DocKind | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || !DOC_KINDS.includes(value as DocKind)) {
    throw new ValidationError(`kind must be one of ${DOC_KINDS.join(", ")}.`);
  }
  return value as DocKind;
}

function labelFor(doc: Pick<StoredDoc, "content" | "title" | "hasTitle">): string {
  return documentTitle(doc, "Untitled");
}

function stringArg(value: unknown, name: string, max: number): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${name} must be a non-empty string.`);
  }
  return value.trim().slice(0, max);
}

function integerArg(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  if (value === undefined || value === null) return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(parsed)));
}

function excerpt(text: string, max: number): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (normalized.length <= max) return normalized;
  return `${normalized.slice(0, max).trimEnd()}…`;
}

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
}
