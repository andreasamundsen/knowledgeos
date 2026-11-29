import { documentTitle, firstParagraph, type Doc } from "./data";
import type { HighlightRecord } from "./highlights";

export interface SourceExtract {
  id: string;
  label: string;
  quote: string;
  prefix: string;
  suffix: string;
  heading?: string;
  sourceRevision?: string;
  revisionChanged: boolean;
}

export interface NormalizedProjection {
  text: string;
  /** Raw offsets for the first character of each normalized character. */
  starts: number[];
  /** Exclusive raw end offsets for each normalized character. */
  ends: number[];
}

export interface TextMatch {
  /** Inclusive normalized-text start. */
  start: number;
  /** Exclusive normalized-text end. */
  end: number;
}

/** Normalize extracted/source text without changing how much text it covers. */
export function normalizeQuote(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * Collapse whitespace while keeping a map back to raw text offsets.
 *
 * Extracted quotes are stored with collapsed whitespace, while the rendered
 * editor contains line breaks and inline elements. The projection lets us
 * find the quote against normalized text, then turn the result back into a
 * DOM Range.
 */
export function normalizeWithOffsets(raw: string): NormalizedProjection {
  let text = "";
  const starts: number[] = [];
  const ends: number[] = [];
  let pendingSpaceStart = -1;

  for (let index = 0; index < raw.length; index += 1) {
    const character = raw[index];
    if (/\s/.test(character)) {
      if (text.length > 0 && pendingSpaceStart < 0) pendingSpaceStart = index;
      continue;
    }
    if (pendingSpaceStart >= 0) {
      text += " ";
      starts.push(pendingSpaceStart);
      ends.push(index);
      pendingSpaceStart = -1;
    }
    text += character;
    starts.push(index);
    ends.push(index + 1);
  }

  return { text, starts, ends };
}

/**
 * Find the one safe occurrence of a quote.
 *
 * A repeated quote is ambiguous unless its stored prefix/suffix identifies
 * exactly one occurrence. Returning null is intentional: a stale extraction
 * must not cause a false highlight.
 */
export function findExtractMatch(
  text: string,
  quote: string,
  prefix = "",
  suffix = "",
): TextMatch | null {
  const haystack = normalizeQuote(text);
  const needle = normalizeQuote(quote);
  if (!needle) return null;

  const positions: number[] = [];
  let cursor = 0;
  while (cursor <= haystack.length - needle.length) {
    const found = haystack.indexOf(needle, cursor);
    if (found < 0) break;
    positions.push(found);
    cursor = found + Math.max(1, needle.length);
  }

  if (positions.length === 0) return null;
  if (positions.length === 1) {
    return { start: positions[0], end: positions[0] + needle.length };
  }

  const normalizedPrefix = normalizeQuote(prefix);
  const normalizedSuffix = normalizeQuote(suffix);
  const contextual = positions.filter((position) => {
    if (normalizedPrefix) {
      const before = normalizeQuote(
        haystack.slice(Math.max(0, position - normalizedPrefix.length - 8), position),
      );
      if (!before.endsWith(normalizedPrefix)) return false;
    }
    if (normalizedSuffix) {
      const afterStart = position + needle.length;
      const after = normalizeQuote(
        haystack.slice(afterStart, afterStart + normalizedSuffix.length + 8),
      );
      if (!after.startsWith(normalizedSuffix)) return false;
    }
    return true;
  });

  if (contextual.length !== 1) return null;
  return { start: contextual[0], end: contextual[0] + needle.length };
}

/** Child extracts belonging to the active document. */
export function collectSourceExtracts(
  docs: Doc[],
  sourceId: string | undefined,
  sourceRevision?: string,
  highlights: readonly HighlightRecord[] = [],
): SourceExtract[] {
  if (!sourceId) return [];

  const docsById = new Map(docs.map((doc) => [doc.id, doc]));
  const parentHighlights = new Map(
    highlights
      .filter((highlight) => highlight.parentId === sourceId)
      .map((highlight) => [highlight.childId, highlight]),
  );
  const extracts: SourceExtract[] = [];

  const fromHighlight = (highlight: HighlightRecord): SourceExtract | null => {
    const quote = highlight.quote.trim();
    if (!quote) return null;
    const child = docsById.get(highlight.childId);
    return {
      id: highlight.childId,
      label: child ? documentTitle(child, "Extract") : "Extract",
      quote,
      prefix: highlight.prefix ?? "",
      suffix: highlight.suffix ?? "",
      heading: highlight.heading,
      sourceRevision: highlight.parentRevision,
      revisionChanged: Boolean(
        sourceRevision &&
          highlight.parentRevision &&
          highlight.parentRevision !== sourceRevision,
      ),
    };
  };

  for (const doc of docs) {
    if (doc.id === sourceId) continue;
    const highlight = parentHighlights.get(doc.id);
    if (highlight) {
      const extract = fromHighlight(highlight);
      if (extract) extracts.push(extract);
      parentHighlights.delete(doc.id);
      continue;
    }
    if (doc.source?.id !== sourceId) continue;

    const selector = doc.source.selector;
    const quote = (selector?.quote ?? firstParagraph(doc.content)).trim();
    if (!quote) continue;
    extracts.push({
      id: doc.id,
      label: documentTitle(doc, "Extract"),
      quote,
      prefix: selector?.prefix ?? "",
      suffix: selector?.suffix ?? "",
      heading: selector?.heading,
      sourceRevision: doc.source.revision,
      revisionChanged: Boolean(
        sourceRevision &&
          doc.source.revision &&
          doc.source.revision !== sourceRevision,
      ),
    });
  }

  // A highlight whose child is missing (for example after an external file
  // deletion) remains a stale marker rather than silently disappearing.
  for (const highlight of parentHighlights.values()) {
    const extract = fromHighlight(highlight);
    if (extract) extracts.push(extract);
  }

  return extracts;
}
