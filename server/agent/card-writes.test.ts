import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BundleStore, ConflictError, ValidationError } from "../store";
import { CardStore } from "../cards";
import { CardEditHistory } from "../card-edits";
import { AgentCardWrites } from "./card-writes";
import { CitationRegistry, executeAgentTool } from "./tools";
import { LibraryIndex } from "../librarian/retrieval";

let root: string;
let store: BundleStore;
let cards: CardStore;
let history: CardEditHistory;
let writes: AgentCardWrites;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "knowledge-card-writes-"));
  store = new BundleStore(root);
  await store.init();
  cards = new CardStore(root);
  history = new CardEditHistory(root);
  writes = new AgentCardWrites(store, cards, history);
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe("AgentCardWrites", () => {
  it("creates cards from one exact passage and records the batch", async () => {
    const source = await store.create({
      title: "Source",
      content: "The goal is not to remember everything. It is to keep the right things available.",
    });
    const result = await writes.create({
      sourceId: source.id,
      baseRevision: source.revision,
      quote: "The goal is not to remember everything.",
      cards: [
        { question: "What is the goal?", answer: "To remember the right things." },
      ],
    });

    expect(result.cards).toHaveLength(1);
    expect(result.cards[0].sourceLabel).toBe("Source");
    expect(result.cards[0].parentId).toBe(source.id);
    expect(result.cards[0]).not.toHaveProperty("sourceId");
    expect(result.batch.cardIds).toHaveLength(1);
    expect((await cards.list())[0].question).toBe("What is the goal?");
    expect((await store.get(source.id))?.content).toBe(source.content);
  });

  it("rejects stale revisions and ambiguous source quotes", async () => {
    const source = await store.create({
      title: "Repeated",
      content: "Same sentence. Same sentence.",
    });
    await expect(
      writes.create({
        sourceId: source.id,
        baseRevision: "stale",
        quote: "Same sentence.",
        cards: [{ question: "Q?", answer: "A." }],
      }),
    ).rejects.toBeInstanceOf(ConflictError);

    await expect(
      writes.create({
        sourceId: source.id,
        baseRevision: source.revision,
        quote: "Same sentence.",
        cards: [{ question: "Q?", answer: "A." }],
      }),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(await cards.list()).toHaveLength(0);
  });

  it("executes the card tool and returns a card-targeted edit", async () => {
    const source = await store.create({
      title: "Source",
      content: "A single claim worth testing.",
    });
    const docs = await store.list();
    const context = {
      docs,
      index: new LibraryIndex(docs),
      citations: new CitationRegistry(),
      cards: writes,
    };

    const result = await executeAgentTool(
      "create_cards",
      {
        sourceId: source.id,
        baseRevision: source.revision,
        quote: "A single claim worth testing.",
        cards: [{ question: "What is worth testing?", answer: "A single claim." }],
      },
      context,
    );

    expect(result.ok).toBe(true);
    expect(result.edit?.action).toBe("cards");
    expect(result.edit?.target).toBe("cards");
    expect(await cards.list()).toHaveLength(1);
  });

  it("creates cards from an entire document without requiring a quote", async () => {
    const source = await store.create({
      title: "Extract",
      content: "The whole extract is the card source.",
    });

    const result = await writes.createFromDocument({
      sourceId: source.id,
      baseRevision: source.revision,
      cards: [
        { question: "What is the card source?", answer: "The whole extract." },
      ],
    });

    expect(result.cards).toHaveLength(1);
    expect(result.cards[0].parentId).toBe(source.id);
    expect(result.batch.cardIds).toHaveLength(1);
    expect(await cards.list()).toHaveLength(1);

    await expect(
      writes.createFromDocument({
        sourceId: source.id,
        baseRevision: "stale",
        cards: [{ question: "A stale question?", answer: "No." }],
      }),
    ).rejects.toBeInstanceOf(ConflictError);
  });

  it("accepts a large batch without imposing a fixed card limit", async () => {
    const source = await store.create({
      title: "Large source",
      content: "A single claim worth testing.",
    });
    const docs = await store.list();
    const context = {
      docs,
      index: new LibraryIndex(docs),
      citations: new CitationRegistry(),
      cards: writes,
    };
    const cardInputs = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        question: `What is claim ${index + 1}?`,
        answer: `Claim ${index + 1}.`,
      }));

    const result = await executeAgentTool(
      "create_cards",
      {
        sourceId: source.id,
        baseRevision: source.revision,
        quote: "A single claim worth testing.",
        cards: cardInputs(40),
      },
      context,
    );

    expect(result.ok).toBe(true);
    expect(result.summary).toBe("Made 40 cards");
    expect(await cards.list()).toHaveLength(40);
  });
});
