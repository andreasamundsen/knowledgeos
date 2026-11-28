import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  createCard,
  deleteCard,
  listCards,
  undoCardBatch,
  updateCard,
} from "./api";
import { BranchSelect } from "./BranchSelect";
import { CARD_LIMITS, type Card } from "./cards";
import type { LibraryBranchOption } from "./library";

interface CardLibraryProps {
  dueCount: number;
  onReview: () => void;
  onChanged: () => void;
  onOpenSource?: (sourceId: string) => void;
  sourceAvailable?: (sourceId: string) => boolean;
  newUnder: string;
  branchOptions: LibraryBranchOption[];
  onNewUnderChange: (value: string) => void;
  focusCardId?: string | null;
}

interface CardDraft {
  id: string | null;
  question: string;
  answer: string;
  baseRevision: string;
  sourceLabel?: string;
  sourceQuote?: string;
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
  dueCount,
  onReview,
  onChanged,
  onOpenSource,
  sourceAvailable,
  newUnder,
  branchOptions,
  onNewUnderChange,
  focusCardId,
}: CardLibraryProps) {
  const [cards, setCards] = useState<Card[]>([]);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [draft, setDraft] = useState<CardDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Card | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [undoing, setUndoing] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);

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
    if (!focusCardId || loading) return;
    const row = document.getElementById(`card-row-${focusCardId}`);
    row?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [focusCardId, loading, visibleCards]);

  const openNew = useCallback(() => {
    setDraft({
      id: null,
      question: "",
      answer: "",
      baseRevision: "",
    });
    setFormError(null);
    setNotice(null);
  }, []);

  const openEdit = useCallback((card: Card) => {
    setDraft({
      id: card.id,
      question: card.question,
      answer: card.answer,
      baseRevision: card.revision,
      sourceLabel: card.sourceLabel,
      sourceQuote: card.sourceQuote,
    });
    setFormError(null);
    setNotice(null);
  }, []);

  const closeDraft = useCallback(() => {
    if (saving) return;
    setDraft(null);
    setFormError(null);
  }, [saving]);

  const saveDraft = useCallback(async () => {
    if (!draft || saving) return;
    if (!draft.question.trim()) {
      setFormError("A question is required.");
      return;
    }
    if (!draft.answer.trim()) {
      setFormError("An answer is required.");
      return;
    }

    setSaving(true);
    setFormError(null);
    try {
      if (draft.id) {
        const updated = await updateCard(draft.id, {
          question: draft.question,
          answer: draft.answer,
          baseRevision: draft.baseRevision,
        });
        setCards((previous) =>
          previous.map((card) => (card.id === updated.id ? updated : card)),
        );
        setNotice({ text: "Card updated." });
      } else {
        const created = await createCard({
          question: draft.question,
          answer: draft.answer,
          parentId: newUnder || null,
        });
        const card = created.cards[0];
        if (card) {
          setCards((previous) => [...previous, card]);
          setNotice({ text: "Card created.", batchId: created.batch.id });
        }
      }
      setDraft(null);
      onChanged();
    } catch (caught) {
      setFormError(errorMessage(caught, "Could not save this card."));
    } finally {
      setSaving(false);
    }
  }, [draft, newUnder, onChanged, saving]);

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

  return (
    <div className="card-library">
      <div className="card-library-head">
        <div>
          <span className="eyebrow">Card library</span>
          <h1>
            {cards.length} {cards.length === 1 ? "card" : "cards"}
          </h1>
          <p>
            Cards are separate from topics. Review schedules use FSRS-7; manual cards work
            without a model.
          </p>
        </div>
        <div className="card-library-head-actions">
          <button type="button" className="card-library-review" onClick={onReview}>
            Review due
            {dueCount > 0 && <span className="review-count">{dueCount}</span>}
          </button>
          <button type="button" className="card-library-new" onClick={openNew}>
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
          <BranchSelect
            value={newUnder}
            options={branchOptions}
            onChange={onNewUnderChange}
          />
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
            <button type="button" className="card-library-new" onClick={openNew}>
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

      {draft && (
        <div className="dialog-backdrop" role="presentation">
          <div
            className="card-editor"
            role="dialog"
            aria-modal="true"
            aria-labelledby="card-editor-title"
          >
            <div className="card-editor-head">
              <div>
                <span className="eyebrow">{draft.id ? "Edit card" : "Manual card"}</span>
                <h2 id="card-editor-title">
                  {draft.id ? "Edit question and answer" : "Write a card"}
                </h2>
              </div>
              <button
                type="button"
                className="card-editor-close"
                onClick={closeDraft}
                aria-label="Close card editor"
                disabled={saving}
              >
                ×
              </button>
            </div>

            {draft.sourceLabel && (
              <div className="card-editor-source">
                <span>{draft.sourceLabel}</span>
                {draft.sourceQuote && <blockquote>{draft.sourceQuote}</blockquote>}
              </div>
            )}

            <label className="card-editor-field">
              <span>Question</span>
              <textarea
                value={draft.question}
                onChange={(event) =>
                  setDraft((current) =>
                    current ? { ...current, question: event.target.value } : current,
                  )
                }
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
                onChange={(event) =>
                  setDraft((current) =>
                    current ? { ...current, answer: event.target.value } : current,
                  )
                }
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
              <button type="button" className="card-editor-cancel" onClick={closeDraft}>
                Cancel
              </button>
              <button
                type="button"
                className="card-editor-save"
                onClick={() => void saveDraft()}
                disabled={saving}
              >
                {saving ? "Saving…" : draft.id ? "Save changes" : "Create card"}
              </button>
            </div>
          </div>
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
