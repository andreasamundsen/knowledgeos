import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type Ref,
} from "react";
import {
  InlineFormatToolbar,
  LinkTools,
  Muya,
  ParagraphFrontButton,
  ParagraphFrontMenu,
  ParagraphQuickInsertMenu,
} from "@muyajs/core";
import "@muyajs/core/lib/core.css";
import "./muya-editor.css";
import { uploadAttachment } from "../api";

Muya.use(InlineFormatToolbar);
Muya.use(ParagraphFrontButton);
Muya.use(ParagraphFrontMenu);
Muya.use(ParagraphQuickInsertMenu);
Muya.use(LinkTools, {
  jumpClick: (link: { href?: string } | null) => {
    if (link?.href && /^https?:\/\//i.test(link.href)) {
      window.open(link.href, "_blank", "noopener,noreferrer");
    }
  },
});

export interface MuyaEditorHandle {
  focus: () => void;
}

interface MuyaEditorProps {
  documentId: string;
  markdown: string;
  onChange: (markdown: string) => void;
  resetToken?: number;
  focusToken?: number;
  onReady?: () => void;
}

interface MuyaContentBlock {
  text: string;
  domNode?: HTMLElement;
  setCursor?: (start: number, end: number, update?: boolean) => void;
  getAncestors?: () => Array<{ blockName?: string }>;
  parent?: { blockName?: string } | null;
}

interface InsertionPoint {
  block: MuyaContentBlock;
  start: number;
  end: number;
}

type ImageStatus = {
  tone: "working" | "error" | "success";
  message: string;
};

const IMAGE_FILE_PATTERN = /\.(?:png|jpe?g|gif|webp)$/i;
const MAX_CLIENT_IMAGE_BYTES = 12 * 1024 * 1024;

function isImageFile(file: File): boolean {
  return file.type.startsWith("image/") || IMAGE_FILE_PATTERN.test(file.name);
}

function imageFiles(data: DataTransfer | null): File[] {
  if (!data) return [];
  const files = Array.from(data.files).filter(isImageFile);
  if (files.length > 0) return files;
  const fromItems: File[] = [];
  for (const item of Array.from(data.items)) {
    if (item.kind !== "file") continue;
    const file = item.getAsFile();
    if (file && isImageFile(file)) fromItems.push(file);
  }
  return fromItems;
}

function hasFileDrag(data: DataTransfer | null): boolean {
  return Boolean(data && Array.from(data.types).includes("Files"));
}

function blockAcceptsImage(block: MuyaContentBlock): boolean {
  const ancestors = block.getAncestors?.() ?? [];
  return ![...ancestors, block.parent]
    .filter(Boolean)
    .some((ancestor) => /code-block|frontmatter|math-block|diagram/.test(ancestor?.blockName ?? ""));
}

function captureSelectionPoint(editor: Muya): InsertionPoint | null {
  const selection = editor.editor.selection.getSelection();
  if (!selection) return null;
  const info = selection as unknown as {
    anchorBlock?: MuyaContentBlock | null;
    focusBlock?: MuyaContentBlock | null;
    anchor?: { offset?: number } | null;
    focus?: { offset?: number } | null;
  };
  if (info.anchorBlock && info.focusBlock && info.anchorBlock !== info.focusBlock) {
    return null;
  }
  const block = info.anchorBlock ?? info.focusBlock;
  if (!block || typeof block.text !== "string") return null;
  const anchor = info.anchor?.offset ?? 0;
  const focus = info.focus?.offset ?? anchor;
  return {
    block,
    start: Math.max(0, Math.min(anchor, focus)),
    end: Math.max(anchor, focus),
  };
}

function captureDropPoint(editor: Muya, event: DragEvent): InsertionPoint | null {
  const caretRangeFromPoint = (
    document as unknown as {
      caretRangeFromPoint?: (x: number, y: number) => Range | null;
    }
  ).caretRangeFromPoint;
  if (caretRangeFromPoint) {
    const range = caretRangeFromPoint.call(document, event.clientX, event.clientY);
    if (range) {
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    }
  }
  return captureSelectionPoint(editor);
}

