import crypto from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { DefaultScheduler, Rating } from "ts-fsrs";
import {
  CARD_DESIRED_RETENTION,
  CARD_GRADES,
  CARD_MAX_INTERVAL_DAYS,
  CARD_SCHEDULE_VERSION,
  CARD_SCHEDULER,
  CARD_SCHEDULER_PACKAGE,
  type Card,
  type CardGrade,
  type CardGradePreview,
  type CardLearningState,
  type CardQueue,
  type CardQueueItem,
  type CardReviewResult,
  type CardScheduleState,
} from "../src/cards";
import { ValidationError } from "./store";

const STATE_FILE = "card-schedule.json";
const LEGACY_STATE_FILE = "card-review-state.json";
const LOG_FILE = "card-reviews.jsonl";
const STATE_VERSION = 2;

type SchedulerCard = {
  stability: number;
  stabilityFast: number;
  difficulty: number;
  dueAt: Date;
  lastReviewAt: Date | null;
  state: number;
  scheduleStatus: "new" | "learning" | "review" | "suspended";
  cardId: string | number;
  reps: number;
  lapses: number;
  scheduledDays: number;
  learningStep?: number;
};

/**
 * The installed ts-fsrs declarations expose overlapping generic faces for
 * `newCard` and `review`. Keep the scheduler behind the small structural
 * surface this module actually uses; the runtime scheduler is pinned FSRS-7.
 */
type Scheduler = {
  newCard(options: { cardId: string; now?: Date }): SchedulerCard;
  review(options: {
    card: SchedulerCard;
    grade: 1 | 2 | 3 | 4;
    now?: Date;
  }): { card: SchedulerCard; revlog: unknown };
  preview(options: { card: SchedulerCard; now?: Date }): Iterable<{
    grade: number;
    card: SchedulerCard;
  }>;
};

const RATING_BY_GRADE: Record<CardGrade, 1 | 2 | 3 | 4> = {
  again: Rating.Again,
  hard: Rating.Hard,
  good: Rating.Good,
  easy: Rating.Easy,
};

const GRADE_BY_RATING: Record<number, CardGrade> = {
  [Rating.Again]: "again",
  [Rating.Hard]: "hard",
  [Rating.Good]: "good",
  [Rating.Easy]: "easy",
};

const STATE_NAME_BY_NUMBER: Record<number, CardLearningState> = {
  0: "new",
  1: "learning",
  2: "review",
  3: "relearning",
};

const STATE_NUMBER_BY_NAME: Record<CardLearningState, number> = {
  new: 0,
  learning: 1,
  review: 2,
  relearning: 3,
};

export class CardNotDueError extends Error {
  status = 409;

  constructor(public current: CardScheduleState) {
    super("This card is not due yet.");
  }
}

interface CardStateFile {
  version: 2;
  scheduleVersion: string;
  scheduler: string;
  cards: Record<string, CardScheduleState>;
}

function emptyState(): CardStateFile {
  return {
    version: STATE_VERSION,
    scheduleVersion: CARD_SCHEDULE_VERSION,
    scheduler: CARD_SCHEDULER,
    cards: {},
  };
}

