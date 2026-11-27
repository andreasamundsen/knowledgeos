import { documentLabel, type Doc } from "../../src/data";

export interface Passage {
  docId: string;
  title: string;
  fileName: string;
  heading: string;
  text: string;
  revision: string;
}

export interface SearchHit extends Passage {
  score: number;
}

const MAX_PASSAGE = 1200;
const MIN_PASSAGE = 16;

const STOP_WORDS = new Set(
  `a an and are as at be been being but by can could did do does doing for from had has have having he her here hers him his how i if in into is it its itself just me more most my no nor not now of off on once only or other our out over own same she should so some such than that the their theirs them then there these they this those through to too under until up very was we were what when where which while who whom why will with would you your yours`.split(
    " ",
  ),
);

export function chunkDocument(doc: Doc): Passage[] {
  const content = doc.content.replace(/\r\n/g, "\n");
  const lines = content.split("\n");
  const passages: Passage[] = [];
  let heading = "";
  let block: string[] = [];

  const push = (text: string): void => {
    const normalized = text.trim();
    if (normalized.length < MIN_PASSAGE) return;
    for (const piece of splitLong(normalized)) {
      passages.push({
        docId: doc.id,
        title: documentLabel(doc.content, doc.title || "Untitled note"),
        fileName: doc.fileName ?? "",
        heading,
        text: piece,
        revision: doc.revision ?? "",
      });
    }
  };

  const flush = (): void => {
    if (block.length > 0) {
      push(block.join("\n"));
      block = [];
    }
  };

  for (const line of lines) {
    const headingMatch = /^(#{1,6})\s+(.+?)\s*$/.exec(line);
    if (headingMatch) {
      flush();
      heading = headingMatch[2].trim();
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    block.push(line);
  }
  flush();

  if (passages.length === 0 && content.trim()) {
    push(content);
  }

  return passages;
}

function splitLong(text: string, max = MAX_PASSAGE): string[] {
  if (text.length <= max) return [text];
  const parts: string[] = [];
  let rest = text;

  while (rest.length > max) {
    let cut = rest.lastIndexOf("\n", max);
    if (cut < max * 0.5) cut = rest.lastIndexOf(". ", max);
    if (cut < max * 0.5) cut = rest.lastIndexOf(" ", max);
    if (cut < max * 0.5) cut = max - 1;
    const end = Math.min(cut + 1, max);
    parts.push(rest.slice(0, end).trim());
    rest = rest.slice(end).trim();
  }

  if (rest) parts.push(rest);
  return parts.filter((part) => part.length >= MIN_PASSAGE);
}

function stem(token: string): string {
  if (token.length > 4 && token.endsWith("ies")) return `${token.slice(0, -3)}y`;
  if (token.length > 4 && token.endsWith("es")) return token.slice(0, -2);
  if (token.length > 3 && token.endsWith("s") && !token.endsWith("ss")) {
    return token.slice(0, -1);
  }
  return token;
}

export function tokenize(text: string): string[] {
  const matches =
    text
      .toLowerCase()
      .normalize("NFKC")
      .match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? [];

  return matches
    .map((token) =>
      token
        .replace(/['’]s$/u, "")
        .replace(/^['’\-]+|['’\-]+$/gu, ""),
    )
    .filter((token) => token.length > 1 && !STOP_WORDS.has(token))
    .map(stem);
}

interface IndexedPassage {
  passage: Passage;
  tokens: string[];
  termFrequency: Map<string, number>;
  length: number;
}

export class LibraryIndex {
  private readonly items: IndexedPassage[];
  private readonly documentFrequency = new Map<string, number>();
  private readonly averageLength: number;

  constructor(docs: Doc[]) {
    this.items = docs
      .flatMap((doc) => chunkDocument(doc))
      .map((passage) => {
        const tokens = tokenize(`${passage.title} ${passage.title} ${passage.heading} ${passage.heading} ${passage.text}`);
        const termFrequency = new Map<string, number>();
        for (const token of tokens) {
          termFrequency.set(token, (termFrequency.get(token) ?? 0) + 1);
        }
        return {
          passage,
          tokens,
          termFrequency,
          length: tokens.length,
        };
      });

    for (const item of this.items) {
      for (const token of new Set(item.tokens)) {
        this.documentFrequency.set(token, (this.documentFrequency.get(token) ?? 0) + 1);
      }
    }

    this.averageLength =
      this.items.length === 0
        ? 1
        : this.items.reduce((sum, item) => sum + item.length, 0) / this.items.length;
  }

  search(query: string, options: { limit?: number; activeDocId?: string } = {}): SearchHit[] {
    const terms = [...new Set(tokenize(query))];
    if (terms.length === 0 || this.items.length === 0) return [];
    const limit = options.limit ?? 6;
    const phrase = query.trim().toLowerCase();
    const k1 = 1.5;
    const b = 0.75;
    const total = this.items.length;

    const scored = this.items
      .map((item) => {
        let score = 0;
        for (const term of terms) {
          const frequency = item.termFrequency.get(term) ?? 0;
          if (frequency === 0) continue;
          const df = this.documentFrequency.get(term) ?? 0;
          const idf = Math.log(1 + (total - df + 0.5) / (df + 0.5));
          const norm = 1 - b + (b * item.length) / this.averageLength;
          score += idf * ((frequency * (k1 + 1)) / (frequency + k1 * norm));
        }
        if (score > 0 && phrase.length >= 4 && item.passage.text.toLowerCase().includes(phrase)) {
          score += 2;
        }
        if (score > 0 && options.activeDocId === item.passage.docId) {
          score *= 1.08;
        }
        return { ...item.passage, score };
      })
      .filter((hit) => hit.score > 0)
      .sort((a, b) => b.score - a.score);

    const results: SearchHit[] = [];
    const perDocument = new Map<string, number>();
    for (const hit of scored) {
      const count = perDocument.get(hit.docId) ?? 0;
      if (count >= 2) continue;
      perDocument.set(hit.docId, count + 1);
      results.push(hit);
      if (results.length >= limit) break;
    }
    return results;
  }

  firstPassage(docId: string): Passage | null {
    return this.items.find((item) => item.passage.docId === docId)?.passage ?? null;
  }

  passagesFor(docId: string, limit = 2): Passage[] {
    return this.items
      .filter((item) => item.passage.docId === docId)
      .slice(0, limit)
      .map((item) => item.passage);
  }

  get size(): number {
    return this.items.length;
  }
}
