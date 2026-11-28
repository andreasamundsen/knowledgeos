/**
 * Cards are the reviewable unit generated from a source passage or authored
 * directly in the card library. They live in a sidecar file, not in the
 * document tree. Their FSRS schedule stays separate from the topic ladder, but
 * the Review session interleaves due cards and due topics.
 */
export const CARD_SCHEDULE_VERSION = "fsrs-7";
export const CARD_SCHEDULER = "FSRS-7";
export const CARD_SCHEDULER_PACKAGE = "ts-fsrs@6.0.1";
export const CARD_DESIRED_RETENTION = 0.9;
export const CARD_MAX_INTERVAL_DAYS = 36_500;

export const CARD_LIMITS = {
  question: 2_000,
  answer: 4_000,
} as const;

/**
 * Maximum cards accepted by one create_cards call. Keep the agent tool schema
 * and the server-side CardStore on the same limit; larger requests must be
 * split into separate exact-quote batches.
 */
export const CARD_BATCH_LIMIT = 30;

export type CardGrade = "again" | "hard" | "good" | "easy";
export const CARD_GRADES: CardGrade[] = ["again", "hard", "good", "easy"];
export const CARD_GRADE_LABELS: Record<CardGrade, string> = {
  again: "Again",
  hard: "Hard",
  good: "Good",
  easy: "Easy",
};

/**
 * Cards made from a document carry source provenance. Cards authored in the
 * library do not; their source fields are absent rather than fake strings.
 */
export interface Card {
  id: string;
  question: string;
  answer: string;
  sourceId?: string;
  sourceLabel?: string;
  sourceRevision?: string;
  sourceQuote?: string;
  /** App-owned navigation parent. Source provenance remains above. */
  parentId?: string;
  createdAt: string;
  revision: string;
}

export interface CardSource {
  id: string;
  label: string;
  revision: string;
  quote: string;
}

export interface CardInput {
  question: string;
  answer: string;
}

export type CardLearningState = "new" | "learning" | "review" | "relearning";

export interface CardScheduleState {
  cardId: string;
  stability: number;
  stabilityFast: number;
  difficulty: number;
  dueAt: string;
  lastReviewAt: string | null;
  reps: number;
  lapses: number;
  scheduledDays: number;
  learningStep: number;
  state: CardLearningState;
}

export interface CardGradePreview {
  grade: CardGrade;
  dueAt: string;
  intervalDays: number;
}

export interface CardQueueItem {
  card: Card;
  dueAt: string;
  state: CardLearningState;
  scheduledDays: number;
  learningStep: number;
  lastReviewedAt: string | null;
  previews: CardGradePreview[];
}

export interface CardQueue {
  today: string;
  items: CardQueueItem[];
  dueCount: number;
  nextDue: string | null;
  total: number;
  scheduleVersion: string;
  scheduler: string;
  retention: number;
}

export interface CardReviewResult {
  card: Card;
  schedule: CardScheduleState;
  reviewedAt: string;
  grade: CardGrade;
  intervalDays: number;
  nextDue: string;
}

export interface CardBatch {
  id: string;
  cardIds: string[];
  sourceId: string | null;
  label: string;
  createdAt: string;
}
