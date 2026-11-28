import { describe, expect, it } from "vitest";
import type { Card, CardQueue, CardQueueItem } from "./cards";
import type { Doc } from "./data";
import type { ReviewQueue, ReviewQueueItem } from "./review";
import { buildReviewSession } from "./review-session";

function topic(id: string, due: string): ReviewQueueItem {
  return {
    document: {
      id,
      title: "",
      kind: "Topic",
      content: `Text for ${id}.`,
      createdAt: "2026-11-20T09:00:00.000Z",
      updatedAt: "2026-11-20T09:00:00.000Z",
      revision: `rev-${id}`,
      status: "active",
      fileName: `${id}.md`,
    } satisfies Doc,
    due,
    stage: 0,
    lastReviewedAt: null,
  };
}

function card(id: string, dueAt: string): CardQueueItem {
  const value: Card = {
    id,
    question: `Question ${id}?`,
    answer: `Answer ${id}.`,
    createdAt: "2026-11-20T09:00:00.000Z",
    revision: `rev-${id}`,
  };
  return {
    card: value,
    dueAt,
    state: "review",
    scheduledDays: 1,
    learningStep: 0,
    lastReviewedAt: null,
    previews: [],
  };
}

function topicQueue(items: ReviewQueueItem[], today = "2026-11-28"): ReviewQueue {
  return {
    today,
    items,
    dueCount: items.length,
    nextDue: null,
    intervals: [1, 3, 7, 16, 35, 75, 160, 340],
    scheduleVersion: "topic-v1",
  };
}

function cardQueue(items: CardQueueItem[], today = "2026-11-28"): CardQueue {
  return {
    today,
    items,
    dueCount: items.length,
    nextDue: null,
    total: items.length,
    scheduleVersion: "fsrs-7",
    scheduler: "FSRS-7",
    retention: 0.9,
  };
}

function kinds(
  session: ReturnType<typeof buildReviewSession>,
): string[] {
  return session.items.map((entry) => entry.kind);
}

describe("buildReviewSession", () => {
  it("alternates topics and cards, starting with the earliest due queue", () => {
    const session = buildReviewSession(
      topicQueue([topic("topic-a", "2026-11-27"), topic("topic-b", "2026-11-29")]),
      cardQueue([
        card("card-a", "2026-11-28T08:00:00.000Z"),
        card("card-b", "2026-11-28T09:00:00.000Z"),
      ]),
    );

    expect(kinds(session)).toEqual(["topic", "card", "topic", "card"]);
    expect(session.dueCount).toBe(4);
    expect(session.topicDueCount).toBe(2);
    expect(session.cardDueCount).toBe(2);
  });

  it("starts with cards when the first card is due earlier", () => {
    const session = buildReviewSession(
      topicQueue([topic("topic-a", "2026-11-29")]),
      cardQueue([card("card-a", "2026-11-28T08:00:00.000Z")]),
    );

    expect(kinds(session)).toEqual(["card", "topic"]);
  });

  it("keeps each queue's order and appends the longer side", () => {
    const session = buildReviewSession(
      topicQueue([
        topic("topic-a", "2026-11-27"),
        topic("topic-b", "2026-11-28"),
        topic("topic-c", "2026-11-29"),
      ]),
      cardQueue([card("card-a", "2026-11-28T08:00:00.000Z")]),
    );

    expect(
      session.items.map((entry) =>
        entry.kind === "topic" ? entry.item.document.id : entry.item.card.id,
      ),
    ).toEqual(["topic-a", "card-a", "topic-b", "topic-c"]);
  });

  it("returns cards only when no topics are due", () => {
    const session = buildReviewSession(
      topicQueue([]),
      cardQueue([card("card-a", "2026-11-28T08:00:00.000Z")]),
    );

    expect(kinds(session)).toEqual(["card"]);
    expect(session.dueCount).toBe(1);
  });

  it("returns topics only when no cards are due", () => {
    const session = buildReviewSession(
      topicQueue([topic("topic-a", "2026-11-28")]),
      cardQueue([]),
    );

    expect(kinds(session)).toEqual(["topic"]);
    expect(session.dueCount).toBe(1);
  });

  it("prefers a topic when the first due keys tie", () => {
    const session = buildReviewSession(
      topicQueue([topic("topic-a", "2026-11-28")]),
      cardQueue([card("card-a", "2026-11-28T08:00:00.000Z")]),
    );

    expect(kinds(session)).toEqual(["topic", "card"]);
  });
});
