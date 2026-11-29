import { useEffect, useRef } from "react";
import {
  findExtractMatch,
  normalizeWithOffsets,
  type SourceExtract,
} from "./extractions";

const HIGHLIGHT_NAME = "knowledge-source-extract";

interface SourceExtractionsProps {
  extracts: SourceExtract[];
  onStaleCountChange?: (count: number) => void;
}

interface TextSegment {
  node: Text;
  start: number;
  end: number;
}

interface EditorText {
  raw: string;
  segments: TextSegment[];
}

function ignoredTextNode(node: Node): boolean {
  const parent = node.parentElement;
  if (!parent) return true;
  return Boolean(
    parent.closest(
      "script, style, .mu-hide, .mu-remove, .mu-front-button-wrapper, .mu-float-wrapper, .mu-format-picker, .mu-toolbar, .mu-table-bar-tools, .mu-image-toolbar, .mu-preview-tools, .mu-quick-insert",
    ),
  );
}

/**
 * Build a plain-text projection of Muya's rendered blocks.
 *
 * Muya owns the contenteditable tree and its inline renderer splits text
 * across spans. We only read text nodes from the block layer; the editor's
 * document model is never changed.
 */
function buildEditorText(root: HTMLElement): EditorText {
  const container = root.querySelector<HTMLElement>(".mu-container") ?? root;
  const segments: TextSegment[] = [];
  let raw = "";
  const blockTags = new Set([
    "P",
    "H1",
    "H2",
    "H3",
    "H4",
    "H5",
    "H6",
    "LI",
    "BLOCKQUOTE",
    "PRE",
    "TR",
    "TD",
    "TH",
    "UL",
    "OL",
    "TABLE",
  ]);

  const appendSeparator = () => {
    if (raw.length > 0 && !raw.endsWith("\n")) raw += "\n";
  };

  const visit = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      if (!ignoredTextNode(node)) {
        const text = node.textContent ?? "";
        if (text) {
          const start = raw.length;
          raw += text;
          segments.push({ node: node as Text, start, end: raw.length });
        }
      }
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const element = node as HTMLElement;
    for (const child of Array.from(element.childNodes)) visit(child);
    if (element.tagName === "BR") appendSeparator();
    else if (blockTags.has(element.tagName) || element === container) appendSeparator();
  };

  visit(container);
  return { raw, segments };
}

function locateStart(segments: TextSegment[], rawOffset: number): { node: Text; offset: number } | null {
  for (const segment of segments) {
    if (rawOffset < segment.end) {
      return {
        node: segment.node,
        offset: Math.max(0, Math.min(segment.end - segment.start, rawOffset - segment.start)),
      };
    }
  }
  const last = segments[segments.length - 1];
  return last ? { node: last.node, offset: last.node.data.length } : null;
}

function locateEnd(segments: TextSegment[], rawOffset: number): { node: Text; offset: number } | null {
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const segment = segments[index];
    if (rawOffset > segment.start) {
      return {
        node: segment.node,
        offset: Math.max(0, Math.min(segment.end - segment.start, rawOffset - segment.start)),
      };
    }
  }
  const first = segments[0];
  return first ? { node: first.node, offset: 0 } : null;
}

function rangeForExtract(
  editorText: EditorText,
  projection: ReturnType<typeof normalizeWithOffsets>,
  extract: SourceExtract,
): Range | null {
  if (!editorText.segments.length) return null;

  const match = findExtractMatch(
    projection.text,
    extract.quote,
    extract.prefix,
    extract.suffix,
  );
  if (!match) return null;

  const rawStart = projection.starts[match.start];
  const rawEnd = projection.ends[match.end - 1];
  if (rawStart === undefined || rawEnd === undefined) return null;

  const start = locateStart(editorText.segments, rawStart);
  const end = locateEnd(editorText.segments, rawEnd);
  if (!start || !end) return null;

  const range = document.createRange();
  try {
    range.setStart(start.node, start.offset);
    range.setEnd(end.node, end.offset);
  } catch {
    return null;
  }
  return range.collapsed ? null : range;
}

