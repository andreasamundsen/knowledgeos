/**
 * Parent-owned extraction highlights.
 *
 * The Markdown bundle stays clean: selectors live in `highlights.jsonl`, not
 * in child frontmatter. `parentId` on the child remains navigation only.
 */
export interface HighlightDraft {
  parentId: string;
  childId: string;
  quote: string;
  prefix?: string;
  suffix?: string;
  heading?: string;
  parentRevision?: string;
}

export interface HighlightRecord extends HighlightDraft {
  id: string;
  createdAt: string;
}
