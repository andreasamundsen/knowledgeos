import crypto from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import {
  CARD_BATCH_LIMIT,
  CARD_LIMITS,
  type Card,
  type CardInput,
  type CardSource,
} from "../src/cards";
import { NotFoundError, ValidationError } from "./store";

const MAX_QUESTION = CARD_LIMITS.question;
const MAX_ANSWER = CARD_LIMITS.answer;
const MAX_CARDS = CARD_BATCH_LIMIT;

export class CardConflictError extends Error {
  status = 409;

  constructor(public current: Card) {
    super("Card changed on disk");
  }
}

export interface CardUpdateInput {
  question?: string;
  answer?: string;
  baseRevision: string;
}

function hash(text: string): string {
  return crypto.createHash("sha256").update(text).digest("hex");
}

function hashCard(card: Omit<Card, "revision">): string {
  return hash(
    JSON.stringify({
      id: card.id,
      question: card.question,
      answer: card.answer,
      sourceId: card.sourceId ?? "",
      sourceLabel: card.sourceLabel ?? "",
      sourceRevision: card.sourceRevision ?? "",
      sourceQuote: card.sourceQuote ?? "",
      parentId: card.parentId ?? "",
      createdAt: card.createdAt,
    }),
  );
}

function cleanText(value: unknown, name: string, max: number): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new ValidationError(`${name} is required.`);
  }
  const text = value.trim();
  if (text.length > max) {
    throw new ValidationError(`${name} is limited to ${max.toLocaleString()} characters.`);
  }
  return text;
}

function parseCard(value: unknown): Card | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const item = value as Record<string, unknown>;
  const required = ["id", "question", "answer", "createdAt", "revision"] as const;
  if (required.some((field) => typeof item[field] !== "string" || !item[field])) {
    return null;
  }

  const sourceId = typeof item.sourceId === "string" ? item.sourceId : undefined;
  const sourceLabel = typeof item.sourceLabel === "string" ? item.sourceLabel : undefined;
  const sourceRevision =
    typeof item.sourceRevision === "string" ? item.sourceRevision : undefined;
  const sourceQuote = typeof item.sourceQuote === "string" ? item.sourceQuote : undefined;
  const hasAnySource = Boolean(sourceId || sourceLabel || sourceRevision || sourceQuote);
  if (hasAnySource && !(sourceId && sourceLabel && sourceRevision && sourceQuote)) {
    return null;
  }
  const parentId =
    typeof item.parentId === "string" && item.parentId.trim()
      ? item.parentId.trim()
      : undefined;

  return {
    id: item.id as string,
    question: item.question as string,
    answer: item.answer as string,
    ...(hasAnySource
      ? { sourceId, sourceLabel, sourceRevision, sourceQuote }
      : {}),
    ...(parentId ? { parentId } : {}),
    createdAt: item.createdAt as string,
    revision: item.revision as string,
  };
}

export class CardStore {
  readonly path: string;
  private writes: Promise<unknown> = Promise.resolve();