function insertImageMarkdown(
  editor: Muya,
  point: InsertionPoint,
  markdown: string,
): InsertionPoint | null {
  const block = point.block;
  if (
    !block.domNode ||
    !editor.domNode.contains(block.domNode) ||
    typeof block.text !== "string" ||
    !blockAcceptsImage(block)
  ) {
    return null;
  }
  const length = block.text.length;
  const start = Math.max(0, Math.min(point.start, length));
  const end = Math.max(start, Math.min(point.end, length));
  block.text = `${block.text.slice(0, start)}${markdown}${block.text.slice(end)}`;
  const cursor = start + markdown.length;
  block.setCursor?.(cursor, cursor, true);
  return { block, start: cursor, end: cursor };
}

function imageAlt(file: File): string {
  const name = file.name.replace(/\.[^.]+$/, "").replace(/[[\]\r\n]/g, " ").trim();
  return name || "Image";
}

const MARKDOWN_IMAGE_SOURCE = /!\[[^\]]*\]\(\s*([^)\s]+)(?:\s+["'][^"']*["'])?\s*\)/g;

/**
 * Muya treats a relative image path as a local file URL (`file://...`), which
 * Chromium refuses inside the app. Keep the Markdown portable and map each
 * collection-relative source to the app's scoped attachment URL for rendering.
 */
