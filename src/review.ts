import type { Doc } from "./data";

/**
 * Fixed topic cadence. There are no per-topic intervals, grades, priorities,
 * or manual due dates in this slice.
 */
export const TOPIC_INTERVALS = [1, 3, 7, 16, 35, 75, 160, 340] as const;
export const REVIEW_SCHEDULE_VERSION = "topic-v1";

export interface TopicReviewState {
  due: string;
  stage: number;
  enrolledAt: string;
  lastReviewedAt: string | null;
}

export interface ReviewQueueItem {
  document: Doc;
  due: string;
  stage: number;
  lastReviewedAt: string | null;
}

export interface ReviewQueue {
  today: string;
  items: ReviewQueueItem[];
  dueCount: number;
  nextDue: string | null;
  intervals: number[];
  scheduleVersion: string;
}

export interface ReviewOpenResult {
  document: Doc;
  schedule: TopicReviewState;
  advanced: boolean;
  intervalDays: number;
  nextDue: string;
}
