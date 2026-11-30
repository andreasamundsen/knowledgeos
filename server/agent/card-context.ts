import type { Card } from "../../src/cards";
import { documentTitle, type Doc } from "../../src/data";
import type { HighlightRecord } from "../../src/highlights";

const CONTEXT_LIMIT = 4_000;
const PATH_LIMIT = 12;
const EXISTING_CARD_LIMIT = 80;

function findDoc(docs: Doc[], id: string): Doc | undefined {
  return docs.find((doc) => doc.id === id);
}

function findCard(cards: Card[], id: string): Card | undefined {
  return cards.find((card) => card.id === id);
}

function docLabel(doc: Doc): string {
  return documentTitle(doc, "Untitled");
}

function cardLabel(card: Card): string {
  return card.question.trim() || "Untitled card";
}

/**
 * Build the small amount of parent context needed to interpret an extract.
 *
 * The extract itself remains the source of truth. Parent material is included
 * only to resolve what the extract means, not to let the card generator add
 * claims that the extract does not support.
 */
export function buildExtractCardContext(
  source: Doc,
  docs: Doc[],
  cards: Card[],
  highlights: HighlightRecord[],
): string {
  const parts: string[] = [];
  const path: string[] = [];
  const seen = new Set<string>();
  let cursor = source.parentId;

  while (cursor && !seen.has(cursor) && path.length < PATH_LIMIT) {
    seen.add(cursor);
    const parentDoc = findDoc(docs, cursor);
    const parentCard = parentDoc ? undefined : findCard(cards, cursor);
    if (!parentDoc && !parentCard) break;
    path.unshift(parentDoc ? docLabel(parentDoc) : cardLabel(parentCard!));
    cursor = (parentDoc ?? parentCard)?.parentId;
  }

  if (path.length > 0) parts.push(`Parent path: ${path.join(" > ")}`);

  const parentDoc = source.parentId ? findDoc(docs, source.parentId) : undefined;
  const parentCard = parentDoc
    ? undefined
    : source.parentId
      ? findCard(cards, source.parentId)
      : undefined;

  if (parentDoc?.content.trim()) {
    const highlight = highlights.find(
      (item) => item.parentId === parentDoc.id && item.childId === source.id,
    );
    let excerpt = parentDoc.content.trim();
    if (highlight?.quote) {
      const at = parentDoc.content.indexOf(highlight.quote);
      if (at >= 0) {
        const start = Math.max(0, at - Math.floor(CONTEXT_LIMIT / 2));
        const end = Math.min(
          parentDoc.content.length,
          at + highlight.quote.length + Math.floor(CONTEXT_LIMIT / 2),
        );
        excerpt = parentDoc.content.slice(start, end).trim();
      }
    }
    if (excerpt.length > CONTEXT_LIMIT) excerpt = excerpt.slice(0, CONTEXT_LIMIT).trim();
    if (excerpt) {
      const heading = highlight?.heading?.trim();
      parts.push(
        `Parent context${heading ? ` (${heading})` : ""}:\n${excerpt}`,
      );
    }
  } else if (parentCard) {
    parts.push(`Parent card context:\nQuestion: ${parentCard.question}\nAnswer: ${parentCard.answer}`);
  }

  const existingCards = cards
    .filter((card) => card.parentId === source.id)
    .slice(0, EXISTING_CARD_LIMIT)
    .map((card) => `- ${card.question.trim()}`)
    .filter((line) => line.length > 2);
  if (existingCards.length > 0) {
    parts.push(`Existing cards under this extract (avoid duplicates):\n${existingCards.join("\n")}`);
  }

  return parts.join("\n\n");
}
