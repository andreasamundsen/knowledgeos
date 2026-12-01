import crypto from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { Doc } from "../src/data";
import {
  REVIEW_SCHEDULE_VERSION,
  TOPIC_INTERVALS,
  type ReviewOpenResult,
  type ReviewQueue,
  type ReviewQueueItem,
  type TopicReviewState,
} from "../src/review";
import { NotFoundError, ValidationError } from "./store";

interface ReviewStateFile {
  version: 1;
  scheduleVersion: string;
  intervals: number[];
  topics: Record<string, TopicReviewState>;
}

interface ReviewLogEvent {
  eventId: string;
  topicId: string;
  reviewedAt: string;
  stageBefore: number;
  stageAfter: number;
  intervalDays: number;
  nextDue: string;
  scheduleVersion: string;
}

function emptyState(): ReviewStateFile {
  return {
    version: 1,
    scheduleVersion: REVIEW_SCHEDULE_VERSION,
    intervals: [...TOPIC_INTERVALS],
    topics: {},
  };
}

function dateKey(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function isDateKey(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function addDays(date: Date, days: number): string {
  const next = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 12, 0, 0, 0);
  next.setDate(next.getDate() + days);
  return dateKey(next);
}

function normalizeState(raw: unknown): ReviewStateFile {
  if (!raw || typeof raw !== "object") {
    throw new ValidationError("The review schedule is unreadable.");
  }
  const source = raw as Record<string, unknown>;
  const topics: Record<string, TopicReviewState> = {};
  const rawTopics = source.topics;
  if (rawTopics && typeof rawTopics === "object" && !Array.isArray(rawTopics)) {
    for (const [id, value] of Object.entries(rawTopics as Record<string, unknown>)) {
      if (!id || !value || typeof value !== "object") continue;
      const item = value as Record<string, unknown>;
      if (!isDateKey(item.due)) continue;
      const rawStage = Number(item.stage);
      if (!Number.isFinite(rawStage)) continue;
      const stage = Math.max(0, Math.min(TOPIC_INTERVALS.length, Math.floor(rawStage)));
      if (typeof item.enrolledAt !== "string" || !item.enrolledAt) continue;
      topics[id] = {
        due: item.due,
        stage,
        enrolledAt: item.enrolledAt,
        lastReviewedAt:
          typeof item.lastReviewedAt === "string" && item.lastReviewedAt
            ? item.lastReviewedAt
            : null,
      };
    }
  }
  return {
    version: 1,
    scheduleVersion: REVIEW_SCHEDULE_VERSION,
    intervals: [...TOPIC_INTERVALS],
    topics,
  };
}

function sameState(a: ReviewStateFile, b: ReviewStateFile): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export class ReviewScheduler {
  readonly statePath: string;
  readonly logPath: string;
  private writes: Promise<unknown> = Promise.resolve();

  constructor(
    readonly root: string,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.statePath = path.join(root, "review-state.json");
    this.logPath = path.join(root, "reviews.jsonl");
  }

  async queue(
    documents: Doc[],
    options: { persist?: boolean } = {},
  ): Promise<ReviewQueue> {
    return this.enqueue(async () => {
      const state = await this.sync(documents, options.persist !== false);
      const today = dateKey(this.now());
      const eligible = documents.filter(
        (document) => document.content.trim() && !document.processed,
      );
      const items = eligible
        .flatMap((document): ReviewQueueItem[] => {
          const topic = state.topics[document.id];
          if (!topic || topic.due > today) return [];
          return [
            {
              document,
              due: topic.due,
              stage: topic.stage,
              lastReviewedAt: topic.lastReviewedAt,
            },
          ];
        })
        .sort(
          (a, b) =>
            a.due.localeCompare(b.due) ||
            a.document.createdAt.localeCompare(b.document.createdAt) ||
            a.document.id.localeCompare(b.document.id),
        );
      const futureDue = eligible
        .map((document) => state.topics[document.id]?.due)
        .filter((due): due is string => Boolean(due) && due > today)
        .sort();

      return {
        today,
        items,
        dueCount: items.length,
        nextDue: futureDue[0] ?? null,
        intervals: [...TOPIC_INTERVALS],
        scheduleVersion: REVIEW_SCHEDULE_VERSION,
      };
    });
  }

  async open(document: Doc): Promise<ReviewOpenResult> {
    return this.enqueue(async () => {
      if (document.processed) {
        throw new ValidationError(
          "This document is marked as processed and is not in the review queue.",
        );
      }
      if (!document.content.trim()) {
        throw new ValidationError("Empty topics are not scheduled for review.");
      }

      const state = await this.readState();
      const topic = state.topics[document.id];
      if (!topic) {
        throw new NotFoundError("This topic is not in the review schedule.");
      }

      const now = this.now();
      const today = dateKey(now);
      if (topic.due > today) {
        return {
          document,
          schedule: { ...topic },
          advanced: false,
          intervalDays: 0,
          nextDue: topic.due,
        };
      }

      const stageBefore = topic.stage;
      const intervalDays = TOPIC_INTERVALS[Math.min(stageBefore, TOPIC_INTERVALS.length - 1)];
      const stageAfter = Math.min(stageBefore + 1, TOPIC_INTERVALS.length);
      const nextDue = addDays(now, intervalDays);
      const schedule: TopicReviewState = {
        ...topic,
        stage: stageAfter,
        due: nextDue,
        lastReviewedAt: now.toISOString(),
      };

      await this.writeState({
        ...state,
        topics: { ...state.topics, [document.id]: schedule },
      });
      await this.appendLog({
        eventId: crypto.randomUUID(),
        topicId: document.id,
        reviewedAt: schedule.lastReviewedAt ?? now.toISOString(),
        stageBefore,
        stageAfter,
        intervalDays,
        nextDue,
        scheduleVersion: REVIEW_SCHEDULE_VERSION,
      });

      return {
        document,
        schedule,
        advanced: true,
        intervalDays,
        nextDue,
      };
    });
  }

  private async sync(documents: Doc[], persist = true): Promise<ReviewStateFile> {
    const state = await this.readState();
    const nowDate = this.now();
    const today = dateKey(nowDate);
    const now = nowDate.toISOString();
    const existingIds = new Set(documents.map((document) => document.id));
    const topics: Record<string, TopicReviewState> = {};

    for (const [id, topic] of Object.entries(state.topics)) {
      if (existingIds.has(id)) topics[id] = topic;
    }

    for (const document of documents) {
      if (!document.content.trim() || document.processed || topics[document.id]) continue;
      topics[document.id] = {
        due: today,
        stage: 0,
        enrolledAt: now,
        lastReviewedAt: null,
      };
    }

    const next: ReviewStateFile = { ...state, topics };
    if (persist && !sameState(state, next)) await this.writeState(next);
    return next;
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.writes.then(task, task);
    this.writes = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async readState(): Promise<ReviewStateFile> {
    let raw: string;
    try {
      raw = await fs.readFile(this.statePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyState();
      throw error;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new ValidationError("The review schedule is unreadable.");
    }
    return normalizeState(parsed);
  }

  private async writeState(state: ReviewStateFile): Promise<void> {
    await fs.mkdir(this.root, { recursive: true });
    const temporary = `${this.statePath}.${process.pid}.${crypto
      .randomBytes(4)
      .toString("hex")}.tmp`;
    await fs.writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, "utf8");
    try {
      await fs.rename(temporary, this.statePath);
    } catch (error) {
      await fs.rm(temporary, { force: true });
      throw error;
    }
  }

  private async appendLog(event: ReviewLogEvent): Promise<void> {
    await fs.appendFile(this.logPath, `${JSON.stringify(event)}\n`, "utf8");
  }
}