function dateKey(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function isValidDate(value: string): boolean {
  return !Number.isNaN(new Date(value).getTime());
}

function stateName(value: unknown): CardLearningState | null {
  if (
    value === "new" ||
    value === "learning" ||
    value === "review" ||
    value === "relearning"
  ) {
    return value;
  }
  if (typeof value === "number" && STATE_NAME_BY_NUMBER[value]) {
    return STATE_NAME_BY_NUMBER[value];
  }
  return null;
}

function toSchedulerCard(state: CardScheduleState): SchedulerCard {
  return {
    cardId: state.cardId,
    stability: state.stability,
    stabilityFast: state.stabilityFast,
    difficulty: state.difficulty,
    dueAt: new Date(state.dueAt),
    lastReviewAt: state.lastReviewAt ? new Date(state.lastReviewAt) : null,
    reps: state.reps,
    lapses: state.lapses,
    scheduledDays: state.scheduledDays,
    learningStep: state.learningStep,
    state: STATE_NUMBER_BY_NAME[state.state] as SchedulerCard["state"],
    scheduleStatus:
      state.state === "new"
        ? "new"
        : state.state === "learning" || state.state === "relearning"
          ? "learning"
          : "review",
  };
}

function toSchedule(state: SchedulerCard): CardScheduleState {
  return {
    cardId: String(state.cardId),
    stability: state.stability,
    stabilityFast: state.stabilityFast,
    difficulty: state.difficulty,
    dueAt: state.dueAt.toISOString(),
    lastReviewAt: state.lastReviewAt ? state.lastReviewAt.toISOString() : null,
    reps: state.reps,
    lapses: state.lapses,
    scheduledDays: state.scheduledDays,
    learningStep: state.learningStep ?? 0,
    state: STATE_NAME_BY_NUMBER[state.state] ?? "new",
  };
}

function normalizeState(raw: unknown): CardStateFile {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ValidationError("The card schedule is unreadable.");
  }
  const source = raw as Record<string, unknown>;
  if (source.version !== STATE_VERSION) {
    throw new ValidationError("The card schedule has an unsupported version.");
  }
  const cards: Record<string, CardScheduleState> = {};
  if (source.cards && typeof source.cards === "object" && !Array.isArray(source.cards)) {
    for (const [id, value] of Object.entries(
      source.cards as Record<string, unknown>,
    )) {
      if (!id || !value || typeof value !== "object") continue;
      const item = value as Record<string, unknown>;
      const state = stateName(item.state);
      if (
        !state ||
        typeof item.dueAt !== "string" ||
        !isValidDate(item.dueAt) ||
        typeof item.lastReviewAt !== "string" &&
          item.lastReviewAt !== null ||
        typeof item.lastReviewAt === "string" &&
          !isValidDate(item.lastReviewAt)
      ) {
        continue;
      }
      const numeric = ["stability", "stabilityFast", "difficulty", "reps", "lapses", "scheduledDays", "learningStep"] as const;
      if (
        numeric.some((key) => {
          const number = Number(item[key]);
          return !Number.isFinite(number) || number < 0;
        })
      ) {
        continue;
      }
      cards[id] = {
        cardId: typeof item.cardId === "string" && item.cardId ? item.cardId : id,
        stability: Number(item.stability),
        stabilityFast: Number(item.stabilityFast),
        difficulty: Number(item.difficulty),
        dueAt: item.dueAt,
        lastReviewAt:
          typeof item.lastReviewAt === "string" ? item.lastReviewAt : null,
        reps: Number(item.reps),
        lapses: Number(item.lapses),
        scheduledDays: Number(item.scheduledDays),
        learningStep: Number(item.learningStep),
        state,
      };
    }
  }
  return {
    version: STATE_VERSION,
    scheduleVersion: CARD_SCHEDULE_VERSION,
    scheduler: CARD_SCHEDULER,
    cards,
  };
}

async function exists(file: string): Promise<boolean> {
  try {
    await fs.access(file);
    return true;
  } catch {
    return false;
  }
}

export class CardReviewScheduler {
  readonly statePath: string;
  readonly logPath: string;
  readonly legacyStatePath: string;
  private writes: Promise<unknown> = Promise.resolve();
  private schedulerPromise: Promise<Scheduler> | null = null;
  private migrated = false;

  constructor(
    readonly root: string,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.statePath = path.join(root, STATE_FILE);
    this.logPath = path.join(root, LOG_FILE);
    this.legacyStatePath = path.join(root, LEGACY_STATE_FILE);
  }

