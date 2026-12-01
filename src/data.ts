export type DocKind = "Note" | "Proposition" | "Source" | "Guide" | "Topic";

/**
 * Reserved navigation parent meaning "direct child of the collection root".
 * Documents extracted from a source normally fall back to that source when
 * they have no explicit parent. The sentinel lets a moved extract stay at the
 * root without that legacy fallback pulling it back under its source.
 */
export const COLLECTION_ROOT_ID = "collection";

export interface DocSourceSelector {
  quote: string;
  prefix?: string;
  suffix?: string;
  heading?: string;
}

export interface DocSource {
  id: string;
  title: string;
  fileName?: string;
  revision?: string;
  selector?: DocSourceSelector;
}

export interface Doc {
  id: string;
  title: string;
  kind: DocKind;
  content: string;
  createdAt: string;
  updatedAt: string;
  revision?: string;
  status?: string;
  fileName?: string;
  /** Legacy extraction provenance; new extraction selectors live in `highlights.jsonl`. */
  source?: DocSource;
  /** True when frontmatter stores an explicit title; otherwise labels derive from content. */
  hasTitle?: boolean;
  /** App-owned navigation parent. */
  parentId?: string;
  /** Marked by the user as fully processed; excluded from review but kept in the library. */
  processed?: boolean;
}

export interface Citation {
  label: string;
  docId?: string;
  index?: number;
  heading?: string;
  quote?: string;
}

export interface ChatToolTrace {
  id: string;
  name: string;
  label: string;
  status: "running" | "done" | "error";
  summary?: string;
}

export interface ChatEdit {
  id: string;
  action: "create" | "append" | "replace" | "extract" | "cards";
  target?: "document" | "cards";
  docId: string;
  label: string;
  revision: string;
  undone?: boolean;
  undoing?: boolean;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  at: string;
  citations?: Citation[];
  mode?: "agent" | "general" | "model" | "extractive" | "error";
  toolTrace?: ChatToolTrace[];
  edits?: ChatEdit[];
  streaming?: boolean;
}

const base = Date.now();
const ago = (minutes: number) => new Date(base - minutes * 60_000).toISOString();

