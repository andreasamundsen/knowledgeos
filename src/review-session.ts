import type { CardQueue, CardQueueItem } from "./cards";
import type { ReviewQueue, ReviewQueueItem } from "./review";

/**
 * One review session can contain a topic document or an FSRS card. The two
 * schedulers stay independent; this is a presentation queue only.
 */
export type ReviewSessionEntry =
  | { kind: "topic"; item: ReviewQueueItem }
  | { kind: "card"; item: CardQueueItem };

export interface ReviewSession {
  today: string;
  items: ReviewSessionEntry[];
  dueCount: number;
  topicDueCount: number;
  cardDueCount: number;
  topicNextDue: string | null;
  cardNextDue: string | null;
}

function dueKey(entry: ReviewSessionEntry): string {
  return entry.kind === "topic" ? entry.item.due : entry.item.dueAt;
}

/**
 * Alternate topics and cards while preserving each queue's due order. Start
 * with the queue whose first item is due earliest, then alternate; append the
 * remaining items once one side is exhausted. This prevents a long card run
 * from burying topics (or the reverse) without pretending the two schedulers
 * share a comparable priority score.
 */
export function buildReviewSession(
  topics: ReviewQueue,
  cards: CardQueue,
): ReviewSession {
  const topicEntries: ReviewSessionEntry[] = topics.items.map((item) => ({
    kind: "topic",
    item,
  }));
  const cardEntries: ReviewSessionEntry[] = cards.items.map((item) => ({
    kind: "card",
    item,
  }));
  const entries: ReviewSessionEntry[] = [];

  let topicIndex = 0;
  let cardIndex = 0;
  let preferTopic = topicEntries.length > 0;
  if (topicEntries.length > 0 && cardEntries.length > 0) {
    preferTopic = dueKey(topicEntries[0]) <= dueKey(cardEntries[0]);
  }

  while (topicIndex < topicEntries.length || cardIndex < cardEntries.length) {
    if (preferTopic && topicIndex < topicEntries.length) {
      entries.push(topicEntries[topicIndex]);
      topicIndex += 1;
    } else if (!preferTopic && cardIndex < cardEntries.length) {
      entries.push(cardEntries[cardIndex]);
      cardIndex += 1;
    } else if (topicIndex < topicEntries.length) {
      entries.push(topicEntries[topicIndex]);
      topicIndex += 1;
    } else {
      entries.push(cardEntries[cardIndex]);
      cardIndex += 1;
    }
    preferTopic = !preferTopic;
  }

  return {
    today: topics.today,
    items: entries,
    dueCount: topics.dueCount + cards.dueCount,
    topicDueCount: topics.dueCount,
    cardDueCount: cards.dueCount,
    topicNextDue: topics.nextDue,
    cardNextDue: cards.nextDue,
  };
}
