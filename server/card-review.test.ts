import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CardNotDueError, CardReviewScheduler } from "./card-review";
import type { Card } from "../src/cards";

let root: string;
let scheduler: CardReviewScheduler;
const now = new Date("2026-11-27T12:00:00.000Z");

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "knowledge-card-review-"));
  scheduler = new CardReviewScheduler(root, () => now);
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

function card(id: string): Card {
  return {
    id,
    question: `Question ${id}?`,
    answer: "Answer.",
    sourceId: "doc_source",
    sourceLabel: "Source",
    sourceRevision: "rev_1",
    sourceQuote: "A passage.",
    createdAt: "2026-11-27T00:00:00.000Z",
    revision: `rev_${id}`,
  };
}

describe("CardReviewScheduler", () => {
  it("enrolls new cards in FSRS-7 with four grade previews", async () => {
    const queue = await scheduler.queue([card("card_one")]);

    expect(queue.total).toBe(1);
    expect(queue.dueCount).toBe(1);
    expect(queue.scheduleVersion).toBe("fsrs-7");
    expect(queue.scheduler).toBe("FSRS-7");
    expect(queue.retention).toBe(0.9);
    expect(queue.items[0].dueAt).toBe(now.toISOString());
    expect(queue.items[0].previews.map((preview) => preview.grade)).toEqual([
      "again",
      "hard",
      "good",
      "easy",
    ]);
    expect(queue.items[0].previews[0].intervalDays).toBeLessThan(
      queue.items[0].previews[3].intervalDays,
    );
  });

  it("only schedules after a grade and records the actual rating", async () => {
    await scheduler.queue([card("card_one")]);

    const result = await scheduler.review(card("card_one"), "good");

    expect(result.grade).toBe("good");
    expect(result.schedule.state).toBe("review");
    expect(result.intervalDays).toBeGreaterThan(1);
    expect(new Date(result.nextDue).getTime()).toBeGreaterThan(now.getTime());

    const after = await scheduler.queue([card("card_one")]);
    expect(after.dueCount).toBe(0);
    expect(after.nextDue).toBe(result.nextDue);

    const log = await fs.readFile(path.join(root, "card-reviews.jsonl"), "utf8");
    expect(log).toContain('"rating":3');
    expect(log).toContain('"grade":"good"');
    expect(log).toContain('"scheduleVersion":"fsrs-7"');
  });

  it("keeps Again in learning and rejects a review before it is due", async () => {
    await scheduler.queue([card("card_again")]);
    const failed = await scheduler.review(card("card_again"), "again");

    expect(failed.schedule.state).toBe("learning");
    expect(new Date(failed.nextDue).getTime()).toBeGreaterThan(now.getTime());
    await expect(scheduler.review(card("card_again"), "good")).rejects.toBeInstanceOf(
      CardNotDueError,
    );
  });

  it("archives the old fixed ladder and starts cards as new FSRS cards", async () => {
    await fs.writeFile(
      path.join(root, "card-review-state.json"),
      `${JSON.stringify({
        version: 1,
        scheduleVersion: "card-v1",
        intervals: [1, 3, 7],
        cards: {
          old: { due: "2026-11-27", stage: 2, enrolledAt: now.toISOString() },
        },
      })}\n`,
    );
    await fs.writeFile(
      path.join(root, "card-reviews.jsonl"),
      `${JSON.stringify({ cardId: "old", stageAfter: 2 })}\n`,
    );

    const queue = await scheduler.queue([card("card_one")]);
    expect(queue.dueCount).toBe(1);

    const archiveRoot = path.join(root, ".runtime", "card-v1-archive");
    const archives = await fs.readdir(archiveRoot);
    expect(archives).toHaveLength(1);
    const archived = path.join(archiveRoot, archives[0]);
    expect(await fs.readdir(archived)).toEqual(
      expect.arrayContaining(["card-review-state.json", "card-reviews.jsonl", "manifest.json"]),
    );
    expect(await fs.readFile(path.join(root, "card-schedule.json"), "utf8")).toContain(
      '"scheduleVersion": "fsrs-7"',
    );
    await expect(
      fs.access(path.join(root, "card-review-state.json")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("removes a deleted card from the schedule", async () => {
    await scheduler.queue([card("card_one")]);
    await scheduler.remove("card_one");

    const schedule = JSON.parse(
      await fs.readFile(path.join(root, "card-schedule.json"), "utf8"),
    ) as { cards: Record<string, unknown> };
    expect(schedule.cards.card_one).toBeUndefined();
  });
});
