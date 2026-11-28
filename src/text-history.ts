import { useEffect } from "react";

const GROUP_WINDOW_MS = 800;
const MAX_STEPS = 50;
const TEXT_INPUT_TYPES = new Set(["text", "search", "url", "email", "tel"]);

interface Snapshot {
  value: string;
  start: number | null;
  end: number | null;
}

interface History {
  undo: Snapshot[];
  redo: Snapshot[];
  before: Snapshot | null;
  lastInputAt: number;
  restoring: boolean;
}

type TextField = HTMLInputElement | HTMLTextAreaElement;

function textFieldFor(target: EventTarget | null): TextField | null {
  if (target instanceof HTMLTextAreaElement) return target;
  if (target instanceof HTMLInputElement && TEXT_INPUT_TYPES.has(target.type)) return target;
  return null;
}

function snapshot(field: TextField): Snapshot {
  return {
    value: field.value,
    start: field.selectionStart,
    end: field.selectionEnd,
  };
}

function valueSetter(field: TextField): ((value: string) => void) | null {
  const prototype =
    field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  return Object.getOwnPropertyDescriptor(prototype, "value")?.set ?? null;
}

function restore(
  field: TextField,
  history: History,
  target: Snapshot,
  setValue: (value: string) => void,
): void {
  history.restoring = true;
  setValue.call(field, target.value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
  history.restoring = false;
  history.before = target;
  history.lastInputAt = 0;

  const applySelection = () => {
    try {
      field.setSelectionRange(
        target.start ?? target.value.length,
        target.end ?? target.start ?? target.value.length,
      );
    } catch {
      // Some input types expose no selection API.
    }
  };
  applySelection();
  window.requestAnimationFrame(applySelection);
}

/**
 * Add a grouped undo/redo history for ordinary text fields.
 *
 * Chromium keeps a native contenteditable history, but these fields are
 * React-controlled; native undo in the browser was observed to remove only a
 * character at a time. The rich editor has its own Muya history and is handled
 * in MuyaEditor, so this layer deliberately ignores contenteditable targets.
 */
export function installTextFieldUndo(): () => void {
  const histories = new WeakMap<TextField, History>();

  const historyFor = (field: TextField): History => {
    let history = histories.get(field);
    if (!history) {
      history = { undo: [], redo: [], before: null, lastInputAt: 0, restoring: false };
      histories.set(field, history);
    }
    return history;
  };

  const onFocusIn = (event: FocusEvent) => {
    const field = textFieldFor(event.target);
    if (!field) return;
    const history = historyFor(field);
    history.before = snapshot(field);
    history.lastInputAt = 0;
  };

  const onBeforeInput = (event: InputEvent) => {
    if (event.isComposing) return;
    const field = textFieldFor(event.target);
    if (!field) return;
    const history = historyFor(field);
    if (!history.restoring) history.before = snapshot(field);
  };

  const onInput = (event: Event) => {
    const field = textFieldFor(event.target);
    if (!field) return;
    const history = historyFor(field);
    if (history.restoring) return;

    const before = history.before ?? snapshot(field);
    const now = performance.now();
    if (now - history.lastInputAt > GROUP_WINDOW_MS) {
      history.undo.push(before);
      if (history.undo.length > MAX_STEPS) history.undo.shift();
    }
    history.redo = [];
    history.lastInputAt = now;
    history.before = snapshot(field);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.isComposing) return;
    const field = textFieldFor(event.target);
    if (!field || field.readOnly || field.disabled) return;

    const key = event.key.toLowerCase();
    if (key !== "z" && !(key === "y" && !event.shiftKey)) return;

    event.preventDefault();
    event.stopPropagation();
    const history = historyFor(field);
    const setValue = valueSetter(field);
    if (!setValue) return;

    if (key === "y" || event.shiftKey) {
      const target = history.redo.pop();
      if (!target) return;
      const current = snapshot(field);
      restore(field, history, target, setValue);
      history.undo.push(current);
      if (history.undo.length > MAX_STEPS) history.undo.shift();
      return;
    }

    const target = history.undo.pop();
    if (!target) return;
    const current = snapshot(field);
    restore(field, history, target, setValue);
    history.redo.push(current);
    if (history.redo.length > MAX_STEPS) history.redo.shift();
  };

  document.addEventListener("focusin", onFocusIn, true);
  document.addEventListener("beforeinput", onBeforeInput, true);
  document.addEventListener("input", onInput, true);
  window.addEventListener("keydown", onKeyDown, true);

  return () => {
    document.removeEventListener("focusin", onFocusIn, true);
    document.removeEventListener("beforeinput", onBeforeInput, true);
    document.removeEventListener("input", onInput, true);
    window.removeEventListener("keydown", onKeyDown, true);
  };
}

export function useTextFieldUndo(): void {
  useEffect(() => installTextFieldUndo(), []);
}