export const seedDocs: Doc[] = [
  {
    id: "doc_library_conversation",
    title: "The library is a conversation",
    kind: "Note",
    createdAt: ago(320),
    updatedAt: ago(8),
    content: `The library is not a pile of files. It is a conversation between what you have read, what you believe, and what you can still defend.

## The loop

1. **Capture** a source without pretending you have understood it.
2. **Extract** the propositions that matter.
3. **Test** them against other claims and against your own memory.
4. **Review** the ones that survive.

A note is a place to think. A proposition is a claim that can be wrong. A card is a question that makes you prove you still know why.

> The goal is not to remember everything. It is to keep the right things available, with their reasons attached.

## What this changes

If the unit is a proposition, the library can answer questions like “what supports this?” and “what would change my mind?” It can also show its work. That is the difference between a search engine and a thinking partner.`,
  },
  {
    id: "doc_definitions_rules",
    title: "Definitions are rules with jobs",
    kind: "Proposition",
    createdAt: ago(2400),
    updatedAt: ago(44),
    content: `A diagnostic definition is a rule with a job. Its criteria are chosen so that the rule does the job well; they are not discovered by inspecting the person being classified.

## Why it matters

This reframes definitional disagreement. Two people may agree on the facts and still disagree about what the definition is for. The argument is then about the job, not about the world.

## Evidence

> A definition is not a discovery of an essence. It is a tool whose adequacy is judged by the work it is asked to do.

- If the job is prediction, sensitivity and specificity matter.
- If the job is access to care, the cost of a false negative matters more.
- If the job is research, stability across studies matters.

## Open question

What happens when one definition is asked to do several jobs at once?`,
  },
  {
    id: "doc_librarian_refuse",
    title: "What the librarian should refuse",
    kind: "Note",
    createdAt: ago(7000),
    updatedAt: ago(300),
    content: `A knowledge system earns trust by what it will not do.

## Refusals

- It will not answer without showing where the answer came from.
- It will not turn a source into a belief without a human accepting the proposition.
- It will not rewrite the archive silently.
- It will not confuse fluency with evidence.
- It will not keep a fact after its source has been superseded.

## The test

Ask the system: **what would change your mind?** If it cannot name a document, a proposition, or a missing observation, it is performing certainty rather than producing it.

This is also the test for a card. A good card asks for a reason, not just a label.`,
  },
  {
    id: "doc_mylifebits",
    title: "MyLifeBits — capture without hoarding",
    kind: "Source",
    createdAt: ago(16000),
    updatedAt: ago(1560),
    content: `MyLifeBits is the clearest warning that capture is not the same as memory. Bell and Gemmell imagined a personal archive of everything: papers, photographs, conversations, web pages, locations. The technical lesson is that storage is cheap. The epistemic lesson is that storage is not enough.

## What to keep

- The source, not just the summary.
- The provenance of every extraction.
- The questions you asked of it.
- The decisions you made, and why.

## What to refuse

Always-on capture by default. An archive with no forgetting policy becomes a cost centre and a privacy liability.

> One of the project’s authors lost four months of captured web pages to a drive failure. Backup automation has to precede accumulation.

The useful version of the dream is smaller: a curated archive of record, with a librarian that can find any item in one or two moves.`,
  },
  {
    id: "doc_vertical_slice",
    title: "The first vertical slice",
    kind: "Guide",
    createdAt: ago(21000),
    updatedAt: ago(4320),
    content: `## Scope

A local Markdown library, a document navigator, and a chat box that can read the open document. No accounts, no sync, no graph database.

## Acceptance

- I can create a document and give it a title.
- I can move between documents without losing edits.
- My edits survive a refresh.
- I can ask a question about the open document and see which document the answer came from.

## Non-goals

- A browser engine.
- Autonomous card generation.
- Cloud sync.
- A perfect ontology.

The point of the slice is to make the loop feel real before making it complete.`,
  },
  {
    id: "doc_reading_list",
    title: "Reading list — spaced repetition",
    kind: "Note",
    createdAt: ago(30000),
    updatedAt: ago(8640),
    content: `## Core

- SuperMemo: the original incremental reading loop. The important idea is not the algorithm; it is the separation between reading, extracting, and reviewing.
- FSRS: a modern scheduler with explicit stability and difficulty. Keep review history, not just the next due date.
- Anki: proof that a plain, portable card format and a strong review UI can outlive a company.

## Questions

1. Should a card be generated from a proposition, or authored deliberately?
2. How much context should a card hide before it becomes a guessing game?
3. Can a card cite the exact passage that justifies its answer?

## Design note

A card is a promise that the answer is worth retrieving. If the answer is not worth retrieving, the card is noise.`,
  },
];

export const seedMessages: ChatMessage[] = [
  {
    id: "msg_welcome",
    role: "assistant",
    at: new Date().toISOString(),
    text: `I’m the Knowledge OS assistant. I can search and read your documents with visible tool calls, or answer a general question without touching the library.

When you ask, I can create a document, append to one, replace a passage, extract a passage into a child topic, or make review cards from a passage. Edits write immediately, use the document’s current revision, and appear in the transcript with an Undo control. Chat requires a connected tool-capable OpenAI-compatible model.`,
  },
];

const STOP_WORDS = new Set([
  "about",
  "after",
  "again",
  "against",
  "being",
  "between",
  "could",
  "every",
  "first",
  "from",
  "have",
  "into",
  "more",
  "most",
  "other",
  "should",
  "still",
  "their",
  "there",
  "these",
  "they",
  "thing",
  "this",
  "those",
  "through",
  "under",
  "what",
  "when",
  "where",
  "which",
  "while",
  "with",
  "would",
  "your",
]);

export function makeId(prefix: string): string {
  const uuid =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  return `${prefix}_${uuid}`;
}

