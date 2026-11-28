import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  createCard,
  deleteCard,
  listCards,
  undoCardBatch,
  updateCard,
} from "./api";
import { CARD_LIMITS, type Card } from "./cards";

interface CardLibraryProps {
  onChanged: () => void;
  onOpenSource?: (sourceId: string) => void;
  sourceAvailable?: (sourceId: string) => boolean;
  newCardParentId?: string | null;
  onNewCardOpened?: () => void;
  focusCardId?: string | null;
  directEdit?: boolean;
  onExitEdit?: () => void;
  onRegisterFlush?: (flush: (() => Promise<boolean>) | null) => void;
}

interface CardDraft {
  id: string | null;
  question: string;
  answer: string;
  baseRevision: string;
  parentId?: string | null;
  sourceId?: string;
  sourceLabel?: string;
  sourceQuote?: string;
  dirty?: boolean;
}

interface Notice {
  text: string;
  batchId?: string;
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function cardSourceLabel(card: Card): string {
  return card.sourceLabel?.trim() || "Manual card";
}

export function CardLibrary({
  onChanged,
  onOpenSource,
  sourceAvailable,
  newCardParentId,
  onNewCardOpened,
  focusCardId,
  directEdit = false,
  onExitEdit,
  onRegisterFlush,
}: CardLibraryProps) {
  const [cards, setCards] = useState<Card[]>([]);
  const [query, setQuery] = useState("");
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
  const listRef = useRef<HTMLDivElement>(null);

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
      setError(errorMessage(caught, "Could not load the card library."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const visibleCards = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return cards;
    return cards.filter((card) => {
      const haystack = [
        card.question,
        card.answer,
        card.sourceLabel ?? "",
        card.sourceQuote ?? "",
      ]
        .join("\n")
        .toLowerCase();
      return haystack.includes(needle);
    });
  }, [cards, query]);

  useEffect(() => {
    if (focusCardId) setQuery("");
  }, [focusCardId]);

  useEffect(() => {
    if (directEdit || !focusCardId || loading) return;
    const row = document.getElementById(`card-row-${focusCardId}`);
    row?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [directEdit, focusCardId, loading, visibleCards]);

  const openNew = useCallback((parentId: string | null = null) => {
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
  }, [updateDraft]);

  useEffect(() => {
    if (directEdit || newCardParentId === undefined) return;
    openNew(newCardParentId);
    onNewCardOpened?.();
  }, [directEdit, newCardParentId, onNewCardOpened, openNew]);

  const openEdit = useCallback((card: Card) => {
    updateDraft({
      id: card.id,
      question: card.question,
      answer: card.answer,
      baseRevision: card.revision,
      sourceId: card.sourceId,
      sourceLabel: card.sourceLabel,
      sourceQuote: card.sourceQuote,
      dirty: false,
    });
    setFormError(null);
    setNotice(null);
  }, [updateDraft]);

  useEffect(() => {
    if (!directEdit || loading || error || draft || !focusCardId) return;
    const card = cards.find((candidate) => candidate.id === focusCardId);
    if (card) openEdit(card);
  }, [cards, directEdit, draft, error, focusCardId, loading, openEdit]);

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
        }
        updateDraft(null);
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

  const closeDraft = useCallback(async () => {
    if (saving && !draftRef.current?.id) return;
    if (!(await flushDraft())) return;
    updateDraft(null);
    setFormError(null);
  }, [flushDraft, saving, updateDraft]);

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
      setNotice({ text: "Card deleted." });
      onChanged();
    } catch (caught) {
      setDeleteError(errorMessage(caught, "Could not delete this card."));
    } finally {
      setDeleting(false);
    }
  }, [deleteTarget, deleting, onChanged]);

  const undoCreate = useCallback(async () => {
    if (!notice?.batchId || undoing) return;
    setUndoing(true);
    try {
      await undoCardBatch(notice.batchId);
      await load();
      setNotice({ text: "Card creation undone." });
      onChanged();
    } catch (caught) {
      setNotice({
        text: errorMessage(caught, "Could not undo that card."),
      });
    } finally {
      setUndoing(false);
    }
  }, [load, notice, onChanged, undoing]);

  const editorForm = draft ? (
    <div
      className={`card-editor ${directEdit ? "is-page" : ""}`}
      role={directEdit ? undefined : "dialog"}
      aria-modal={directEdit ? undefined : true}
      aria-labelledby="card-editor-title"
    >
      <div className="card-editor-head">
        <div>
          <span className="eyebrow">
            {directEdit ? "Card" : draft.id ? "Edit card" : "Manual card"}
          </span>
          <h2 id="card-editor-title">
            {directEdit
              ? "Question and answer"
              : draft.id
                ? "Edit question and answer"
                : "Write a card"}
          </h2>
        </div>
        {!directEdit && (
          <button
            type="button"
            className="card-editor-close"
            onClick={() => void closeDraft()}
            aria-label="Close card editor"
          >
            ×
          </button>
        )}
      </div>

      {draft.sourceLabel && (
        <div className="card-editor-source">
          <div className="card-editor-source-head">
            <span>{draft.sourceLabel}</span>
            {draft.sourceId && onOpenSource && (
              <button
                type="button"
                className="card-editor-source-open"
                onClick={() => onOpenSource(draft.sourceId as string)}
                disabled={Boolean(
                  draft.sourceId &&
                    sourceAvailable &&
                    !sourceAvailable(draft.sourceId),
                )}
                title={
                  sourceAvailable && !sourceAvailable(draft.sourceId)
                    ? "The source document is no longer in the library"
                    : "Open the source document"
                }
              >
                {sourceAvailable && !sourceAvailable(draft.sourceId)
                  ? "Source unavailable"
                  : "Open source"}
              </button>
            )}
          </div>
          {draft.sourceQuote && <blockquote>{draft.sourceQuote}</blockquote>}
        </div>
      )}

      <label className="card-editor-field">
        <span>Question</span>
        <textarea
          value={draft.question}
          onChange={(event) => handleField("question", event.target.value)}
          maxLength={CARD_LIMITS.question}
          rows={3}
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
        {!directEdit && (
          <button
            type="button"
            className="card-editor-cancel"
            onClick={() => void closeDraft()}
          >
            {draft.id ? "Done" : "Cancel"}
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

  if (directEdit) {
    return (
      <div className="card-document-wrap">
        {notice && (
          <div className="card-library-notice" role="status">
            <span>{notice.text}</span>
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
        ) : focusCardId && cards.some((card) => card.id === focusCardId) ? (
          <div className="card-library-empty">Opening card…</div>
        ) : (
          <div className="card-library-empty">
            <h2>Card not found</h2>
            <p>It may have been deleted from the card library.</p>
            <button type="button" className="card-library-new" onClick={onExitEdit}>
              All cards
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="card-library">
      <div className="card-library-head">
        <div>
          <span className="eyebrow">Card library</span>
          <h1>
            {cards.length} {cards.length === 1 ? "card" : "cards"}
          </h1>
          <p>
            Cards use FSRS-7; topics use a fixed review ladder. The unified Review
            interleaves both; manual cards work without a model.
          </p>
        </div>
        <div className="card-library-head-actions">
          <button type="button" className="card-library-new" onClick={() => openNew()}>
            New card
          </button>
        </div>
      </div>

      <div className="card-library-tools">
        <label className="card-library-search">
          <span className="sr-only">Search cards</span>
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search cards…"
            type="search"
          />
        </label>
        <div className="card-library-tools-side">
          <span className="card-library-count">
            {query.trim()
              ? `${visibleCards.length} of ${cards.length}`
              : "All cards"}
          </span>
        </div>
      </div>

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

      {error && (
        <div className="card-library-error" role="alert">
          <span>{error}</span>
          <button type="button" onClick={() => void load()}>
            Retry
          </button>
        </div>
      )}

      {loading ? (
        <div className="card-library-empty">Loading cards…</div>
      ) : visibleCards.length === 0 ? (
        <div className="card-library-empty">
          <h2>{cards.length === 0 ? "No cards yet" : "No matching cards"}</h2>
          <p>
            {cards.length === 0
              ? "Write a question and answer here, or make cards from a passage in Write."
              : "Try a different search."}
          </p>
          {cards.length === 0 && (
            <button type="button" className="card-library-new" onClick={() => openNew()}>
              New card
            </button>
          )}
        </div>
      ) : (
        <div className="card-library-list" ref={listRef}>
          {visibleCards.map((card) => (
            <article
              className={`card-library-row ${focusCardId === card.id ? "is-focused" : ""}`}
              id={`card-row-${card.id}`}
              key={card.id}
            >
              <div className="card-library-copy">
                <div className="card-library-meta">
                  <span>{cardSourceLabel(card)}</span>
                  {card.sourceQuote && <span className="card-library-source-pill">Source</span>}
                </div>
                <h2>{card.question}</h2>
                <p>{card.answer}</p>
                {card.sourceQuote && (
                  <blockquote title={card.sourceQuote}>{card.sourceQuote}</blockquote>
                )}
              </div>
              <div className="card-library-actions">
                {card.sourceId && onOpenSource && (
                  <button
                    type="button"
                    className="card-library-source"
                    onClick={() => onOpenSource(card.sourceId as string)}
                    disabled={Boolean(
                      card.sourceId &&
                        sourceAvailable &&
                        !sourceAvailable(card.sourceId),
                    )}
                    title={
                      sourceAvailable && !sourceAvailable(card.sourceId)
                        ? "The source document is no longer in the library"
                        : "Open the source document"
                    }
                  >
                    {sourceAvailable && !sourceAvailable(card.sourceId)
                      ? "Source unavailable"
                      : "Open source"}
                  </button>
                )}
                <button type="button" onClick={() => openEdit(card)}>
                  Edit
                </button>
                <button
                  type="button"
                  className="card-library-delete"
                  onClick={() => {
                    setDeleteError(null);
                    setDeleteTarget(card);
                  }}
                >
                  Delete
                </button>
              </div>
            </article>
          ))}
        </div>
      )}

      {editorForm && !directEdit && (
        <div className="dialog-backdrop" role="presentation">
          {editorForm}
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
              This removes the card and its review schedule. The source document is not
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
