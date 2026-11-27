import { documentLabel, firstParagraph, type Doc } from "./data";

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

/** Child documents whose source is the active document. */
export function collectSourceExtracts(
  docs: Doc[],
  sourceId: string | undefined,
  sourceRevision?: string,
): SourceExtract[] {
  if (!sourceId) return [];
  return docs
    .filter((doc) => doc.id !== sourceId && doc.source?.id === sourceId)
    .map((doc) => {
      const selector = doc.source?.selector;
      const quote = (selector?.quote ?? firstParagraph(doc.content)).trim();
      return {
        id: doc.id,
        label: documentLabel(doc.content, "Extract"),
        quote,
        prefix: selector?.prefix ?? "",
        suffix: selector?.suffix ?? "",
        heading: selector?.heading,
        sourceRevision: doc.source?.revision,
        revisionChanged: Boolean(
          sourceRevision &&
            doc.source?.revision &&
            doc.source.revision !== sourceRevision,
        ),
      };
    })
    .filter((extract) => extract.quote.length > 0);
}
