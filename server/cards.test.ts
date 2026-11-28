import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CARD_BATCH_LIMIT } from "../src/cards";
import { COLLECTION_ROOT_ID } from "../src/data";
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
    expect(cards[0].sourceLabel).toBe("A source");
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

    expect(card.sourceLabel).toBeUndefined();
    expect(card.parentId).toBeUndefined();
    expect(await store.get(card.id)).toEqual(card);
  });

  it("files cards under an explicit navigation parent and keeps the source label", async () => {
    const [sourceCard] = await store.createMany(
      source,
      [{ question: "Where was this card filed?", answer: "Under the source." }],
      "doc_branch",
    );
    expect(sourceCard.sourceLabel).toBe("A source");
    expect(sourceCard.parentId).toBe("doc_branch");
    expect(sourceCard).not.toHaveProperty("sourceId");

    const [manualCard] = await store.createMany(
      null,
      [{ question: "A manual card?", answer: "Filed by hand." }],
      "doc_branch",
    );
    expect(manualCard.parentId).toBe("doc_branch");
    expect(manualCard.sourceLabel).toBeUndefined();
  });

  it("moves a card between navigation parents and back to the root", async () => {
    const [card] = await store.createMany(null, [
      { question: "Where does this card live?", answer: "In the tree." },
    ]);
    const filed = await store.update(card.id, {
      parentId: "card_parent",
      baseRevision: card.revision,
    });
    expect(filed.parentId).toBe("card_parent");
    const rooted = await store.update(card.id, {
      parentId: COLLECTION_ROOT_ID,
      baseRevision: filed.revision,
    });
    expect(rooted.parentId).toBeUndefined();
  });

  it("updates a card with a revision check and preserves its source label", async () => {
    const [card] = await store.createMany(source, [
      { question: "What is the goal?", answer: "To remember the right things." },
    ]);

    const updated = await store.update(card.id, {
      question: "What is the aim?",
      answer: "To remember the right things.",
      baseRevision: card.revision,
    });
    expect(updated.question).toBe("What is the aim?");
    expect(updated.sourceLabel).toBe(card.sourceLabel);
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

  it("migrates a legacy source link into navigation while dropping the link and quote", async () => {
    const legacy = {
      id: "card_legacy",
      question: "A legacy card?",
      answer: "It keeps its label and branch.",
      sourceId: "doc_source",
      sourceLabel: "A source",
      sourceRevision: "rev_1",
      sourceQuote: "A quoted passage.",
      createdAt: "2026-11-27T00:00:00.000Z",
      revision: "legacy_revision",
    };
    await fs.writeFile(store.path, `${JSON.stringify(legacy)}\n`, "utf8");

    const [card] = await store.list();
    expect(card.parentId).toBe("doc_source");
    expect(card.sourceLabel).toBe("A source");
    expect(card).not.toHaveProperty("sourceId");
    expect(card).not.toHaveProperty("sourceRevision");
    expect(card).not.toHaveProperty("sourceQuote");

    await store.update(card.id, {
      question: "A revised legacy card?",
      baseRevision: card.revision,
    });
    const raw = await fs.readFile(store.path, "utf8");
    expect(raw).not.toContain('"sourceId"');
    expect(raw).not.toContain('"sourceRevision"');
    expect(raw).not.toContain('"sourceQuote"');
    expect(raw).toContain('"sourceLabel":"A source"');
    expect(raw).toContain('"parentId":"doc_source"');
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
