import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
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

      emitChange = () => {
        if (suppressChangeRef.current || !editor) return;
        const next = editor.getMarkdown();
        if (next === lastMarkdownRef.current) return;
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

      if (pendingMarkdownRef.current !== null) {
        const pending = pendingMarkdownRef.current;
        pendingMarkdownRef.current = null;
        suppressChangeRef.current = true;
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
    <div
      ref={containerRef}
      className="muya-shell"
      data-document-id={documentId}
      aria-label="Rich document editor"
    />
  );
});

export default MuyaEditor;
