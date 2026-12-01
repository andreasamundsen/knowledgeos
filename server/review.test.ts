import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Doc } from "../src/data";
import { ReviewScheduler } from "./review";

const roots: string[] = [];

async function makeScheduler(now: () => Date): Promise<ReviewScheduler> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "knowledge-review-"));
  roots.push(root);
  return new ReviewScheduler(root, now);
}

function makeDoc(id: string, content: string, createdAt = "2026-11-01T00:00:00.000Z"): Doc {
  return {
    id,
    title: id,
    kind: "Topic",
    content,
    createdAt,
    updatedAt: createdAt,
  };
}

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })),
  );
});

describe("ReviewScheduler", () => {
  it("enrolls every non-empty document as an independent topic", async () => {
    let now = new Date(2026, 10, 24, 10, 0, 0);
    const scheduler = await makeScheduler(() => now);
    const source = makeDoc("doc_source", "A source article.", "2026-11-01T00:00:00.000Z");
    const child = makeDoc("doc_child", "An extracted sentence.", "2026-11-02T00:00:00.000Z");
    const empty = makeDoc("doc_empty", "  \n");

    const queue = await scheduler.queue([source, child, empty]);

    expect(queue.today).toBe("2026-11-24");
    expect(queue.dueCount).toBe(2);
    expect(queue.items.map((item) => item.document.id)).toEqual([
      "doc_source",
      "doc_child",
    ]);
    expect(queue.items.every((item) => item.due === "2026-11-24")).toBe(true);
    expect(queue.items.every((item) => item.stage === 0)).toBe(true);
    expect(queue.nextDue).toBeNull();
  });

  it("excludes processed documents from enrollment, due counts, and the queue", async () => {
    const scheduler = await makeScheduler(() => new Date(2026, 10, 24, 10, 0, 0));
    const ready = makeDoc("doc_ready", "Still learning this.");
    const processed = {
      ...makeDoc("doc_processed", "Already processed."),
      processed: true,
    };

    const queue = await scheduler.queue([ready, processed]);

    expect(queue.dueCount).toBe(1);
    expect(queue.items.map((item) => item.document.id)).toEqual(["doc_ready"]);
    const state = JSON.parse(await fs.readFile(scheduler.statePath, "utf8")) as {
      topics: Record<string, unknown>;
    };
    expect(state.topics.doc_processed).toBeUndefined();
    await expect(scheduler.open(processed)).rejects.toThrow(/processed/);
  });

  it("preserves the previous schedule when a processed document is returned to review", async () => {
    let now = new Date(2026, 10, 24, 10, 0, 0);
    const scheduler = await makeScheduler(() => now);
    const topic = makeDoc("doc_resume", "A topic with review history.");

    await scheduler.queue([topic]);
    await scheduler.open(topic);
    const paused = { ...topic, processed: true };
    const hidden = await scheduler.queue([paused]);
    expect(hidden.dueCount).toBe(0);
    expect(hidden.nextDue).toBeNull();

    now = new Date(2026, 10, 26, 10, 0, 0);
    const resumed = await scheduler.queue([topic]);
    expect(resumed.dueCount).toBe(1);
    const opened = await scheduler.open(topic);
    expect(opened.schedule.stage).toBe(2);
    expect(opened.nextDue).toBe("2026-11-29");
  });

  it("can read a queue without enrolling documents", async () => {
    const scheduler = await makeScheduler(() => new Date(2026, 10, 24, 10, 0, 0));
    const topic = makeDoc("doc_readonly", "A read-only queue read.");

    const queue = await scheduler.queue([topic], { persist: false });

    expect(queue.dueCount).toBe(1);
    await expect(fs.access(scheduler.statePath)).rejects.toThrow();
  });

  it("advances on open with the same fixed ladder and does not advance twice in one day", async () => {
    let now = new Date(2026, 10, 24, 10, 0, 0);
    const scheduler = await makeScheduler(() => now);
    const topic = makeDoc("doc_topic", "A topic to review.");

    await scheduler.queue([topic]);

    const first = await scheduler.open(topic);
    expect(first.advanced).toBe(true);
    expect(first.intervalDays).toBe(1);
    expect(first.nextDue).toBe("2026-11-25");
    expect(first.schedule.stage).toBe(1);

    const duplicate = await scheduler.open(topic);
    expect(duplicate.advanced).toBe(false);
    expect(duplicate.nextDue).toBe("2026-11-25");
    expect(duplicate.schedule.stage).toBe(1);

    now = new Date(2026, 10, 25, 9, 0, 0);
    const second = await scheduler.open(topic);
    expect(second.advanced).toBe(true);
    expect(second.intervalDays).toBe(3);
    expect(second.nextDue).toBe("2026-11-28");
    expect(second.schedule.stage).toBe(2);

    const log = await fs.readFile(scheduler.logPath, "utf8");
    const events = log
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { topicId: string; stageBefore: number });
    expect(events).toHaveLength(2);
    expect(events.every((event) => event.topicId === "doc_topic")).toBe(true);
    expect(events.map((event) => event.stageBefore)).toEqual([0, 1]);
  });

  it("keeps an extract scheduled when its source is deleted", async () => {
    const scheduler = await makeScheduler(() => new Date(2026, 10, 24, 10, 0, 0));
    const source = makeDoc("doc_source", "Parent article.");
    const child = makeDoc("doc_child", "Independent extract.");

    await scheduler.queue([source, child]);
    const afterDelete = await scheduler.queue([child]);

    expect(afterDelete.items.map((item) => item.document.id)).toEqual(["doc_child"]);
    expect(afterDelete.items[0].stage).toBe(0);
    const state = JSON.parse(await fs.readFile(scheduler.statePath, "utf8")) as {
      topics: Record<string, unknown>;
    };
    expect(state.topics.doc_child).toBeDefined();
    expect(state.topics.doc_source).toBeUndefined();
  });

  it("enrolls an empty document only after it has content", async () => {
    const scheduler = await makeScheduler(() => new Date(2026, 10, 24, 10, 0, 0));
    const document = makeDoc("doc_note", "");

    expect((await scheduler.queue([document])).dueCount).toBe(0);

    document.content = "Now there is something to read.";
    expect((await scheduler.queue([document])).dueCount).toBe(1);
  });

  it("uses the same intervals for different topics and caps the final stage", async () => {
    let now = new Date(2026, 10, 24, 10, 0, 0);
    const scheduler = await makeScheduler(() => now);
    const first = makeDoc("doc_first", "First topic.");
    const second = makeDoc("doc_second", "Second topic.");
    await scheduler.queue([first, second]);

    const firstOpen = await scheduler.open(first);
    const secondOpen = await scheduler.open(second);
    expect(firstOpen.intervalDays).toBe(secondOpen.intervalDays);
    expect(firstOpen.nextDue).toBe(secondOpen.nextDue);

    for (let index = 0; index < 10; index += 1) {
      now = new Date(2026, 11, 1 + index * 400, 10, 0, 0);
      await scheduler.open(first);
    }
    const state = JSON.parse(await fs.readFile(scheduler.statePath, "utf8")) as {
      topics: Record<string, { stage: number; due: string }>;
    };
    expect(state.topics.doc_first.stage).toBe(8);
  });
});