export function wordCount(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

function cleanTextBlock(block: string): string {
  return block
    .replace(/^>\s?/gm, "")
    .replace(/[*_`>#]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function firstParagraph(text: string): string {
  const blocks = text
    .split(/\n\s*\n/)
    .map((block) => block.trim())
    .filter(Boolean);
  const body = blocks.find((block) => !block.startsWith("#")) ?? blocks[0] ?? "";
  return cleanTextBlock(body);
}

/**
 * A titleless document is labelled by its first readable block, including a
 * leading heading. This is only a navigation label; it never becomes a title
 * or changes the document.
 */
function firstLabelBlock(text: string): string {
  const block =
    text
      .split(/\n\s*\n/)
      .map((candidate) => candidate.trim())
      .find(Boolean) ?? "";
  return cleanTextBlock(block);
}

export function documentLabel(content: string, fallback = "Untitled"): string {
  const body = firstLabelBlock(content)
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "")
    .trim();
  return body ? truncate(body, 120) : fallback;
}

/**
 * The visible document label: use an explicit stored title when one exists,
 * otherwise keep the live first-text fallback for untitled documents.
 */
export function documentTitle(
  doc: Pick<Doc, "title" | "content" | "hasTitle">,
  fallback = "Untitled",
): string {
  const title = doc.title?.trim();
  if (doc.hasTitle !== false && title) return truncate(title, 120);
  return documentLabel(doc.content, fallback);
}

export interface DocTreeNode {
  doc: Doc;
  depth: number;
}

export function buildDocumentTree(docs: Doc[]): DocTreeNode[] {
  const byId = new Map(docs.map((doc) => [doc.id, doc]));
  const children = new Map<string, Doc[]>();
  const roots: Doc[] = [];

  for (const doc of docs) {
    const explicitParent = doc.parentId;
    const parentId =
      explicitParent && explicitParent !== doc.id && byId.has(explicitParent)
        ? explicitParent
        : doc.source?.id;
    if (parentId && parentId !== doc.id && byId.has(parentId)) {
      const siblings = children.get(parentId) ?? [];
      siblings.push(doc);
      children.set(parentId, siblings);
    } else {
      roots.push(doc);
    }
  }

  const result: DocTreeNode[] = [];
  const seen = new Set<string>();
  const visit = (doc: Doc, depth: number, lineage: Set<string>) => {
    if (seen.has(doc.id) || lineage.has(doc.id)) return;
    seen.add(doc.id);
    result.push({ doc, depth });
    const nextLineage = new Set(lineage).add(doc.id);
    for (const child of children.get(doc.id) ?? []) {
      visit(child, depth + 1, nextLineage);
    }
  };

  for (const root of roots) visit(root, 0, new Set());
  for (const doc of docs) visit(doc, 0, new Set());
  return result;
}

export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max).trimEnd()}…`;
}

export function markdownToPlain(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, (block) =>
      block.replace(/^```[^\n]*\n?/, "").replace(/\n?```$/, ""),
    )
    .replace(/~~~[\s\S]*?~~~/g, (block) =>
      block.replace(/^~~~[^\n]*\n?/, "").replace(/\n?~~~$/, ""),
    )
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s{0,3}>\s?/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^\s*\d+[.)]\s+/gm, "")
    .replace(/[*_~`]/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function titleFromSelection(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return "Extracted topic";
  const firstSentence = clean.match(/^.{1,90}?[.!?](?=\s|$)/)?.[0] ?? clean;
  const title = firstSentence.replace(/[.!?,;:]+$/, "").trim();
  return title.length > 72 ? `${title.slice(0, 71).trimEnd()}…` : title || "Extracted topic";
}

export function slugifyFile(title: string): string {
  const slug = title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .slice(0, 64);
  return `${slug || "untitled"}.md`;
}

export function formatRelative(iso: string): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "just now";
  const diff = Math.max(0, Date.now() - then);
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;

  if (diff < minute) return "just now";
  if (diff < hour) return `${Math.floor(diff / minute)}m ago`;
  if (diff < day) return `${Math.floor(diff / hour)}h ago`;
  if (diff < 7 * day) return `${Math.floor(diff / day)}d ago`;
  return new Intl.DateTimeFormat("en", {
    month: "short",
    day: "numeric",
  }).format(new Date(iso));
}

export function overlapScore(a: string, b: string): number {
  const terms = (text: string) =>
    new Set(
      (text.toLowerCase().match(/[a-z][a-z'-]{3,}/g) ?? []).filter(
        (word) => !STOP_WORDS.has(word),
      ),
    );
  const left = terms(a);
  const right = terms(b);
  let score = 0;
  for (const word of left) {
    if (right.has(word)) score += 1;
  }
  return score;
}
