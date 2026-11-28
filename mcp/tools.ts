import { buildDocumentTree, type Doc } from "../src/data";
import type { ReviewQueue } from "../src/review";

export interface DocumentSummary {
  id: string;
  title: string;
  kind: Doc["kind"];
  updatedAt: string;
  createdAt: string;
  sourceId: string | null;
  contentChars: number;
}

export interface DocumentTreeSummary {
  id: string;
  title: string;
  kind: Doc["kind"];
  depth: number;
  parentId: string | null;
}

export function summarizeDocument(doc: Doc): DocumentSummary {
  return {
    id: doc.id,
    title: doc.title,
    kind: doc.kind,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
    sourceId: doc.source?.id ?? null,
    contentChars: doc.content.length,
  };
}

export function summarizeDocuments(docs: Doc[]): DocumentSummary[] {
  return docs.map(summarizeDocument);
}

export function summarizeDocumentTree(docs: Doc[]): DocumentTreeSummary[] {
  return buildDocumentTree(docs).map(({ doc, depth }) => ({
    id: doc.id,
    title: doc.title,
    kind: doc.kind,
    depth,
    parentId: doc.parentId ?? doc.source?.id ?? null,
  }));
}

export function summarizeReviewQueue(queue: ReviewQueue) {
  return {
    today: queue.today,
    dueCount: queue.dueCount,
    nextDue: queue.nextDue,
    intervals: queue.intervals,
    scheduleVersion: queue.scheduleVersion,
    items: queue.items.map((item) => ({
      ...summarizeDocument(item.document),
      due: item.due,
      stage: item.stage,
      lastReviewedAt: item.lastReviewedAt,
    })),
  };
}
