import type { Citation } from "./data";

const CITATION_GROUP = /\[([0-9][0-9,\s–-]*)\]/g;
const RANGE = /^(\d+)\s*[–-]\s*(\d+)$/;
const RANGE_LIMIT = 100;

/**
 * Return only the citations the answer actually references with an inline
 * number such as [1]. Search tools register every result they return, so the
 * unfiltered registry would show unrelated material after an answer that used
 * only one passage.
 */
export function citedCitations(
  answer: string,
  citations: Citation[] | undefined,
): Citation[] {
  if (!answer || !citations?.length) return [];

  const used = new Set<number>();
  for (const match of answer.matchAll(CITATION_GROUP)) {
    for (const part of match[1].split(",")) {
      const value = part.trim();
      const range = value.match(RANGE);
      if (range) {
        const start = Number(range[1]);
        const end = Number(range[2]);
        if (end >= start && end - start <= RANGE_LIMIT) {
          for (let index = start; index <= end; index += 1) used.add(index);
        }
        continue;
      }
      if (/^\d+$/.test(value)) used.add(Number(value));
    }
  }

  if (used.size === 0) return [];
  return citations.filter(
    (citation): citation is Citation & { index: number } =>
      typeof citation.index === "number" && used.has(citation.index),
  );
}