function getHighlightRegistry(): {
  set: (name: string, highlight: unknown) => void;
  delete: (name: string) => void;
} | null {
  return (
    (CSS as unknown as {
      highlights?: {
        set: (name: string, highlight: unknown) => void;
        delete: (name: string) => void;
      };
    }).highlights ?? null
  );
}

function makeHighlight(ranges: Range[]): unknown | null {
  const HighlightConstructor = (
    window as unknown as {
      Highlight?: new (...ranges: Range[]) => unknown;
    }
  ).Highlight;
  if (!HighlightConstructor) return null;
  return new HighlightConstructor(...ranges);
}

function applyExtractionState(
  root: HTMLElement,
  extracts: SourceExtract[],
): number {
  const registry = getHighlightRegistry();
  const ranges: Range[] = [];
  let staleCount = 0;
  const editorText = buildEditorText(root);
  const projection = normalizeWithOffsets(editorText.raw);

  for (const extract of extracts) {
    const range = rangeForExtract(editorText, projection, extract);
    if (!range) {
      staleCount += 1;
      continue;
    }

    ranges.push(range);
  }

  if (registry) {
    if (ranges.length > 0) {
      const highlight = makeHighlight(ranges);
      if (highlight) registry.set(HIGHLIGHT_NAME, highlight);
      else registry.delete(HIGHLIGHT_NAME);
    } else {
      registry.delete(HIGHLIGHT_NAME);
    }
  }

  return staleCount;
}

export function SourceExtractions({
  extracts,
  onStaleCountChange,
}: SourceExtractionsProps) {
  const anchorRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const anchor = anchorRef.current;
    if (!anchor) return;
    const container =
      anchor.closest<HTMLElement>(".editor-wrap-rich") ??
      anchor.closest<HTMLElement>(".editor-wrap");
    if (!container) return;

    let disposed = false;
    let editor: HTMLElement | null = null;
    let timer = 0;
    let editorObserver: MutationObserver | null = null;
    let containerObserver: MutationObserver | null = null;
    let resizeObserver: ResizeObserver | null = null;

    const run = () => {
      if (disposed || !editor) return;
      const staleCount = applyExtractionState(editor, extracts);
      onStaleCountChange?.(staleCount);
    };

    const schedule = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(run, 60);
    };

    const attach = (nextEditor: HTMLElement) => {
      if (disposed) return;
      editor = nextEditor;
      editorObserver?.disconnect();
      editorObserver = new MutationObserver(schedule);
      editorObserver.observe(editor, {
        childList: true,
        characterData: true,
        subtree: true,
      });

      resizeObserver?.disconnect();
      resizeObserver = new ResizeObserver(schedule);
      resizeObserver.observe(editor);

      // Let Muya finish its layout before measuring ranges.
      window.requestAnimationFrame(() => window.requestAnimationFrame(run));
    };

    const findEditor = () => {
      if (disposed) return;
      const next = container.querySelector<HTMLElement>(".mu-editor");
      if (!next || (next === editor && next.isConnected)) return;
      attach(next);
    };

    // Muya is lazy-loaded, and its editor can mount after this anchor does.
    // Watch the wrapper instead of assuming the editor is present already.
    containerObserver = new MutationObserver(findEditor);
    containerObserver.observe(container, { childList: true, subtree: true });
    findEditor();

    const onWindowResize = () => schedule();
    window.addEventListener("resize", onWindowResize);

    return () => {
      disposed = true;
      window.clearTimeout(timer);
      editorObserver?.disconnect();
      containerObserver?.disconnect();
      resizeObserver?.disconnect();
      window.removeEventListener("resize", onWindowResize);
      getHighlightRegistry()?.delete(HIGHLIGHT_NAME);
      onStaleCountChange?.(0);
    };
  }, [extracts, onStaleCountChange]);

  return <span ref={anchorRef} hidden aria-hidden="true" data-extract-count={extracts.length} />;
}
