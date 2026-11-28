import { useCallback, useEffect, useRef, useState } from "react";
import {
  createCard,
  deleteCard,
  listCards,
  undoCardBatch,
  updateCard,
} from "./api";
import { CARD_LIMITS, type Card } from "./cards";

interface CardEditorProps {
  onChanged: () => void;
  newCardParentId?: string | null;
  onNewCardOpened?: () => void;
  focusCardId?: string | null;
  onExitEdit?: () => void;
  onRegisterFlush?: (flush: (() => Promise<boolean>) | null) => void;
  onRequestDelete?: (card: Card) => void;
}

interface CardDraft {
  id: string | null;
  question: string;
  answer: string;
  baseRevision: string;
  parentId?: string | null;
  sourceLabel?: string;
  dirty?: boolean;
}

interface Notice {
  text: string;
  batchId?: string;
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function sourceTagLabel(label: string): string {
  const text = label.trim();
  return text.length > 64 ? `${text.slice(0, 64).trimEnd()}…` : text;
}

export function CardEditor({
  onChanged,
  newCardParentId,
  onNewCardOpened,
  focusCardId,
  onExitEdit,
  onRegisterFlush,
  onRequestDelete,
}: CardEditorProps) {
  const [cards, setCards] = useState<Card[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [draft, setDraft] = useState<CardDraft | null>(null);
  const draftRef = useRef<CardDraft | null>(null);
  const draftSavePromise = useRef<Promise<boolean> | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Card | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [undoing, setUndoing] = useState(false);

  const updateDraft = useCallback((next: CardDraft | null) => {
    draftRef.current = next;
    setDraft(next);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setCards(await listCards());
    } catch (caught) {
      setError(errorMessage(caught, "Could not load the card."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const openNew = useCallback(
    (parentId: string | null = null) => {
      updateDraft({
        id: null,
        question: "",
        answer: "",
        baseRevision: "",
        parentId,
        dirty: false,
      });
      setFormError(null);
      setNotice(null);
    },
    [updateDraft],
  );

  const openEdit = useCallback(
    (card: Card) => {
      updateDraft({
        id: card.id,
        question: card.question,
        answer: card.answer,
        baseRevision: card.revision,
        parentId: card.parentId,
        sourceLabel: card.sourceLabel,
        dirty: false,
      });
      setFormError(null);
      setNotice(null);
    },
    [updateDraft],
  );

  useEffect(() => {
    if (loading || error || draft) return;
    if (newCardParentId !== undefined) {
      openNew(newCardParentId);
      onNewCardOpened?.();
      return;
    }
    if (!focusCardId) return;
    const card = cards.find((candidate) => candidate.id === focusCardId);
    if (card) openEdit(card);
  }, [
    cards,
    draft,
    error,
    focusCardId,
    loading,
    newCardParentId,
    onNewCardOpened,
    openEdit,
    openNew,
  ]);

  const saveDraft = useCallback(async (): Promise<boolean> => {
    if (draftSavePromise.current) {
      const previous = await draftSavePromise.current;
      if (!previous) return false;
    }
    const current = draftRef.current;
    if (!current) return true;

    const question = current.question.trim();
    const answer = current.answer.trim();
    if (!question) {
      setFormError("A question is required.");
      return false;
    }
    if (!answer) {
      setFormError("An answer is required.");
      return false;
    }

    if (!current.id) {
      setSaving(true);
      setFormError(null);
      try {
        const created = await createCard({
          question: current.question,
          answer: current.answer,
          parentId: current.parentId ?? null,
        });
        const card = created.cards[0];
        if (card) {
          setCards((previous) => [...previous, card]);
          setNotice({ text: "Card created.", batchId: created.batch.id });
          updateDraft({
            id: card.id,
            question: card.question,
            answer: card.answer,
            baseRevision: card.revision,
            parentId: card.parentId,
            sourceLabel: card.sourceLabel,
            dirty: false,
          });
        }
        onChanged();
        return true;
      } catch (caught) {
        setFormError(errorMessage(caught, "Could not save this card."));
        return false;
      } finally {
        setSaving(false);
      }
    }

    if (!current.dirty) return true;

    const cardId = current.id;
    const baseRevision = current.baseRevision;
    setSaving(true);
    setFormError(null);
    const save = (async (): Promise<boolean> => {
      try {
        const updated = await updateCard(cardId, {
          question: current.question,
          answer: current.answer,
          baseRevision,
        });
        setCards((previous) =>
          previous.map((card) => (card.id === updated.id ? updated : card)),
        );
        const latest = draftRef.current;
        if (latest?.id === updated.id) {
          updateDraft({
            ...latest,
            baseRevision: updated.revision,
            dirty:
              latest.question.trim() !== updated.question ||
              latest.answer.trim() !== updated.answer,
          });
        }
        onChanged();
        return true;
      } catch (caught) {
        setFormError(errorMessage(caught, "Could not save this card."));
        return false;
      } finally {
        setSaving(false);
      }
    })();

    draftSavePromise.current = save;
    try {
      return await save;
    } finally {
      if (draftSavePromise.current === save) draftSavePromise.current = null;
    }
  }, [onChanged, updateDraft]);

  const flushDraft = useCallback(async (): Promise<boolean> => {
    if (draftSavePromise.current) {
      const previous = await draftSavePromise.current;
      if (!previous) return false;
    }
    const current = draftRef.current;
    if (!current || !current.id || !current.dirty) return true;
    return saveDraft();
  }, [saveDraft]);

  useEffect(() => {
    if (!draft?.id || !draft.dirty || saving || formError) return;
    const timer = window.setTimeout(() => {
      void saveDraft();
    }, 700);
    return () => window.clearTimeout(timer);
  }, [draft?.answer, draft?.dirty, draft?.id, draft?.question, formError, saveDraft, saving]);

  useEffect(() => {
    onRegisterFlush?.(flushDraft);
    return () => onRegisterFlush?.(null);
  }, [flushDraft, onRegisterFlush]);

  const handleField = useCallback(
    (field: "question" | "answer", value: string) => {
      const current = draftRef.current;
      if (!current) return;
      updateDraft({
        ...current,
        [field]: value,
        ...(current.id ? { dirty: true } : {}),
      });
      setFormError(null);
    },
    [updateDraft],
  );

  const confirmDelete = useCallback(async () => {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await deleteCard(deleteTarget.id, deleteTarget.revision);
      setCards((previous) => previous.filter((card) => card.id !== deleteTarget.id));
      setDeleteTarget(null);
      updateDraft(null);
      setNotice(null);
      onChanged();
      onExitEdit?.();
    } catch (caught) {
      setDeleteError(errorMessage(caught, "Could not delete this card."));
    } finally {
      setDeleting(false);
    }
  }, [deleteTarget, deleting, onChanged, onExitEdit, updateDraft]);

  const undoCreate = useCallback(async () => {
    if (!notice?.batchId || undoing) return;
    setUndoing(true);
    try {
      await undoCardBatch(notice.batchId);
      setNotice(null);
      updateDraft(null);
      onChanged();
      onExitEdit?.();
    } catch (caught) {
      setNotice({
        text: errorMessage(caught, "Could not undo that card."),
      });
    } finally {
      setUndoing(false);
    }
  }, [notice, onChanged, onExitEdit, undoing, updateDraft]);

  const editorForm = draft ? (
    <div className="card-editor is-page" aria-labelledby="card-editor-title">
      <div className="card-editor-head">
        <div>
          <span className="eyebrow">{draft.id ? "Card" : "New card"}</span>
          <h2 id="card-editor-title">
            {draft.id ? "Question and answer" : "Write a card"}
          </h2>
          {draft.sourceLabel && (
            <span className="card-editor-source-tag" title={draft.sourceLabel}>
              From {sourceTagLabel(draft.sourceLabel)}
            </span>
          )}
        </div>
      </div>

      <label className="card-editor-field">
        <span>Question</span>
        <textarea
          value={draft.question}
          onChange={(event) => handleField("question", event.target.value)}
          maxLength={CARD_LIMITS.question}
          rows={6}
          autoFocus
          placeholder="What should you be able to recall?"
        />
      </label>
      <label className="card-editor-field">
        <span>Answer</span>
        <textarea
          value={draft.answer}
          onChange={(event) => handleField("answer", event.target.value)}
          maxLength={CARD_LIMITS.answer}
          rows={6}
          placeholder="A clear, self-contained answer."
        />
      </label>

      {formError && (
        <p className="card-editor-error" role="alert">
          {formError}
        </p>
      )}

      <div className="card-editor-actions">
        {draft.id && (
          <button
            type="button"
            className="card-editor-delete"
            onClick={() => {
              const card = cards.find((candidate) => candidate.id === draft.id);
              if (!card) return;
              if (onRequestDelete) {
                onRequestDelete(card);
                return;
              }
              setDeleteError(null);
              setDeleteTarget(card);
            }}
          >
            Delete card
          </button>
        )}
        {draft.id ? (
          <span
            className={`card-editor-save-state${formError ? " is-error" : ""}`}
            role="status"
          >
            {saving
              ? "Saving…"
              : formError
                ? "Not saved"
                : draft.dirty
                  ? "Unsaved changes"
                  : "Saved"}
          </span>
        ) : (
          <button
            type="button"
            className="card-editor-save"
            onClick={() => void saveDraft()}
            disabled={saving}
          >
            {saving ? "Saving…" : "Create card"}
          </button>
        )}
      </div>
    </div>
  ) : null;

  return (
    <div className="card-document-wrap">
      {notice && (
        <div className="card-library-notice" role="status">
          <span>{notice.text}</span>
          {notice.batchId && (
            <button type="button" onClick={() => void undoCreate()} disabled={undoing}>
              {undoing ? "Undoing…" : "Undo"}
            </button>
          )}
        </div>
      )}
      {error ? (
        <div className="card-library-error" role="alert">
          <span>{error}</span>
          <button type="button" onClick={() => void load()}>
            Retry
          </button>
        </div>
      ) : loading ? (
        <div className="card-library-empty">Opening card…</div>
      ) : editorForm ? (
        editorForm
      ) : (
        <div className="card-library-empty">
          <h2>Card not found</h2>
          <p>It may have been deleted.</p>
          <button type="button" className="card-library-new" onClick={onExitEdit}>
            Back to library
          </button>
        </div>
      )}

      {deleteTarget && (
        <div className="dialog-backdrop" role="presentation">
          <div
            className="delete-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="card-delete-title"
            aria-describedby="card-delete-description"
          >
            <div className="delete-dialog-head">
              <div>
                <h2 id="card-delete-title">Delete card?</h2>
                <p className="delete-dialog-name">{deleteTarget.question}</p>
              </div>
            </div>
            <p className="delete-dialog-description" id="card-delete-description">
              This removes the card and its review schedule. No documents are
              changed. This cannot be undone.
            </p>
            {deleteError && (
              <p className="delete-dialog-error" role="alert">
                {deleteError}
              </p>
            )}
            <div className="delete-dialog-actions">
              <button
                type="button"
                className="dialog-cancel"
                onClick={() => {
                  setDeleteTarget(null);
                  setDeleteError(null);
                }}
                disabled={deleting}
              >
                Cancel
              </button>
              <button
                type="button"
                className="dialog-delete"
                onClick={() => void confirmDelete()}
                disabled={deleting}
              >
                {deleting ? "Deleting…" : "Delete card"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