  async queue(cards: Card[], options: { persist?: boolean } = {}): Promise<CardQueue> {
    return this.enqueue(async () => {
      await this.ensureMigrated();
      const state = await this.sync(cards, options.persist !== false);
      const scheduler = await this.getScheduler();
      const now = this.now();
      const nowMs = now.getTime();
      const items = cards
        .flatMap((card): CardQueueItem[] => {
          const schedule = state.cards[card.id];
          if (!schedule || new Date(schedule.dueAt).getTime() > nowMs) return [];
          return [
            {
              card,
              dueAt: schedule.dueAt,
              state: schedule.state,
              scheduledDays: schedule.scheduledDays,
              learningStep: schedule.learningStep,
              lastReviewedAt: schedule.lastReviewAt,
              previews: this.previewFor(scheduler, schedule, now),
            },
          ];
        })
        .sort(
          (a, b) =>
            a.dueAt.localeCompare(b.dueAt) ||
            a.card.createdAt.localeCompare(b.card.createdAt) ||
            a.card.id.localeCompare(b.card.id),
        );
      const futureDue = cards
        .map((card) => state.cards[card.id]?.dueAt)
        .filter((dueAt): dueAt is string => Boolean(dueAt) && new Date(dueAt).getTime() > nowMs)
        .sort();

      return {
        today: dateKey(now),
        items,
        dueCount: items.length,
        nextDue: futureDue[0] ?? null,
        total: cards.length,
        scheduleVersion: CARD_SCHEDULE_VERSION,
        scheduler: CARD_SCHEDULER,
        retention: CARD_DESIRED_RETENTION,
      };
    });
  }

  async review(
    card: Card,
    grade: CardGrade,
    reviewedAt: Date = this.now(),
  ): Promise<CardReviewResult> {
    if (!CARD_GRADES.includes(grade)) {
      throw new ValidationError("Choose Again, Hard, Good, or Easy.");
    }
    return this.enqueue(async () => {
      await this.ensureMigrated();
      const scheduler = await this.getScheduler();
      const state = await this.readState();
      let schedule = state.cards[card.id];
      if (!schedule) {
        schedule = toSchedule(
          scheduler.newCard({ cardId: card.id, now: reviewedAt }) as SchedulerCard,
        );
      }
      if (new Date(schedule.dueAt).getTime() > reviewedAt.getTime()) {
        throw new CardNotDueError(schedule);
      }

      const result = scheduler.review({
        card: toSchedulerCard(schedule),
        grade: RATING_BY_GRADE[grade],
        now: reviewedAt,
      });
      const updated = toSchedule(result.card);
      await this.writeState({
        ...state,
        cards: { ...state.cards, [card.id]: updated },
      });
      await this.appendLog({
        eventId: crypto.randomUUID(),
        cardId: card.id,
        reviewedAt: reviewedAt.toISOString(),
        grade,
        rating: RATING_BY_GRADE[grade],
        dueBefore: schedule.dueAt,
        dueAfter: updated.dueAt,
        stateBefore: schedule.state,
        stateAfter: updated.state,
        intervalDays: updated.scheduledDays,
        scheduleVersion: CARD_SCHEDULE_VERSION,
        scheduler: CARD_SCHEDULER,
        schedulerPackage: CARD_SCHEDULER_PACKAGE,
        revlog: serializeRevlog(result.revlog),
      });

      return {
        card,
        schedule: updated,
        reviewedAt: reviewedAt.toISOString(),
        grade,
        intervalDays: updated.scheduledDays,
        nextDue: updated.dueAt,
      };
    });
  }

  async remove(cardId: string): Promise<void> {
    return this.enqueue(async () => {
      await this.ensureMigrated();
      const state = await this.readState();
      if (!state.cards[cardId]) return;
      const cards = { ...state.cards };
      delete cards[cardId];
      await this.writeState({ ...state, cards });
    });
  }

