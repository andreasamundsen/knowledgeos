import type { Card, CardBatch, CardInput } from "../../src/cards";
import { documentTitle } from "../../src/data";
import type { StoredDoc } from "../store";
import { BundleStore, ConflictError, NotFoundError, ValidationError } from "../store";
import type { CardBatchRecord } from "../card-edits";
import { CardEditHistory } from "../card-edits";
import { CardStore } from "../cards";

export interface CardWriteInput {
  sourceId: string;
  baseRevision: string;
  quote: string;
  cards: CardInput[];
}

export interface CardDocumentWriteInput {
  sourceId: string;
  baseRevision: string;
  cards: CardInput[];
}

export interface CardWriteResult {
  source: StoredDoc;
  cards: Card[];
  batch: CardBatchRecord;
}

export function validateCardSource(
  source: StoredDoc,
  baseRevision: string,
  rawQuote: string,
): string {
  if (baseRevision !== source.revision) {
    throw new ConflictError(source);
  }

  const quote = typeof rawQuote === "string" ? rawQuote.trim() : "";
  if (!quote) throw new ValidationError("A source quote is required.");
  if (quote.length > 20_000) {
    throw new ValidationError("A card source quote is limited to 20,000 characters.");
  }
  const first = source.content.indexOf(quote);
  if (first < 0) {
    throw new ValidationError("The source quote no longer matches the document.");
  }
  if (source.content.indexOf(quote, first + quote.length) >= 0) {
    throw new ValidationError(
      "The source quote appears more than once. Use a longer, unique quote.",
    );
  }
  return quote;
}

export class AgentCardWrites {
  constructor(
    private readonly store: BundleStore,
    private readonly cards: CardStore,
    private readonly history: CardEditHistory,
  ) {}

  async create(input: CardWriteInput): Promise<CardWriteResult> {
    const source = await this.store.get(input.sourceId);
    if (!source) throw new NotFoundError(`Document not found: ${input.sourceId}`);
    const quote = validateCardSource(source, input.baseRevision, input.quote);

    return this.persist(source, input.cards, quote);
  }

  /**
   * Create cards for an entire document, used when an extract is processed as
   * a whole. The document revision is still checked, but there is no selected
   * quote to validate: the extract itself is the card source.
   */
  async createFromDocument(input: CardDocumentWriteInput): Promise<CardWriteResult> {
    const source = await this.store.get(input.sourceId);
    if (!source) throw new NotFoundError(`Document not found: ${input.sourceId}`);
    if (input.baseRevision !== source.revision) throw new ConflictError(source);
    return this.persist(source, input.cards, source.content);
  }

  private async persist(
    source: StoredDoc,
    inputs: CardInput[],
    quote: string,
  ): Promise<CardWriteResult> {
    const label = documentTitle(source, "Untitled");
    const cards = await this.cards.createMany(
      {
        id: source.id,
        label,
        revision: source.revision,
        quote,
      },
      inputs,
    );

    let batch: CardBatchRecord;
    try {
      batch = await this.history.create({
        cardIds: cards.map((card) => card.id),
        label: `${cards.length} card${cards.length === 1 ? "" : "s"}`,
        createdAt: new Date().toISOString(),
      } satisfies Omit<CardBatch, "id">);
    } catch (error) {
      await this.cards.removeMany(cards.map((card) => card.id)).catch(() => undefined);
      throw error;
    }

    return { source, cards, batch };
  }
}