function registerImageSources(editor: Muya, markdown: string): void {
  const renderer = editor.editor.inlineRenderer.renderer;
  for (const match of markdown.matchAll(MARKDOWN_IMAGE_SOURCE)) {
    const source = match[1];
    if (!source || /^(?:https?:|data:|file:)/i.test(source)) continue;
    if (!/\.(?:png|jpe?g|gif|webp)(?:[?#].*)?$/i.test(source)) continue;
    try {
      const key = `file://${source}`;
      const displayUrl = new URL(source, window.location.href).href;
      renderer.urlMap.set(key, displayUrl);
      renderer.loadImageMap.set(key, {
        id: `attachment-${source.replace(/[^a-z0-9]/gi, "-")}`,
        isSuccess: true,
        url: displayUrl,
      });
    } catch {
      /* Ignore malformed image sources; the editor can show its own failure. */
    }
  }
}

const MuyaEditor = forwardRef<MuyaEditorHandle, MuyaEditorProps>(function MuyaEditor(
  { documentId, markdown, onChange, resetToken = 0, focusToken = 0, onReady },
  ref: Ref<MuyaEditorHandle>,
) {
  const containerRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<Muya | null>(null);
  const onChangeRef = useRef(onChange);
  const onReadyRef = useRef(onReady);
  const initialMarkdownRef = useRef(markdown);
  const lastMarkdownRef = useRef("");
  const suppressChangeRef = useRef(false);
  const lastResetRef = useRef(resetToken);
  const lastFocusRef = useRef(focusToken);
  const pendingFocusRef = useRef(false);
  const pendingMarkdownRef = useRef<string | null>(null);
  const imageStatusTimerRef = useRef<number | null>(null);
  const [imageStatus, setImageStatus] = useState<ImageStatus | null>(null);

  const showImageStatus = (status: ImageStatus | null) => {
    if (imageStatusTimerRef.current !== null) {
      window.clearTimeout(imageStatusTimerRef.current);
      imageStatusTimerRef.current = null;
    }
    setImageStatus(status);
    if (status && status.tone !== "working") {
      imageStatusTimerRef.current = window.setTimeout(() => {
        setImageStatus(null);
        imageStatusTimerRef.current = null;
      }, 3500);
    }
  };

  useEffect(() => {
    return () => {
      if (imageStatusTimerRef.current !== null) {
        window.clearTimeout(imageStatusTimerRef.current);
      }
    };
  }, []);

  onChangeRef.current = onChange;
  onReadyRef.current = onReady;

  useImperativeHandle(ref, () => ({
    focus: () => editorRef.current?.focus(),
  }), []);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let editor: Muya | null = null;
    let cancelled = false;
    let emitChange: (() => void) | null = null;
    let shortcutHandler: ((event: KeyboardEvent) => void) | null = null;
    let beforeInputHandler: ((event: InputEvent) => void) | null = null;
    let dragOverHandler: ((event: DragEvent) => void) | null = null;
    let dropHandler: ((event: DragEvent) => void) | null = null;
    let pasteHandler: ((event: ClipboardEvent) => void) | null = null;

    // Muya replaces its mount node with an editable div. Mount it into a
    // child that React does not own, so React never tries to reconcile
    // Muya's contenteditable tree.
    const host = document.createElement("div");
    host.setAttribute("aria-label", "Rich document editor");
    container.appendChild(host);

    // Defer creation one tick so React StrictMode's double-invoked effect
    // does not initialize Muya twice against the same container.
    const timer = window.setTimeout(() => {
      if (cancelled) return;

      editor = new Muya(host, {
        markdown: initialMarkdownRef.current,
        fontSize: 17.5,
        lineHeight: 1.78,
        frontMatter: false,
        footnote: true,
        math: true,
        spellcheckEnabled: true,
      });

      registerImageSources(editor, initialMarkdownRef.current);

      emitChange = () => {
        if (suppressChangeRef.current || !editor) return;
        const next = editor.getMarkdown();
        if (next === lastMarkdownRef.current) return;
        registerImageSources(editor, next);
        lastMarkdownRef.current = next;
        onChangeRef.current(next);
      };

      editor.on("json-change", emitChange);
      editor.on("blur", emitChange);
      lastMarkdownRef.current = editor.getMarkdown();
      editor.init();
      editorRef.current = editor;

      // Muya keeps its own JSON history, but @muyajs/core 0.2.0 does not bind
      // undo/redo keys. Chromium's native contenteditable undo only rewinds the
      // last DOM character and leaves Muya's document model out of sync, so use
      // Muya's history instead. Keep the existing formatting-shortcut forwarding
      // for the Windows key normalization below.
      shortcutHandler = (event: KeyboardEvent) => {
        if (!event.isTrusted || event.isComposing) return;
        if (!event.ctrlKey && !event.metaKey) return;
        if (event.altKey) return;
        const key = event.key.toLowerCase();
        const target = event.target;
        if (target instanceof HTMLElement && target.closest("input, textarea")) return;

        if (key === "z") {
          event.preventDefault();
          event.stopPropagation();
          if (event.shiftKey) editor?.redo();
          else editor?.undo();
          return;
        }
        if (key === "y" && !event.shiftKey) {
          event.preventDefault();
          event.stopPropagation();
          editor?.redo();
          return;
        }

        if (event.shiftKey) return;
        if (!["b", "i", "u", "d", "e", "l"].includes(key)) return;
        const selection = window.getSelection();
        if (!selection || selection.isCollapsed) return;
        event.preventDefault();
        event.stopPropagation();
        editor?.domNode.dispatchEvent(
          new KeyboardEvent("keydown", {
            key,
            code: event.code,
            ctrlKey: event.ctrlKey,
            metaKey: event.metaKey,
            bubbles: true,
            cancelable: true,
          }),
        );
      };
      editor.domNode.addEventListener("keydown", shortcutHandler, true);
      beforeInputHandler = (event: InputEvent) => {
        if (event.target instanceof HTMLElement && event.target.closest("input, textarea")) return;
        if (event.inputType !== "historyUndo" && event.inputType !== "historyRedo") return;
        event.preventDefault();
        event.stopPropagation();
        if (event.inputType === "historyUndo") editor?.undo();
        else editor?.redo();
      };
      editor.domNode.addEventListener("beforeinput", beforeInputHandler, true);

      const addImageFiles = async (
        files: File[],
        getPoint: () => InsertionPoint | null,
      ) => {
        if (!editor || cancelled) return;
        if (files.some((file) => file.size > MAX_CLIENT_IMAGE_BYTES)) {
          showImageStatus({ tone: "error", message: "Images are limited to 12 MB." });
          return;
        }
        showImageStatus({
          tone: "working",
          message: files.length === 1 ? "Adding image…" : `Adding ${files.length} images…`,
        });
        let point = getPoint();
        for (const file of files) {
          if (cancelled || !editor) return;
          try {
            const path = await uploadAttachment(file);
            if (cancelled || !editor) return;
            const markdown = `![${imageAlt(file)}](${path})`;
            registerImageSources(editor, markdown);
            const target = point ?? captureSelectionPoint(editor);
            if (!target) {
              const base = editor.getMarkdown().trimEnd();
              const next = `${base}${base ? "\n\n" : ""}${markdown}\n`;
              registerImageSources(editor, next);
              editor.setContent(next, true);
              const result = editor.getMarkdown();
              lastMarkdownRef.current = result;
              onChangeRef.current(result);
              point = null;
              continue;
            }
            if (!blockAcceptsImage(target.block)) {
              showImageStatus({
                tone: "error",
                message: "Images cannot be inserted inside this block.",
              });
              return;
            }
            const nextPoint = insertImageMarkdown(editor, target, markdown);
            if (nextPoint) {
              point = nextPoint;
            } else {
              const base = editor.getMarkdown().trimEnd();
              const next = `${base}${base ? "\n\n" : ""}${markdown}\n`;
              registerImageSources(editor, next);
              editor.setContent(next, true);
              const result = editor.getMarkdown();
              lastMarkdownRef.current = result;
              onChangeRef.current(result);
              point = null;
            }
          } catch (error) {
            showImageStatus({
              tone: "error",
              message: error instanceof Error ? error.message : "Could not add the image.",
            });
            return;
          }
        }
        if (!cancelled) {
          showImageStatus({
            tone: "success",
            message: files.length === 1 ? "Image added." : `${files.length} images added.`,
          });
        }
      };

      dragOverHandler = (event: DragEvent) => {
        if (!hasFileDrag(event.dataTransfer)) return;
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
      };
      dropHandler = (event: DragEvent) => {
        if (!editor) return;
        const files = imageFiles(event.dataTransfer);
        if (files.length === 0) {
          if (hasFileDrag(event.dataTransfer)) {
            event.preventDefault();
            event.stopPropagation();
            showImageStatus({
              tone: "error",
              message: "Only PNG, JPEG, GIF, and WebP images can be added.",
            });
          }
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        const point = captureDropPoint(editor, event);
        void addImageFiles(files, () => point);
      };
      pasteHandler = (event: ClipboardEvent) => {
        if (!editor) return;
        const files = imageFiles(event.clipboardData);
        if (files.length === 0) return;
        event.preventDefault();
        event.stopPropagation();
        void addImageFiles(files, () => captureSelectionPoint(editor!));
      };
      editor.domNode.addEventListener("dragover", dragOverHandler);
      editor.domNode.addEventListener("drop", dropHandler);
      editor.domNode.addEventListener("paste", pasteHandler);

      if (pendingMarkdownRef.current !== null) {
        const pending = pendingMarkdownRef.current;
        pendingMarkdownRef.current = null;
        suppressChangeRef.current = true;
        registerImageSources(editor, pending);
        editor.setContent(pending);
        lastMarkdownRef.current = editor.getMarkdown();
        suppressChangeRef.current = false;
      }
      if (pendingFocusRef.current) {
        pendingFocusRef.current = false;
        editor.focus();
      }
      onReadyRef.current?.();
    }, 0);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      if (editor) {
        if (emitChange) {
          editor.off("json-change", emitChange);
          editor.off("blur", emitChange);
        }
        if (shortcutHandler) editor.domNode.removeEventListener("keydown", shortcutHandler, true);
        if (beforeInputHandler) editor.domNode.removeEventListener("beforeinput", beforeInputHandler, true);
        if (dragOverHandler) editor.domNode.removeEventListener("dragover", dragOverHandler);
        if (dropHandler) editor.domNode.removeEventListener("drop", dropHandler);
        if (pasteHandler) editor.domNode.removeEventListener("paste", pasteHandler);
        editor.destroy();
        if (editorRef.current === editor) editorRef.current = null;
      } else {
        host.remove();
      }
    };
  }, []);

  useEffect(() => {
    if (resetToken === lastResetRef.current) return;
    lastResetRef.current = resetToken;
    const editor = editorRef.current;
    if (!editor) {
      pendingMarkdownRef.current = markdown;
      return;
    }
    suppressChangeRef.current = true;
    registerImageSources(editor, markdown);
    editor.setContent(markdown);
    lastMarkdownRef.current = editor.getMarkdown();
    suppressChangeRef.current = false;
  }, [markdown, resetToken]);

  useEffect(() => {
    if (focusToken === lastFocusRef.current) return;
    lastFocusRef.current = focusToken;
    if (editorRef.current) editorRef.current.focus();
    else pendingFocusRef.current = true;
  }, [focusToken]);

  return (
    <>
      <div
        ref={containerRef}
        className="muya-shell"
        data-document-id={documentId}
        aria-label="Rich document editor"
      />
      {imageStatus && (
        <div
          className={`editor-image-status is-${imageStatus.tone}`}
          role="status"
          aria-live="polite"
        >
          {imageStatus.message}
        </div>
      )}
    </>
  );
});

export default MuyaEditor;
