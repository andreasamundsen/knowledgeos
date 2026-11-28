import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CARD_BATCH_LIMIT } from "../src/cards";
import { CardConflictError, CardStore } from "./cards";

let root: string;
let store: CardStore;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "knowledge-cards-"));
  store = new CardStore(root);
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

const source = {
  id: "doc_source",
  label: "A source",
  revision: "rev_1",
  quote: "The goal is not to remember everything.",
};

describe("CardStore", () => {
  it("creates cards in a sidecar file outside the document tree", async () => {
    const cards = await store.createMany(source, [
      { question: "What is the goal?", answer: "To remember the right things." },
    ]);

    expect(cards).toHaveLength(1);
    expect(cards[0].sourceId).toBe("doc_source");
    expect(cards[0].sourceQuote).toBe(source.quote);
    expect(cards[0].parentId).toBe(source.id);
    expect(await store.list()).toEqual(cards);
    expect(await fs.readdir(root)).toContain("cards.jsonl");
  });

  it("rejects empty cards and limits a batch", async () => {
    await expect(
      store.createMany(source, [{ question: " ", answer: "Answer" }]),
    ).rejects.toThrow("question is required");

    const tooMany = Array.from({ length: CARD_BATCH_LIMIT + 1 }, (_, index) => ({
      question: `Question ${index}`,
      answer: "Answer",
    }));
    await expect(store.createMany(source, tooMany)).rejects.toThrow(
      `at most ${CARD_BATCH_LIMIT}`,
    );
  });

  it("removes a batch of cards", async () => {
    const cards = await store.createMany(source, [
      { question: "One?", answer: "One." },
      { question: "Two?", answer: "Two." },
    ]);
    expect(await store.removeMany([cards[0].id])).toBe(1);
    expect((await store.list()).map((card) => card.id)).toEqual([cards[1].id]);
  });

  it("creates a manual card without inventing source provenance", async () => {
    const [card] = await store.createMany(null, [
      { question: "What is a proposition?", answer: "A truth-evaluable claim." },
    ]);

    expect(card.sourceId).toBeUndefined();
    expect(card.sourceLabel).toBeUndefined();
    expect(card.sourceQuote).toBeUndefined();
    expect(card.parentId).toBeUndefined();
    expect(await store.get(card.id)).toEqual(card);
  });

  it("files cards under an explicit navigation parent and keeps source provenance", async () => {
    const [sourceCard] = await store.createMany(
      source,
      [{ question: "Where was this card filed?", answer: "Under the source." }],
      "doc_branch",
    );
    expect(sourceCard.sourceId).toBe("doc_source");
    expect(sourceCard.parentId).toBe("doc_branch");

    const [manualCard] = await store.createMany(
      null,
      [{ question: "A manual card?", answer: "Filed by hand." }],
      "doc_branch",
    );
    expect(manualCard.parentId).toBe("doc_branch");
    expect(manualCard.sourceId).toBeUndefined();
  });

  it("updates a card with a revision check and preserves its source", async () => {
    const [card] = await store.createMany(source, [
      { question: "What is the goal?", answer: "To remember the right things." },
    ]);

    const updated = await store.update(card.id, {
      question: "What is the aim?",
      answer: "To remember the right things.",
      baseRevision: card.revision,
    });
    expect(updated.question).toBe("What is the aim?");
    expect(updated.sourceId).toBe(card.sourceId);
    expect(updated.parentId).toBe(card.parentId);
    expect(updated.revision).not.toBe(card.revision);
    expect((await store.get(card.id))?.question).toBe("What is the aim?");

    await expect(
      store.update(card.id, {
        question: "Stale",
        baseRevision: card.revision,
      }),
    ).rejects.toBeInstanceOf(CardConflictError);
  });

  it("deletes a card only with the current revision", async () => {
    const [card] = await store.createMany(source, [
      { question: "Delete me?", answer: "Yes." },
    ]);

    await expect(store.remove(card.id, "stale")).rejects.toBeInstanceOf(
      CardConflictError,
    );
    expect(await store.remove(card.id, card.revision)).toEqual(card);
    expect(await store.get(card.id)).toBeNull();
  });
});