  private async ensureMigrated(): Promise<void> {
    if (this.migrated) return;
    await fs.mkdir(this.root, { recursive: true });
    if (await exists(this.statePath)) {
      this.migrated = true;
      return;
    }
    const hasLegacyState = await exists(this.legacyStatePath);
    const hasLegacyLog = await exists(this.logPath);
    if (!hasLegacyState && !hasLegacyLog) {
      this.migrated = true;
      return;
    }

    const stamp = this.now().toISOString().replace(/[:.]/g, "-");
    const archive = path.join(this.root, ".runtime", "card-v1-archive", stamp);
    await fs.mkdir(archive, { recursive: true });
    if (hasLegacyState) {
      await fs.rename(this.legacyStatePath, path.join(archive, LEGACY_STATE_FILE));
    }
    if (hasLegacyLog) {
      await fs.rename(this.logPath, path.join(archive, LOG_FILE));
    }
    await fs.writeFile(
      path.join(archive, "manifest.json"),
      `${JSON.stringify(
        {
          archivedAt: this.now().toISOString(),
          reason: "Replaced the fixed card-v1 ladder with FSRS-7.",
          note: "The old schedule and review log had no grades, so they could not be converted into FSRS memory states.",
          files: [LEGACY_STATE_FILE, LOG_FILE],
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    this.migrated = true;
  }

  private getScheduler(): Promise<Scheduler> {
    if (!this.schedulerPromise) {
      this.schedulerPromise = DefaultScheduler({
        desiredRetention: CARD_DESIRED_RETENTION,
        maximumInterval: CARD_MAX_INTERVAL_DAYS,
        enableFuzz: false,
      }) as Promise<Scheduler>;
    }
    return this.schedulerPromise;
  }

  private previewFor(
    scheduler: Scheduler,
    schedule: CardScheduleState,
    now: Date,
  ): CardGradePreview[] {
    try {
      const previews: CardGradePreview[] = [];
      for (const result of scheduler.preview({
        card: toSchedulerCard(schedule),
        now,
      })) {
        const grade = GRADE_BY_RATING[result.grade];
        if (!grade) continue;
        previews.push({
          grade,
          dueAt: result.card.dueAt.toISOString(),
          intervalDays: result.card.scheduledDays,
        });
      }
      return previews;
    } catch {
      return [];
    }
  }

  private async sync(cards: Card[], persist = true): Promise<CardStateFile> {
    const state = await this.readState();
    const scheduler = await this.getScheduler();
    const now = this.now();
    const existingIds = new Set(cards.map((card) => card.id));
    const next: Record<string, CardScheduleState> = {};
    for (const [id, schedule] of Object.entries(state.cards)) {
      if (existingIds.has(id)) next[id] = schedule;
    }
    let changed = Object.keys(next).length !== Object.keys(state.cards).length;
    for (const card of cards) {
      if (!next[card.id]) {
        next[card.id] = toSchedule(
          scheduler.newCard({ cardId: card.id, now }) as SchedulerCard,
        );
        changed = true;
      }
    }
    const nextState: CardStateFile = {
      version: STATE_VERSION,
      scheduleVersion: CARD_SCHEDULE_VERSION,
      scheduler: CARD_SCHEDULER,
      cards: next,
    };
    if (changed && persist) {
      await this.writeState(nextState);
    }
    return nextState;
  }

  private async readState(): Promise<CardStateFile> {
    let raw: string;
    try {
      raw = await fs.readFile(this.statePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyState();
      throw error;
    }
    try {
      return normalizeState(JSON.parse(raw));
    } catch {
      throw new ValidationError("The card schedule is unreadable.");
    }
  }

  private async writeState(state: CardStateFile): Promise<void> {
    await fs.mkdir(this.root, { recursive: true });
    const temp = `${this.statePath}.${process.pid}.tmp`;
    await fs.writeFile(temp, `${JSON.stringify(state, null, 2)}\n`, "utf8");
    await fs.rename(temp, this.statePath);
  }

  private async appendLog(event: unknown): Promise<void> {
    await fs.mkdir(this.root, { recursive: true });
    await fs.appendFile(this.logPath, `${JSON.stringify(event)}\n`, "utf8");
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const next = this.writes.then(work, work);
    this.writes = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }
}

function serializeRevlog(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([key, item]) => [
      key,
      item instanceof Date && !Number.isNaN(item.getTime())
        ? item.toISOString()
        : item,
    ]),
  );
}