  constructor(readonly root: string) {
    this.path = path.join(root, "cards.jsonl");
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const next = this.writes.then(work, work);
    this.writes = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  async list(): Promise<Card[]> {
    return this.enqueue(async () => this.readUnlocked());
  }

  async get(id: string): Promise<Card | null> {
    const cards = await this.list();
    return cards.find((card) => card.id === id) ?? null;
  }

  async createMany(
    source: CardSource | null,
    inputs: CardInput[],
    parentId?: string | null,
  ): Promise<Card[]> {
    if (!Array.isArray(inputs) || inputs.length === 0) {
      throw new ValidationError("At least one card is required.");
    }
    if (inputs.length > MAX_CARDS) {
      throw new ValidationError(`Create at most ${MAX_CARDS} cards at a time.`);
    }
    const cleaned = inputs.map((input, index) => ({
      question: cleanText(input?.question, `cards[${index}].question`, MAX_QUESTION),
      answer: cleanText(input?.answer, `cards[${index}].answer`, MAX_ANSWER),
    }));
    const sourceLabel =
      (typeof source?.label === "string" ? source.label.trim() : "").slice(0, 300) ||
      "Untitled";
    const sourceQuote = source ? cleanText(source.quote, "source quote", 20_000) : undefined;
    const navigationParent =
      parentId === undefined ? (source?.id ?? null) : parentId;
    const cleanedParent =
      typeof navigationParent === "string" && navigationParent.trim()
        ? navigationParent.trim()
        : undefined;
    const createdAt = new Date().toISOString();

    return this.enqueue(async () => {
      const existing = await this.readUnlocked();
      const cards = cleaned.map((input): Card => {
        const id = `card_${crypto.randomUUID()}`;
        const base: Omit<Card, "revision"> = {
          id,
          question: input.question,
          answer: input.answer,
          ...(source
            ? {
                sourceId: source.id,
                sourceLabel,
                sourceRevision: source.revision,
                sourceQuote,
              }
            : {}),
          ...(cleanedParent ? { parentId: cleanedParent } : {}),
          createdAt,
        };
        return {
          ...base,
          revision: hashCard(base),
        };
      });
      await this.writeUnlocked([...existing, ...cards]);
      return cards;
    });
  }

  async update(id: string, input: CardUpdateInput): Promise<Card> {
    return this.enqueue(async () => {
      const existing = await this.readUnlocked();
      const found = existing.find((card) => card.id === id);
      if (!found) throw new NotFoundError(`Card not found: ${id}`);
      if (input.baseRevision !== found.revision) {
        throw new CardConflictError(found);
      }
      const question =
        input.question === undefined
          ? found.question
          : cleanText(input.question, "question", MAX_QUESTION);
      const answer =
        input.answer === undefined
          ? found.answer
          : cleanText(input.answer, "answer", MAX_ANSWER);
      const base: Omit<Card, "revision"> = {
        id: found.id,
        question,
        answer,
        ...(found.sourceId && found.sourceLabel && found.sourceRevision && found.sourceQuote
          ? {
              sourceId: found.sourceId,
              sourceLabel: found.sourceLabel,
              sourceRevision: found.sourceRevision,
              sourceQuote: found.sourceQuote,
            }
          : {}),
        ...(found.parentId ? { parentId: found.parentId } : {}),
        createdAt: found.createdAt,
      };
      const updated: Card = {
        ...base,
        revision: hashCard(base),
      };
      await this.writeUnlocked(
        existing.map((card) => (card.id === id ? updated : card)),
      );
      return updated;
    });
  }

  async remove(id: string, baseRevision?: string): Promise<Card> {
    return this.enqueue(async () => {
      const existing = await this.readUnlocked();
      const found = existing.find((card) => card.id === id);
      if (!found) throw new NotFoundError(`Card not found: ${id}`);
      if (baseRevision !== undefined && baseRevision !== found.revision) {
        throw new CardConflictError(found);
      }
      await this.writeUnlocked(existing.filter((card) => card.id !== id));
      return found;
    });
  }

  async removeMany(ids: string[]): Promise<number> {
    const set = new Set(ids);
    return this.enqueue(async () => {
      const existing = await this.readUnlocked();
      const kept = existing.filter((card) => !set.has(card.id));
      const removed = existing.length - kept.length;
      if (removed > 0) await this.writeUnlocked(kept);
      return removed;
    });
  }


  private async readUnlocked(): Promise<Card[]> {
    let raw: string;
    try {
      raw = await fs.readFile(this.path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    const cards: Card[] = [];
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const parsed = parseCard(JSON.parse(line));
        if (parsed) cards.push(parsed);
      } catch {
        /* Skip one malformed line rather than discarding the whole card file. */
      }
    }
    return cards.sort(
      (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
    );
  }

  private async writeUnlocked(cards: Card[]): Promise<void> {
    await fs.mkdir(this.root, { recursive: true });
    const temp = `${this.path}.${process.pid}.tmp`;
    const body = cards.map((card) => JSON.stringify(card)).join("\n");
    await fs.writeFile(temp, body ? `${body}\n` : "", "utf8");
    await fs.rename(temp, this.path);
  }
}
