import {
  Component,
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import {
  ApiError,
  apiUrl,
  connectModel,
  createDocument,
  createProjectSkill,
  deleteCard,
  deleteDocument,
  deleteProjectSkill,
  disconnectModel,
  draftCards,
  extractDocument,
  generateExtractCards,
  getCardQueue,
  getCollection,
  getDocument,
  getModelStatus,
  getProject,
  getProjectSkill,
  getReviewQueue,
  listCards,
  listDocuments,
  listHighlights,
  listModels,
  openReviewTopic,
  renameCollection,
  reviewCard,
  streamChat,
  undoCardBatch,
  undoEdit,
  updateDocument,
  updateCard,
  updateProjectMemory,
  updateProjectSkill,
  type ModelStatus,
} from "./api";
import {
  COLLECTION_ROOT_ID,
  documentTitle,
  formatRelative,
  makeId,
  seedMessages,
  type ChatEdit,
  type ChatMessage,
  type Doc,
} from "./data";
import type { ReviewSession, ReviewSessionEntry } from "./review-session";
import { buildReviewSession } from "./review-session";
import {
  CARD_GRADES,
  CARD_GRADE_LABELS,
  CARD_LIMITS,
  type Card,
  type CardGrade,
  type CardQueueItem,
  type CardReviewResult,
} from "./cards";
import { CardEditor } from "./CardEditor";
import {
  buildCollectionTree,
  documentAncestorIds,
  filterLibraryTree,
  flattenLibraryTree,
  type LibraryNode,
} from "./library";
import {
  PROJECT_LIMITS,
  type ProjectMemory,
  type ProjectSkill,
  type ProjectSkillSummary,
} from "./project";
import type { DesktopContextKind, DesktopContextPayload } from "./desktop";
import { renderMarkdown } from "./markdown";
import { citedCitations } from "./citations";
import { collectSourceExtracts } from "./extractions";
import type { HighlightRecord } from "./highlights";
import { SourceExtractions } from "./SourceExtractions";
import { useTextFieldUndo } from "./text-history";

const MuyaEditor = lazy(() => import("./editor/MuyaEditor"));

class RichEditorBoundary extends Component<
  { fallback: ReactNode; children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.error("Rich editor unavailable; falling back to Markdown.", error);
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

function ReviewCardField({
  value,
  onChange,
  onBlur,
  readOnly = false,
  label,
  maxLength,
}: {
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  readOnly?: boolean;
  label: string;
  maxLength: number;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const field = ref.current;
    if (!field) return;
    field.style.height = "auto";
    field.style.height = `${field.scrollHeight}px`;
  }, [value]);

  return (
    <textarea
      ref={ref}
      className="card-review-field"
      value={value}
      onChange={(event) => onChange(event.target.value)}
      onBlur={onBlur}
      readOnly={readOnly}
      rows={1}
      maxLength={maxLength}
      aria-label={label}
      spellCheck
    />
  );
}

const ACTIVE_KEY = "knowledge-os.active.v1";
const CHAT_KEY = "knowledge-os.chat.v2";
const PANELS_KEY = "knowledge-os.panels.v1";
const PANEL_WIDTHS_KEY = "knowledge-os.panel-widths.v1";
const COLLAPSED_KEY = "knowledge-os.collapsed.v1";

type PanelSide = "left" | "right";
type PanelWidths = { left: number; right: number };

const PANEL_DEFAULT_WIDTHS: PanelWidths = { left: 252, right: 372 };
const PANEL_LIMITS = {
  left: { min: 196, max: 420 },
  right: { min: 280, max: 560 },
};
const PANEL_STAGE_MIN = 400;
const PANEL_GAP_TOTAL = 20;
const APP_PADDING = 24;
const libraryIndent = (depth: number): number =>
  depth === 0 ? 0 : depth * 14 + 8;

type ViewMode = "write" | "review" | "cards" | "project";
type SaveState = "saved" | "saving" | "conflict" | "error";
type IconName =
  | "plus"
  | "search"
  | "panelLeft"
  | "panelRight"
  | "chevronLeft"
  | "chevronRight"
  | "file"
  | "spark"
  | "send"
  | "check"
  | "extract"
  | "more"
  | "trash"
  | "clock"
  | "x"
  | "folder"
  | "pencil"
  | "settings";

interface PendingSave {
  id: string;
  patch: Partial<Pick<Doc, "title" | "content" | "kind" | "hasTitle">>;
  baseRevision: string;
  timer: number;
}

interface ReviewCardDraft {
  cardId: string;
  question: string;
  answer: string;
  baseRevision: string;
  dirty: boolean;
}

interface CardDraftNotice {
  batchId: string | null;
  count: number;
  sourceLabel: string;
}

interface ExtractNotice {
  id: string;
  label: string;
}

interface DocMenuState {
  id: string;
  left: number;
  top: number;
}

interface BulkDeleteState {
  keys: string[];
}

interface SettingsMenuState {
  left: number;
  bottom: number;
}

interface ProjectSkillDraft {
  id: string | null;
  name: string;
  description: string;
  content: string;
  baseRevision: string;
}

function projectSkillSummary(skill: ProjectSkill): ProjectSkillSummary {
  return {
    id: skill.id,
    name: skill.name,
    description: skill.description,
    revision: skill.revision,
    updatedAt: skill.updatedAt,
  };
}

function projectErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError && error.status === 409) {
    return "Project context changed on disk. Reload before saving.";
  }
  return error instanceof Error ? error.message : fallback;
}

const iconPaths: Record<IconName, ReactNode> = {
  plus: <path d="M12 5.5v13M5.5 12h13" />,
  search: (
    <>
      <circle cx="10.8" cy="10.8" r="5.7" />
      <path d="m15 15 4.2 4.2" />
    </>
  ),
  panelLeft: (
    <>
      <rect x="3.5" y="4.5" width="17" height="15" rx="3" />
      <path d="M9.4 4.5v15" />
    </>
  ),
  panelRight: (
    <>
      <rect x="3.5" y="4.5" width="17" height="15" rx="3" />
      <path d="M14.6 4.5v15" />
    </>
  ),
  chevronLeft: <path d="m14.5 6.5-5.5 5.5 5.5 5.5" />,
  chevronRight: <path d="m9.5 6.5 5.5 5.5-5.5 5.5" />,
  file: (
    <>
      <path d="M7 3.5h6.2L18 8.3v12.2H7z" />
      <path d="M13.2 3.5v4.8H18" />
      <path d="M9.5 13h6M9.5 16h4" />
    </>
  ),
  spark: (
    <path d="M12 3.5c.4 4.7 3.3 7.6 8 8-4.7.4-7.6 3.3-8 8-.4-4.7-3.3-7.6-8-8 4.7-.4 7.6-3.3 8-8Z" />
  ),
  send: (
    <>
      <path d="M4.5 11.5 19 5l-4.7 14-3.2-6.1-6.6-1.4Z" />
      <path d="m11.1 12.9 3.4-3.4" />
    </>
  ),
  check: <path d="m5 12 4.5 4.5L19 7" />,
  extract: (
    <>
      <path d="M6 3.5h7.5L18 8v12.5H6z" />
      <path d="M13.5 3.5V8H18" />
      <path d="M9 14.5h5m-2.2-2.2 2.2 2.2-2.2 2.2" />
    </>
  ),
  more: (
    <>
      <circle cx="5.5" cy="12" r="1.35" />
      <circle cx="12" cy="12" r="1.35" />
      <circle cx="18.5" cy="12" r="1.35" />
    </>
  ),
  trash: (
    <>
      <path d="M4.5 7.5h15" />
      <path d="M9 7.5V5h6v2.5" />
      <path d="M6.5 7.5l.8 12h9.4l.8-12" />
      <path d="M10 11v5M14 11v5" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 1.8" />
    </>
  ),
  x: <path d="m6.5 6.5 11 11m0-11-11 11" />,
  folder: (
    <>
      <path d="M3.5 7.5h6l1.8 2h9.2v9.5h-17z" />
      <path d="M3.5 7.5V5.2h5l1.4 2.3" />
    </>
  ),
  pencil: (
    <>
      <path d="m4.5 16.8-.7 3.4 3.4-.7L18.8 7.9l-2.7-2.7z" />
      <path d="m14.9 6.4 2.7 2.7" />
    </>
  ),
  settings: (
    <>
      <path d="M4 7h5M13 7h7M4 17h7M15 17h5" />
      <circle cx="11" cy="7" r="2.2" />
      <circle cx="13" cy="17" r="2.2" />
    </>
  ),
};

function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return (
    <svg
      className="icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.55"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {iconPaths[name]}
    </svg>
  );
}

function ExtractCountBadge({ count, stale }: { count: number; stale: number }) {
  return (
    <span
      className="extract-count"
      title="Passages already extracted from this document"
    >
      <Icon name="extract" size={11} />
      <span>{count}</span>
      <span>{count === 1 ? "extract" : "extracts"}</span>
      {stale > 0 && <span className="extract-count-stale">{stale} stale</span>}
    </span>
  );
}

function BrandMark() {
  return (
    <div className="brand-mark" aria-hidden="true">
      <svg viewBox="0 0 24 24" fill="none">
        <path d="M6.5 4.5h7L17.5 8v11.5h-11z" stroke="currentColor" strokeWidth="1.3" />
        <path d="M13.5 4.5V8h4" stroke="currentColor" strokeWidth="1.3" />
        <path d="M9 12h6M9 15h4" stroke="currentColor" strokeWidth="1.1" opacity=".65" />
      </svg>
    </div>
  );
}

function readSavedActive(): string {
  try {
    return localStorage.getItem(ACTIVE_KEY) ?? "";
  } catch {
    return "";
  }
}

function readCollapsed(): Set<string> {
  try {
    const raw = localStorage.getItem(COLLAPSED_KEY);
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((id): id is string => typeof id === "string"));
  } catch {
    return new Set();
  }
}

function readChat(): ChatMessage[] {
  try {
    const raw = localStorage.getItem(CHAT_KEY);
    if (raw === null) return seedMessages;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return seedMessages;
    return parsed.filter((message): message is ChatMessage => {
      if (!message || typeof message !== "object") return false;
      const item = message as Record<string, unknown>;
      return (
        typeof item.id === "string" &&
        (item.role === "user" || item.role === "assistant") &&
        typeof item.text === "string" &&
        typeof item.at === "string"
      );
    }).map((message) => {
      const normalized = Array.isArray(message.edits)
        ? {
            ...message,
            edits: message.edits.map((edit) =>
              edit.undoing ? { ...edit, undoing: false } : edit,
            ),
          }
        : message;
      if (normalized.id === "msg_welcome") {
        return { ...seedMessages[0], at: normalized.at };
      }
      return normalized.streaming
        ? {
            ...normalized,
            streaming: false,
            text: normalized.text.trim()
              ? normalized.text
              : "The answer was interrupted before it finished.",
            mode: normalized.text.trim() ? normalized.mode : "error",
          }
        : normalized;
    });
  } catch {
    return seedMessages;
  }
}

function clampPanelWidths(left: number, right: number): PanelWidths {
  const maxCombined =
    window.innerWidth - APP_PADDING - PANEL_GAP_TOTAL - PANEL_STAGE_MIN;
  let nextLeft = Math.round(
    Math.min(Math.max(left, PANEL_LIMITS.left.min), PANEL_LIMITS.left.max),
  );
  let nextRight = Math.round(
    Math.min(Math.max(right, PANEL_LIMITS.right.min), PANEL_LIMITS.right.max),
  );

  if (nextLeft + nextRight > maxCombined) {
    let excess = nextLeft + nextRight - maxCombined;
    const rightReduction = Math.min(
      excess,
      nextRight - PANEL_LIMITS.right.min,
    );
    nextRight -= rightReduction;
    excess -= rightReduction;
    nextLeft = Math.max(
      PANEL_LIMITS.left.min,
      nextLeft - Math.min(excess, nextLeft - PANEL_LIMITS.left.min),
    );
  }

  return { left: nextLeft, right: nextRight };
}

function readPanelWidths(): PanelWidths {
  try {
    const raw = localStorage.getItem(PANEL_WIDTHS_KEY);
    if (!raw) {
      return clampPanelWidths(
        PANEL_DEFAULT_WIDTHS.left,
        PANEL_DEFAULT_WIDTHS.right,
      );
    }
    const parsed = JSON.parse(raw) as Partial<PanelWidths>;
    return clampPanelWidths(
      typeof parsed.left === "number" && Number.isFinite(parsed.left)
        ? parsed.left
        : PANEL_DEFAULT_WIDTHS.left,
      typeof parsed.right === "number" && Number.isFinite(parsed.right)
        ? parsed.right
        : PANEL_DEFAULT_WIDTHS.right,
    );
  } catch {
    return clampPanelWidths(
      PANEL_DEFAULT_WIDTHS.left,
      PANEL_DEFAULT_WIDTHS.right,
    );
  }
}

function readPanels(): { left: boolean; right: boolean } {
  try {
    const raw = localStorage.getItem(PANELS_KEY);
    if (!raw) return { left: true, right: true };
    const parsed = JSON.parse(raw) as { left?: boolean; right?: boolean };
    return { left: parsed.left !== false, right: parsed.right !== false };
  } catch {
    return { left: true, right: true };
  }
}

function formatReviewDate(dateKey: string): string {
  const date = new Date(`${dateKey}T12:00:00`);
  if (Number.isNaN(date.getTime())) return dateKey;
  return new Intl.DateTimeFormat("en", {
    month: "short",
    day: "numeric",
  }).format(date);
}

function formatCardDue(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const diff = date.getTime() - Date.now();
  if (diff <= 0) return "now";
  const minutes = Math.ceil(diff / 60_000);
  if (minutes < 60) return `in ${minutes} min`;
  const hours = Math.ceil(diff / 3_600_000);
  if (hours < 24) return `in ${hours} hr`;
  const days = Math.ceil(diff / 86_400_000);
  if (days === 1) return "tomorrow";
  if (days < 7) return `in ${days} days`;
  return new Intl.DateTimeFormat("en", {
    month: "short",
    day: "numeric",
    ...(date.getFullYear() !== new Date().getFullYear() ? { year: "numeric" } : {}),
  }).format(date);
}

function formatGradeInterval(days: number): string {
  if (!Number.isFinite(days) || days <= 0) return "now";
  const minutes = Math.max(1, Math.round(days * 1_440));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(days * 24);
  if (hours < 24) return `${hours}h`;
  if (days < 30) return `${Math.round(days)}d`;
  if (days < 365) return `${Math.round(days / 30)}mo`;
  return `${(days / 365).toFixed(1)}y`;
}

function formatInterval(days: number): string {
  return days === 1 ? "1 day" : `${days} days`;
}

function MessageView({
  message,
  onCitation,
  onUndoEdit,
}: {
  message: ChatMessage;
  onCitation: (docId?: string) => void;
  onUndoEdit: (edit: ChatEdit) => void;
}) {
  if (message.role === "user") {
    return (
      <div className="msg msg-user">
        <span className="msg-user-label">You</span>
        <div className="user-bubble">{message.text}</div>
      </div>
    );
  }

  const modeLabel =
    message.mode === "agent"
      ? "agent"
      : message.mode === "general"
        ? "general"
        : message.mode === "model"
          ? "grounded"
          : message.mode === "extractive"
            ? "local retrieval"
            : message.mode === "error"
              ? "error"
              : "";

  const citations = citedCitations(message.text, message.citations);

  return (
    <div className={`msg msg-assistant ${message.mode === "error" ? "is-error" : ""}`}>
      <div className="msg-avatar">
        <Icon name="spark" size={12} />
      </div>
      <div className="msg-main">
        <div className="msg-meta">
          <span>Assistant</span>
          {message.mode && (
            <span className={`preview-chip mode-${message.mode}`}>
              {modeLabel}
            </span>
          )}
          <span className="msg-time">{formatRelative(message.at)}</span>
        </div>

        {message.toolTrace && message.toolTrace.length > 0 && (
          <div className="tool-trace" aria-label="Agent tool calls">
            {message.toolTrace.map((item) => (
              <div className={`tool-trace-row is-${item.status}`} key={item.id}>
                <span className="tool-trace-icon" aria-hidden="true">
                  {item.status === "running" ? (
                    <span className="tool-trace-spinner" />
                  ) : item.status === "done" ? (
                    <Icon name="check" size={11} />
                  ) : (
                    <Icon name="x" size={11} />
                  )}
                </span>
                <span className="tool-trace-label">{item.label}</span>
                {item.summary && (
                  <span className="tool-trace-summary">{item.summary}</span>
                )}
              </div>
            ))}
          </div>
        )}

        {message.text ? (
          <div
            className="msg-body markdown-chat"
            dangerouslySetInnerHTML={{ __html: renderMarkdown(message.text) }}
          />
        ) : null}

        {message.streaming && (
          <span className="stream-cursor" aria-hidden="true" />
        )}

        {message.streaming && !message.text && (
          <div className="thinking-text">
            <span className="thinking-dots" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
            <span>{message.toolTrace?.length ? "Working…" : "Thinking…"}</span>
          </div>
        )}

        {message.edits && message.edits.length > 0 && (
          <div className="edit-cards" aria-label="Document edits">
            {message.edits.map((edit) => {
              const actionLabel =
                edit.action === "create"
                  ? "Created"
                  : edit.action === "append"
                    ? "Appended to"
                    : edit.action === "extract"
                      ? "Extracted"
                      : edit.action === "cards"
                        ? "Made cards"
                        : "Edited";
              return (
                <div
                  className={`edit-card ${edit.undone ? "is-undone" : ""}`}
                  key={edit.id}
                >
                  <span className="edit-card-icon" aria-hidden="true">
                    <Icon name="file" size={13} />
                  </span>
                  <div className="edit-card-copy">
                    <span className="edit-card-kicker">{actionLabel}</span>
                    <span className="edit-card-label" title={edit.label}>
                      {edit.label}
                    </span>
                  </div>
                  {edit.undone ? (
                    <span className="edit-card-status">Undone</span>
                  ) : (
                    <div className="edit-card-actions">
                      {edit.action !== "cards" && (
                        <button
                          type="button"
                          className="edit-card-action"
                          onClick={() => onCitation(edit.docId)}
                        >
                          Open
                        </button>
                      )}
                      <button
                        type="button"
                        className="edit-card-action is-undo"
                        onClick={() => onUndoEdit(edit)}
                        disabled={edit.undoing}
                      >
                        {edit.undoing ? "Undoing…" : "Undo"}
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {citations.length > 0 && (
          <div className="citations">
            {citations.map((citation, index) => (
              <button
                key={`${citation.label}-${index}`}
                type="button"
                className="citation"
                onClick={() => onCitation(citation.docId)}
                disabled={!citation.docId}
                title={
                  citation.docId
                    ? `${citation.label}${citation.heading ? ` · ${citation.heading}` : ""}${citation.quote ? `\n\n${citation.quote}` : ""}`
                    : citation.label
                }
              >
                <span className="citation-index">{citation.index ?? index + 1}</span>
                <span className="citation-label">{citation.label}</span>
                {citation.heading && (
                  <span className="citation-heading">{citation.heading}</span>
                )}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function librarySubtreeKeys(node: LibraryNode): Set<string> {
  const keys = new Set<string>();
  const visit = (current: LibraryNode) => {
    keys.add(current.key);
    for (const child of current.children) visit(child);
  };
  visit(node);
  return keys;
}

function indexLibraryNodes(node: LibraryNode, map: Map<string, LibraryNode>): void {
  map.set(node.key, node);
  for (const child of node.children) indexLibraryNodes(child, map);
}

export default function App() {
  useTextFieldUndo();
  const [docs, setDocs] = useState<Doc[]>([]);
  const [highlights, setHighlights] = useState<HighlightRecord[]>([]);
  const [cards, setCards] = useState<Card[]>([]);
  const [activeId, setActiveId] = useState<string>(readSavedActive);
  const [collectionName, setCollectionName] = useState("Collection");
  const [collectionRevision, setCollectionRevision] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [collapsed, setCollapsed] = useState<Set<string>>(readCollapsed);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [selectionAnchor, setSelectionAnchor] = useState<string | null>(null);
  const [dropTargetKey, setDropTargetKey] = useState<string | null>(null);
  const [treeNotice, setTreeNotice] = useState<string | null>(null);
  const [focusCardId, setFocusCardId] = useState<string | null>(null);
  const [mode, setMode] = useState<ViewMode>("write");
  const [panels, setPanels] = useState(readPanels);
  const [panelWidths, setPanelWidths] = useState(readPanelWidths);
  const [resizingSide, setResizingSide] = useState<PanelSide | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>(readChat);
  const [draft, setDraft] = useState("");
  const [thinking, setThinking] = useState(false);
  const [modelStatus, setModelStatus] = useState<ModelStatus | null>(null);
  const [modelOpen, setModelOpen] = useState(false);
  const [modelForm, setModelForm] = useState({
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-4o-mini",
    apiKey: "",
  });
  const [modelError, setModelError] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [modelOptions, setModelOptions] = useState<string[]>([]);
  const [modelListState, setModelListState] = useState<
    "idle" | "loading" | "ready" | "error"
  >("idle");
  const [modelListMessage, setModelListMessage] = useState("");
  const [forgetConfirm, setForgetConfirm] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [serviceOnline, setServiceOnline] = useState(true);
  const [saveState, setSaveState] = useState<SaveState>("saved");
  const [externalDoc, setExternalDoc] = useState<Doc | null>(null);
  const [extracting, setExtracting] = useState(false);
  const [extractError, setExtractError] = useState<string | null>(null);
  const [extractNotice, setExtractNotice] = useState<ExtractNotice | null>(null);
  const [extractStaleCount, setExtractStaleCount] = useState(0);
  const [reviewExtractStaleCount, setReviewExtractStaleCount] = useState(0);
  const [cardDrafting, setCardDrafting] = useState(false);
  const [cardDraftError, setCardDraftError] = useState<string | null>(null);
  const [cardDraftNotice, setCardDraftNotice] = useState<CardDraftNotice | null>(null);
  const [undoingCardDraft, setUndoingCardDraft] = useState(false);
  const [docMenu, setDocMenu] = useState<DocMenuState | null>(null);
  const [cardMenu, setCardMenu] = useState<DocMenuState | null>(null);
  const [settingsMenu, setSettingsMenu] = useState<SettingsMenuState | null>(null);
  const [bulkDelete, setBulkDelete] = useState<BulkDeleteState | null>(null);
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const [bulkDeleteError, setBulkDeleteError] = useState<string | null>(null);
  const [collectionRenameOpen, setCollectionRenameOpen] = useState(false);
  const [collectionDraft, setCollectionDraft] = useState("");
  const [collectionRenameError, setCollectionRenameError] = useState<string | null>(null);
  const [collectionRenaming, setCollectionRenaming] = useState(false);
  const [editorFocusToken, setEditorFocusToken] = useState(0);
  const [editorResetToken, setEditorResetToken] = useState(0);
  const [dueCount, setDueCount] = useState(0);
  const [reviewSession, setReviewSession] = useState<ReviewSession | null>(null);
  const [reviewIndex, setReviewIndex] = useState(0);
  const [reviewBusy, setReviewBusy] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [nextReviewDue, setNextReviewDue] = useState<string | null>(null);
  const [cardRevealed, setCardRevealed] = useState(false);
  const [cardBusy, setCardBusy] = useState(false);
  const [cardError, setCardError] = useState<string | null>(null);
  const [cardGraded, setCardGraded] = useState(false);
  const [cardGradeResult, setCardGradeResult] = useState<CardReviewResult | null>(null);
  const [reviewCardDraft, setReviewCardDraft] = useState<ReviewCardDraft | null>(null);
  const [reviewCardSaving, setReviewCardSaving] = useState(false);
  const [reviewCardError, setReviewCardError] = useState<string | null>(null);
  const [newCardParent, setNewCardParent] = useState<string | null | undefined>(undefined);
  const [cardDueCount, setCardDueCount] = useState(0);
  const [nextCardDue, setNextCardDue] = useState<string | null>(null);
  const [projectMemory, setProjectMemory] = useState<ProjectMemory | null>(null);
  const [projectMemoryDraft, setProjectMemoryDraft] = useState("");
  const [projectSkills, setProjectSkills] = useState<ProjectSkillSummary[]>([]);
  const [projectLoaded, setProjectLoaded] = useState(false);
  const [projectBusy, setProjectBusy] = useState(false);
  const [projectError, setProjectError] = useState<string | null>(null);
  const [projectNotice, setProjectNotice] = useState("");
  const [projectSkillDraft, setProjectSkillDraft] = useState<ProjectSkillDraft | null>(null);
  const [projectSkillError, setProjectSkillError] = useState<string | null>(null);
  const [projectDeleteTarget, setProjectDeleteTarget] = useState<ProjectSkillSummary | null>(
    null,
  );
  const [projectDeleting, setProjectDeleting] = useState(false);
  const [projectDeleteError, setProjectDeleteError] = useState<string | null>(null);

  const searchRef = useRef<HTMLInputElement>(null);
  const settingsButtonRef = useRef<HTMLButtonElement>(null);
  const reviewBodyRef = useRef<HTMLDivElement>(null);
  const projectBodyRef = useRef<HTMLDivElement>(null);
  const chatInputRef = useRef<HTMLTextAreaElement>(null);
  const messagesRef = useRef<HTMLDivElement>(null);
  const chatAbortRef = useRef<AbortController | null>(null);
  const pendingSave = useRef<PendingSave | null>(null);
  const flushPendingRef = useRef<() => Promise<boolean>>(async () => true);
  const flushCardEditorRef = useRef<() => Promise<boolean>>(async () => true);
  const openedReviewTopics = useRef<Set<string>>(new Set());
  const reviewedCards = useRef<Map<string, CardReviewResult>>(new Map());
  const reviewCardDraftRef = useRef<ReviewCardDraft | null>(null);
  const reviewCardSaveTimer = useRef<number | null>(null);
  const reviewCardSavePromise = useRef<Promise<boolean> | null>(null);
  const flushReviewCardEditsRef = useRef<() => Promise<boolean>>(async () => true);
  const savingIds = useRef<Set<string>>(new Set());
  const refreshSeq = useRef(0);
  const refreshQueued = useRef(false);
  const refreshRunner = useRef<() => void>(() => {});
  const docsRef = useRef<Doc[]>([]);
  const activeIdRef = useRef(activeId);
  const resizeDrag = useRef<{
    side: PanelSide;
    startX: number;
    left: number;
    right: number;
  } | null>(null);
  const draggingKeysRef = useRef<string[]>([]);

  const activeDoc = docs.find((doc) => doc.id === activeId) ?? null;
  const sourceExtracts = useMemo(
    () => collectSourceExtracts(docs, activeDoc?.id, activeDoc?.revision, highlights),
    [docs, highlights, activeDoc?.id, activeDoc?.revision],
  );
  useEffect(() => {
    setExtractStaleCount(0);
  }, [activeDoc?.id, sourceExtracts.length]);
  const reviewEntry: ReviewSessionEntry | null =
    mode === "review" && reviewSession
      ? (reviewSession.items[reviewIndex] ?? null)
      : null;
  const reviewItem =
    reviewEntry?.kind === "topic" ? reviewEntry.item : null;
  const cardItem: CardQueueItem | null =
    reviewEntry?.kind === "card" ? reviewEntry.item : null;
  const reviewDoc = reviewItem
    ? (docs.find((doc) => doc.id === reviewItem.document.id) ?? reviewItem.document)
    : null;
  const reviewSourceExtracts = useMemo(
    () => collectSourceExtracts(docs, reviewDoc?.id, reviewDoc?.revision, highlights),
    [docs, highlights, reviewDoc?.id, reviewDoc?.revision],
  );
  useEffect(() => {
    setReviewExtractStaleCount(0);
  }, [reviewDoc?.id]);
  const reviewComplete =
    mode === "review" && reviewSession !== null && reviewIndex >= reviewSession.items.length;
  const reviewDueTotal = dueCount + cardDueCount;
  const cardPreviews = cardItem
    ? cardItem.previews.length > 0
      ? cardItem.previews
      : CARD_GRADES.map((grade) => ({
          grade,
          dueAt: "",
          intervalDays: 0,
        }))
    : [];
  const reviewNextSummary = [
    nextReviewDue ? `Next topic ${formatReviewDate(nextReviewDue)}` : null,
    nextCardDue ? `Next card ${formatCardDue(nextCardDue)}` : null,
  ]
    .filter((value): value is string => Boolean(value))
    .join(" · ");
  const projectMemoryDirty =
    projectMemory !== null && projectMemoryDraft !== projectMemory.content;
  const menuDoc = docMenu ? (docs.find((doc) => doc.id === docMenu.id) ?? null) : null;
  const menuCard = cardMenu
    ? (cards.find((card) => card.id === cardMenu.id) ?? null)
    : null;

  const expandDocumentPath = useCallback(
    (id: string) => {
      if (!id) return;
      const branchIds = [...documentAncestorIds(docs, id, cards), id];
      setCollapsed((previous) => {
        const next = new Set(previous);
        let changed = false;
        for (const branchId of branchIds) {
          if (next.delete(branchId)) changed = true;
        }
        return changed ? next : previous;
      });
    },
    [cards, docs],
  );

  const toggleCollapsed = useCallback((id: string) => {
    setCollapsed((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const appClass = [
    "app",
    panels.left ? "" : "left-closed",
    panels.right ? "" : "right-closed",
    resizingSide ? "is-resizing" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const appStyle = {
    "--panel-left-width": `${panelWidths.left}px`,
    "--panel-right-width": `${panelWidths.right}px`,
  } as CSSProperties;

  useEffect(() => {
    docsRef.current = docs;
  }, [docs]);

  useEffect(() => {
    activeIdRef.current = activeId;
  }, [activeId]);

  useEffect(() => {
    if (!activeId) return;
    try {
      localStorage.setItem(ACTIVE_KEY, activeId);
    } catch {
      /* ignore */
    }
  }, [activeId]);

  useEffect(() => {
    try {
      localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...collapsed]));
    } catch {
      /* ignore */
    }
  }, [collapsed]);

  useEffect(() => {
    setExtractError(null);
    setCardDraftError(null);
  }, [activeId, mode]);

  useEffect(() => {
    if (mode === "review") reviewBodyRef.current?.scrollTo({ top: 0 });
    if (mode === "project") projectBodyRef.current?.scrollTo({ top: 0 });
  }, [mode, reviewDoc?.id, cardItem?.card.id]);

  useEffect(() => {
    if (reviewCardSaveTimer.current !== null) {
      window.clearTimeout(reviewCardSaveTimer.current);
      reviewCardSaveTimer.current = null;
    }
    const card = cardItem?.card ?? null;
    if (!card) {
      reviewCardDraftRef.current = null;
      setReviewCardDraft(null);
      setReviewCardError(null);
      return;
    }
    const draft: ReviewCardDraft = {
      cardId: card.id,
      question: card.question,
      answer: card.answer,
      baseRevision: card.revision,
      dirty: false,
    };
    reviewCardDraftRef.current = draft;
    setReviewCardDraft(draft);
    setReviewCardError(null);
  }, [cardItem?.card.id]);

  useEffect(() => {
    if (!docMenu) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target;
      if (
        target instanceof Element &&
        (target.closest(".doc-menu") || target.closest(".doc-options"))
      ) {
        return;
      }
      setDocMenu(null);
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [docMenu]);

  useEffect(() => {
    if (!cardMenu) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target;
      if (
        target instanceof Element &&
        (target.closest(".card-menu") || target.closest(".card-options"))
      ) {
        return;
      }
      setCardMenu(null);
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [cardMenu]);

  useEffect(() => {
    if (!settingsMenu) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target;
      if (
        target instanceof Element &&
        (target.closest(".settings-menu") || target.closest(".settings-trigger"))
      ) {
        return;
      }
      setSettingsMenu(null);
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [settingsMenu]);

  useEffect(() => {
    if (!panels.left) setSettingsMenu(null);
  }, [panels.left]);

  useEffect(() => {
    if (docMenu && !menuDoc) setDocMenu(null);
  }, [docMenu, menuDoc]);

  useEffect(() => {
    if (cardMenu && !menuCard) setCardMenu(null);
  }, [cardMenu, menuCard]);

  useEffect(() => {
    try {
      localStorage.setItem(PANELS_KEY, JSON.stringify(panels));
    } catch {
      /* ignore */
    }
  }, [panels]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        localStorage.setItem(PANEL_WIDTHS_KEY, JSON.stringify(panelWidths));
      } catch {
        /* ignore */
      }
    }, 180);
    return () => window.clearTimeout(timer);
  }, [panelWidths]);

  useEffect(() => {
    const onResize = () => {
      if (window.innerWidth <= 900) return;
      setPanelWidths((current) =>
        clampPanelWidths(current.left, current.right),
      );
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(CHAT_KEY, JSON.stringify(messages));
    } catch {
      /* ignore */
    }
  }, [messages]);

  useEffect(() => {
    if (!activeDoc && docs.length > 0) setActiveId(docs[0].id);
  }, [activeDoc, docs]);

  useEffect(() => {
    const input = chatInputRef.current;
    if (!input) return;
    input.style.height = "auto";
    input.style.height = `${Math.min(input.scrollHeight, 132)}px`;
  }, [draft]);

  const visibleMessages = messages;

  useEffect(() => {
    const list = messagesRef.current;
    if (!list) return;
    list.scrollTop = list.scrollHeight;
  }, [messages, thinking]);

  useEffect(() => {
    return () => {
      if (pendingSave.current) window.clearTimeout(pendingSave.current.timer);
    };
  }, []);

  const loadLibrary = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [documents, storedHighlights] = await Promise.all([
        listDocuments(),
        listHighlights().catch(() => [] as HighlightRecord[]),
      ]);
      setDocs(documents);
      setHighlights(storedHighlights);
      setServiceOnline(true);
      setSaveError(null);
      try {
        const collection = await getCollection();
        setCollectionName(collection.name);
        setCollectionRevision(collection.revision);
      } catch {
        /* A missing collection manifest should not hide the library. */
      }
      const saved = readSavedActive();
      const nextId =
        saved && documents.some((doc) => doc.id === saved)
          ? saved
          : (documents[0]?.id ?? "");
      setActiveId(nextId);
    } catch (error) {
      setServiceOnline(false);
      setLoadError(
        error instanceof Error
          ? error.message
          : "Could not reach the local library service.",
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadLibrary();
  }, [loadLibrary]);

  const refreshReviewCount = useCallback(async () => {
    try {
      const queue = await getReviewQueue();
      setDueCount(queue.dueCount);
      setNextReviewDue(queue.nextDue);
    } catch {
      /* The library status already reports service failures. */
    }
  }, []);

  const refreshCardCount = useCallback(async () => {
    try {
      const queue = await getCardQueue();
      setCardDueCount(queue.dueCount);
      setNextCardDue(queue.nextDue);
    } catch {
      /* The library status already reports service failures. */
    }
    try {
      setCards(await listCards());
    } catch {
      /* The library status already reports service failures. */
    }
  }, []);

  useEffect(() => {
    if (loading) return;
    void refreshReviewCount();
    void refreshCardCount();
  }, [docs.length, loading, refreshCardCount, refreshReviewCount]);

  const openReviewTopicAt = useCallback(async (session: ReviewSession, index: number) => {
    const entry = session.items[index];
    if (!entry || entry.kind !== "topic") {
      setReviewIndex(index);
      return;
    }

    const topic = entry.item;
    if (openedReviewTopics.current.has(topic.document.id)) {
      setReviewIndex(index);
      setActiveId(topic.document.id);
      return;
    }
    setReviewBusy(true);
    setReviewError(null);
    setReviewIndex(index);
    setActiveId(topic.document.id);
    try {
      const result = await openReviewTopic(topic.document.id);
      openedReviewTopics.current.add(topic.document.id);
      setDocs((previous) =>
        previous.map((doc) => (doc.id === result.document.id ? result.document : doc)),
      );
      setReviewSession((previous) => {
        if (!previous) return previous;
        return {
          ...previous,
          items: previous.items.map((candidate, position) => {
            if (position !== index || candidate.kind !== "topic") return candidate;
            return {
              kind: "topic",
              item: {
                ...candidate.item,
                document: result.document,
                due: result.schedule.due,
                stage: result.schedule.stage,
                lastReviewedAt: result.schedule.lastReviewedAt,
              },
            };
          }),
        };
      });
      setNextReviewDue(result.nextDue);
      if (result.advanced) setDueCount((value) => Math.max(0, value - 1));
    } catch (error) {
      setReviewError(
        error instanceof Error ? error.message : "Could not open the review topic.",
      );
    } finally {
      setReviewBusy(false);
    }
  }, []);

  const goToReviewIndex = useCallback(
    async (session: ReviewSession, index: number) => {
      const entry = session.items[index] ?? null;
      const documentSaved = await flushPendingRef.current();
      if (!documentSaved) {
        setReviewError("Could not save the current document before moving on.");
        return;
      }
      const cardSaved = await flushReviewCardEditsRef.current();
      if (!cardSaved) {
        setReviewError("Could not save the current card before moving on.");
        return;
      }
      setReviewIndex(index);
      setReviewError(null);
      setCardError(null);
      setCardRevealed(false);
      setCardGraded(false);
      setCardGradeResult(null);
      if (entry?.kind === "card") {
        const previousResult = reviewedCards.current.get(entry.item.card.id);
        if (previousResult) {
          setCardRevealed(true);
          setCardGraded(true);
          setCardGradeResult(previousResult);
        }
      }
      if (entry?.kind === "topic") {
        await openReviewTopicAt(session, index);
      }
    },
    [openReviewTopicAt],
  );

  const startReview = useCallback(async () => {
    if (reviewBusy) return;
    setReviewBusy(true);
    setReviewError(null);
    openedReviewTopics.current.clear();
    reviewedCards.current.clear();
    try {
      const [documentSaved, cardSaved] = await Promise.all([
        flushPendingRef.current(),
        flushCardEditorRef.current(),
      ]);
      if (!documentSaved || !cardSaved) return;
      const [topics, cardsQueue] = await Promise.all([
        getReviewQueue(),
        getCardQueue(),
      ]);
      const session = buildReviewSession(topics, cardsQueue);
      setReviewSession(session);
      setDueCount(topics.dueCount);
      setCardDueCount(cardsQueue.dueCount);
      setNextReviewDue(topics.nextDue);
      setNextCardDue(cardsQueue.nextDue);
      setReviewIndex(0);
      setMode("review");
      if (session.items[0]) await goToReviewIndex(session, 0);
    } catch (error) {
      setReviewSession(null);
      setMode("review");
      setReviewError(
        error instanceof Error ? error.message : "Could not open today’s review queue.",
      );
    } finally {
      setReviewBusy(false);
    }
  }, [goToReviewIndex, reviewBusy]);

  const nextReview = useCallback(() => {
    if (!reviewSession || reviewBusy) return;
    const next = reviewIndex + 1;
    if (next < reviewSession.items.length) {
      void goToReviewIndex(reviewSession, next);
    } else {
      setReviewIndex(next);
    }
  }, [goToReviewIndex, reviewBusy, reviewIndex, reviewSession]);

  const previousReview = useCallback(() => {
    if (!reviewSession || reviewBusy || cardBusy || reviewIndex <= 0) return;
    void goToReviewIndex(reviewSession, reviewIndex - 1);
  }, [cardBusy, goToReviewIndex, reviewBusy, reviewIndex, reviewSession]);

  const leaveReview = useCallback(() => {
    setMode("write");
    setReviewSession(null);
    setReviewIndex(0);
    setReviewError(null);
    openedReviewTopics.current.clear();
    reviewedCards.current.clear();
    setCardRevealed(false);
    setCardGraded(false);
    setCardGradeResult(null);
    setCardError(null);
    setReviewCardError(null);
    setReviewCardDraft(null);
    reviewCardDraftRef.current = null;
    if (reviewCardSaveTimer.current !== null) {
      window.clearTimeout(reviewCardSaveTimer.current);
      reviewCardSaveTimer.current = null;
    }
    void refreshReviewCount();
    void refreshCardCount();
  }, [refreshCardCount, refreshReviewCount]);

  const exitReview = useCallback(() => {
    void (async () => {
      const [documentSaved, cardSaved] = await Promise.all([
        flushPendingRef.current(),
        flushReviewCardEditsRef.current(),
      ]);
      if (!documentSaved) {
        setReviewError("Could not save the current document before leaving review.");
        return;
      }
      if (!cardSaved) {
        setReviewError("Could not save the current card before leaving review.");
        return;
      }
      leaveReview();
    })();
  }, [leaveReview]);

  const handleRegisterCardEditorFlush = useCallback(
    (flush: (() => Promise<boolean>) | null) => {
      flushCardEditorRef.current = flush ?? (async () => true);
    },
    [],
  );

  const openCardEditor = useCallback(
    (cardId: string) => {
      void (async () => {
        if (!(await flushCardEditorRef.current())) return;
        setMode("cards");
        setCardError(null);
        setFocusCardId(cardId);
        setNewCardParent(undefined);
        void refreshCardCount();
      })();
    },
    [refreshCardCount],
  );

  const openNewCardUnder = useCallback(
    (parentId: string | null) => {
      void (async () => {
        if (!(await flushCardEditorRef.current())) return;
        setMode("cards");
        setCardError(null);
        setFocusCardId(null);
        setNewCardParent(parentId);
        if (parentId) expandDocumentPath(parentId);
        void refreshCardCount();
      })();
    },
    [expandDocumentPath, refreshCardCount],
  );

  const handleNewCardOpened = useCallback(() => {
    setNewCardParent(undefined);
  }, []);

  const handleCardChanged = useCallback(() => {
    void refreshCardCount();
  }, [refreshCardCount]);

  const revealCard = useCallback(() => {
    if (!cardItem || cardRevealed) return;
    setCardError(null);
    setCardRevealed(true);
  }, [cardItem, cardRevealed]);

  const gradeCard = useCallback(
    async (grade: CardGrade) => {
      if (!cardItem || cardBusy || !cardRevealed || cardGraded) return;
      const saved = await flushReviewCardEditsRef.current();
      if (!saved) return;
      setCardBusy(true);
      setCardError(null);
      try {
        const result = await reviewCard(cardItem.card.id, grade);
        reviewedCards.current.set(cardItem.card.id, result);
        setCardGradeResult(result);
        setCardGraded(true);
        setCardDueCount((previous) => Math.max(0, previous - 1));
        setNextCardDue(result.nextDue);
        setServiceOnline(true);
      } catch (error) {
        setCardError(
          error instanceof Error ? error.message : "Could not grade this card.",
        );
      } finally {
        setCardBusy(false);
      }
    },
    [cardBusy, cardGraded, cardItem, cardRevealed],
  );

  const exitCards = useCallback(() => {
    void (async () => {
      if (!(await flushCardEditorRef.current())) return;
      setMode("write");
      setFocusCardId(null);
      setNewCardParent(undefined);
      setCardRevealed(false);
      setCardGraded(false);
      setCardGradeResult(null);
      setCardError(null);
      void refreshCardCount();
    })();
  }, [refreshCardCount]);

  const loadProject = useCallback(async () => {
    setProjectBusy(true);
    setProjectError(null);
    try {
      const state = await getProject();
      setProjectMemory(state.memory);
      setProjectMemoryDraft(state.memory.content);
      setProjectSkills(state.skills);
      setProjectLoaded(true);
    } catch (error) {
      setProjectLoaded(false);
      setProjectError(projectErrorMessage(error, "Could not load project context."));
    } finally {
      setProjectBusy(false);
    }
  }, []);

  const startProject = useCallback(() => {
    setMode("project");
    setProjectError(null);
    setProjectNotice("");
    setProjectSkillDraft(null);
    setProjectSkillError(null);
    setProjectDeleteTarget(null);
    setProjectDeleteError(null);
    setProjectLoaded(false);
    setProjectMemory(null);
    setProjectMemoryDraft("");
    setProjectSkills([]);
    void loadProject();
  }, [loadProject]);

  const exitProject = useCallback(() => {
    setMode("write");
    setProjectError(null);
    setProjectNotice("");
    setProjectSkillDraft(null);
    setProjectSkillError(null);
    setProjectDeleteTarget(null);
    setProjectDeleteError(null);
  }, []);

  const saveProjectMemory = useCallback(async () => {
    if (!projectMemory || projectBusy || !projectMemoryDirty) return;
    setProjectBusy(true);
    setProjectError(null);
    setProjectNotice("");
    try {
      const memory = await updateProjectMemory({
        content: projectMemoryDraft,
        baseRevision: projectMemory.revision,
      });
      setProjectMemory(memory);
      setProjectMemoryDraft(memory.content);
      setProjectNotice("Project memory saved.");
    } catch (error) {
      setProjectError(projectErrorMessage(error, "Could not save project memory."));
    } finally {
      setProjectBusy(false);
    }
  }, [projectBusy, projectMemory, projectMemoryDirty, projectMemoryDraft]);

  const openNewProjectSkill = useCallback(() => {
    if (projectBusy) return;
    setProjectSkillDraft({
      id: null,
      name: "",
      description: "",
      content: "",
      baseRevision: "",
    });
    setProjectSkillError(null);
    setProjectNotice("");
  }, [projectBusy]);

  const editProjectSkill = useCallback(
    async (skill: ProjectSkillSummary) => {
      if (projectBusy) return;
      setProjectBusy(true);
      setProjectError(null);
      setProjectNotice("");
      setProjectSkillError(null);
      try {
        const full = await getProjectSkill(skill.id);
        setProjectSkillDraft({
          id: full.id,
          name: full.name,
          description: full.description,
          content: full.content,
          baseRevision: full.revision,
        });
      } catch (error) {
        setProjectError(projectErrorMessage(error, "Could not open that skill."));
      } finally {
        setProjectBusy(false);
      }
    },
    [projectBusy],
  );

  const saveProjectSkill = useCallback(async () => {
    if (!projectSkillDraft || projectBusy) return;
    const name = projectSkillDraft.name.trim();
    const content = projectSkillDraft.content.trim();
    if (!name) {
      setProjectSkillError("A skill name is required.");
      return;
    }
    if (!content) {
      setProjectSkillError("Skill instructions are required.");
      return;
    }
    setProjectBusy(true);
    setProjectSkillError(null);
    setProjectNotice("");
    try {
      const input = {
        name,
        description: projectSkillDraft.description.trim(),
        content,
        ...(projectSkillDraft.id ? { baseRevision: projectSkillDraft.baseRevision } : {}),
      };
      const saved = projectSkillDraft.id
        ? await updateProjectSkill(projectSkillDraft.id, input)
        : await createProjectSkill(input);
      const summary = projectSkillSummary(saved);
      setProjectSkills((previous) =>
        [...previous.filter((skill) => skill.id !== summary.id), summary].sort((left, right) =>
          left.name.localeCompare(right.name),
        ),
      );
      setProjectSkillDraft(null);
      setProjectNotice(projectSkillDraft.id ? "Skill updated." : "Skill created.");
    } catch (error) {
      setProjectSkillError(projectErrorMessage(error, "Could not save that skill."));
    } finally {
      setProjectBusy(false);
    }
  }, [projectBusy, projectSkillDraft]);

  const confirmDeleteProjectSkill = useCallback(async () => {
    if (!projectDeleteTarget || projectDeleting) return;
    setProjectDeleting(true);
    setProjectDeleteError(null);
    try {
      await deleteProjectSkill(projectDeleteTarget.id, projectDeleteTarget.revision);
      setProjectSkills((previous) =>
        previous.filter((skill) => skill.id !== projectDeleteTarget.id),
      );
      setProjectDeleteTarget(null);
      setProjectNotice("Skill deleted.");
    } catch (error) {
      setProjectDeleteError(projectErrorMessage(error, "Could not delete that skill."));
    } finally {
      setProjectDeleting(false);
    }
  }, [projectDeleteTarget, projectDeleting]);

  const selectDocumentNow = useCallback(
    (doc: Doc) => {
      setActiveId(doc.id);
      setExtractNotice(null);
      if (mode === "review") {
        void flushPendingRef.current();
        void flushReviewCardEditsRef.current();
        setMode("write");
        setReviewSession(null);
        setReviewIndex(0);
        setReviewError(null);
        setCardRevealed(false);
        setCardGraded(false);
        setCardGradeResult(null);
        setCardError(null);
      }
      if (mode === "cards") {
        setMode("write");
        setCardRevealed(false);
        setCardGraded(false);
        setCardGradeResult(null);
        setCardError(null);
      }
      if (mode === "project") {
        setMode("write");
        setProjectSkillDraft(null);
        setProjectSkillError(null);
        setProjectError(null);
        setProjectNotice("");
      }
    },
    [mode],
  );

  const selectDocument = useCallback(
    (doc: Doc) => {
      if (mode !== "cards") {
        selectDocumentNow(doc);
        return;
      }
      void (async () => {
        if (!(await flushCardEditorRef.current())) return;
        selectDocumentNow(doc);
      })();
    },
    [mode, selectDocumentNow],
  );

  const libraryTree = useMemo(
    () => buildCollectionTree(docs, cards, collectionName),
    [cards, collectionName, docs],
  );
  const libraryNodeByKey = useMemo(() => {
    const nodes = new Map<string, LibraryNode>();
    indexLibraryNodes(libraryTree, nodes);
    return nodes;
  }, [libraryTree]);
  const libraryEntries = useMemo(() => {
    const searching = Boolean(query.trim());
    const tree = searching ? filterLibraryTree([libraryTree], query) : [libraryTree];
    return flattenLibraryTree(tree, collapsed, searching);
  }, [collapsed, libraryTree, query]);
  const selectableEntries = useMemo(
    () => libraryEntries.filter((entry) => entry.kind !== "collection"),
    [libraryEntries],
  );

  const clearLibrarySelection = useCallback(() => {
    setSelectedKeys(new Set());
    setSelectionAnchor(null);
    setTreeNotice(null);
  }, []);

  const toggleLibrarySelection = useCallback(
    (node: LibraryNode) => {
      if (node.kind === "collection") return;
      setSelectedKeys((previous) => {
        const next = new Set(previous);
        if (next.has(node.key)) next.delete(node.key);
        else next.add(node.key);
        return next;
      });
      setSelectionAnchor(node.key);
    },
    [],
  );

  const selectLibraryRange = useCallback(
    (targetKey: string) => {
      const targetIndex = selectableEntries.findIndex((entry) => entry.key === targetKey);
      if (targetIndex < 0) return;
      const anchorIndex = selectionAnchor
        ? selectableEntries.findIndex((entry) => entry.key === selectionAnchor)
        : -1;
      const start = anchorIndex >= 0 ? Math.min(anchorIndex, targetIndex) : targetIndex;
      const end = anchorIndex >= 0 ? Math.max(anchorIndex, targetIndex) : targetIndex;
      const next = new Set<string>();
      for (let index = start; index <= end; index += 1) {
        const node = selectableEntries[index];
        for (const key of librarySubtreeKeys(node)) next.add(key);
      }
      setSelectedKeys(next);
      setSelectionAnchor(targetKey);
    },
    [selectableEntries, selectionAnchor],
  );

  const handleLibraryItemClick = useCallback(
    (event: ReactMouseEvent<HTMLButtonElement>, node: LibraryNode) => {
      if (node.kind === "collection") return;
      if (event.shiftKey) {
        event.preventDefault();
        selectLibraryRange(node.key);
        return;
      }
      if (event.metaKey || event.ctrlKey) {
        event.preventDefault();
        toggleLibrarySelection(node);
        return;
      }
      clearLibrarySelection();
      if (node.kind === "document") selectDocument(node.doc);
      else openCardEditor(node.card.id);
    },
    [clearLibrarySelection, openCardEditor, selectDocument, selectLibraryRange, toggleLibrarySelection],
  );

  useEffect(() => {
    if (selectedKeys.size === 0) return;
    const validKeys = new Set(libraryNodeByKey.keys());
    setSelectedKeys((previous) => {
      const next = new Set([...previous].filter((key) => validKeys.has(key)));
      return next.size === previous.size ? previous : next;
    });
    if (selectionAnchor && !validKeys.has(selectionAnchor)) {
      setSelectionAnchor(null);
    }
  }, [libraryNodeByKey, selectedKeys.size, selectionAnchor]);

  const openExtract = useCallback(
    (id: string) => {
      const target = docs.find((doc) => doc.id === id);
      if (!target) return;
      setExtractNotice(null);

      if (mode === "review" && reviewSession) {
        const existing = reviewSession.items.findIndex(
          (entry) => entry.kind === "topic" && entry.item.document.id === id,
        );
        if (existing >= 0) {
          void goToReviewIndex(reviewSession, existing);
          return;
        }
        void (async () => {
          try {
            const queue = await getReviewQueue();
            const queued = queue.items.find((item) => item.document.id === id);
            if (!queued) {
              setReviewError("That extract is not due in this review session.");
              return;
            }
            const insertAt = Math.min(reviewIndex + 1, reviewSession.items.length);
            const nextSession = {
              ...reviewSession,
              items: [
                ...reviewSession.items.slice(0, insertAt),
                { kind: "topic" as const, item: queued },
                ...reviewSession.items.slice(insertAt),
              ],
            };
            setReviewSession(nextSession);
            await goToReviewIndex(nextSession, insertAt);
          } catch {
            setReviewError("Could not open that extract in review.");
          }
        })();
        return;
      }

      selectDocument(target);
    },
    [docs, goToReviewIndex, mode, reviewIndex, reviewSession, selectDocument],
  );

  useEffect(() => {
    if (!modelOpen) {
      setModelForm((current) => ({ ...current, apiKey: "" }));
    }
  }, [modelOpen]);

  useEffect(() => {
    let cancelled = false;
    void getModelStatus()
      .then((status) => {
        if (!cancelled) setModelStatus(status);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const commitPending = useCallback(async (pending: PendingSave) => {
    savingIds.current.add(pending.id);
    try {
      const { hasTitle: _hasTitle, ...patch } = pending.patch;
      const saved = await updateDocument(pending.id, {
        ...patch,
        baseRevision: pending.baseRevision,
      });
      setServiceOnline(true);
      setSaveError(null);
      setDocs((previous) =>
        previous.map((doc) =>
          doc.id === saved.id
            ? {
                ...doc,
                revision: saved.revision,
                updatedAt: saved.updatedAt,
                createdAt: saved.createdAt,
                status: saved.status,
                fileName: saved.fileName,
                title: saved.title,
                hasTitle: saved.hasTitle,
              }
            : doc,
        ),
      );
      if (!pendingSave.current) setSaveState("saved");
      return true;
    } catch (error) {
      if (error instanceof ApiError && error.status === 409 && error.payload.document) {
        setServiceOnline(true);
        setExternalDoc(error.payload.document);
        setSaveState("conflict");
        return false;
      }
      setServiceOnline(false);
      setSaveState("error");
      setSaveError(error instanceof Error ? error.message : "Save failed.");
      return false;
    } finally {
      savingIds.current.delete(pending.id);
      if (refreshQueued.current) {
        refreshQueued.current = false;
        refreshRunner.current();
      }
    }
  }, []);

  const flushPending = useCallback(async () => {
    const pending = pendingSave.current;
    if (!pending) return true;
    window.clearTimeout(pending.timer);
    pendingSave.current = null;
    return commitPending(pending);
  }, [commitPending]);

  flushPendingRef.current = flushPending;

  const saveReviewCardDraft = useCallback(async (): Promise<boolean> => {
    if (reviewCardSavePromise.current) {
      const previous = await reviewCardSavePromise.current;
      if (!previous) return false;
    }
    const draft = reviewCardDraftRef.current;
    if (!draft || !draft.dirty) return true;

    const question = draft.question.trim();
    const answer = draft.answer.trim();
    if (!question || !answer) {
      setReviewCardError("Question and answer cannot be empty.");
      return false;
    }

    const baseRevision = draft.baseRevision;
    setReviewCardSaving(true);
    setReviewCardError(null);
    const save = (async () => {
      try {
        const updated = await updateCard(draft.cardId, {
          question,
          answer,
          baseRevision,
        });
        setReviewSession((previous) =>
          previous
            ? {
                ...previous,
                items: previous.items.map((entry) =>
                  entry.kind === "card" && entry.item.card.id === updated.id
                    ? { kind: "card", item: { ...entry.item, card: updated } }
                    : entry,
                ),
              }
            : previous,
        );
        setCards((previous) =>
          previous.map((card) => (card.id === updated.id ? updated : card)),
        );
        setServiceOnline(true);
        const latest = reviewCardDraftRef.current;
        if (latest?.cardId === updated.id) {
          const nextDraft: ReviewCardDraft = {
            ...latest,
            baseRevision: updated.revision,
            dirty:
              latest.question !== updated.question || latest.answer !== updated.answer,
          };
          reviewCardDraftRef.current = nextDraft;
          setReviewCardDraft(nextDraft);
        }
        return true;
      } catch (error) {
        setReviewCardError(
          error instanceof Error ? error.message : "Could not save this card.",
        );
        return false;
      } finally {
        setReviewCardSaving(false);
      }
    })();

    reviewCardSavePromise.current = save;
    try {
      return await save;
    } finally {
      if (reviewCardSavePromise.current === save) reviewCardSavePromise.current = null;
    }
  }, []);

  const flushReviewCardEdits = useCallback(async (): Promise<boolean> => {
    if (reviewCardSavePromise.current) {
      const previous = await reviewCardSavePromise.current;
      if (!previous) return false;
    }
    return saveReviewCardDraft();
  }, [saveReviewCardDraft]);

  flushReviewCardEditsRef.current = flushReviewCardEdits;

  const scheduleReviewCardSave = useCallback(() => {
    if (reviewCardSaveTimer.current !== null) {
      window.clearTimeout(reviewCardSaveTimer.current);
    }
    reviewCardSaveTimer.current = window.setTimeout(() => {
      reviewCardSaveTimer.current = null;
      void flushReviewCardEdits();
    }, 700);
  }, [flushReviewCardEdits]);

  const handleReviewCardField = useCallback(
    (patch: Partial<Pick<ReviewCardDraft, "question" | "answer">>) => {
      const current = reviewCardDraftRef.current;
      if (!current) return;
      const next = { ...current, ...patch, dirty: true };
      reviewCardDraftRef.current = next;
      setReviewCardDraft(next);
      setReviewCardError(null);
      scheduleReviewCardSave();
    },
    [scheduleReviewCardSave],
  );

  const handleReviewCardBlur = useCallback(() => {
    if (reviewCardSaveTimer.current !== null) {
      window.clearTimeout(reviewCardSaveTimer.current);
      reviewCardSaveTimer.current = null;
    }
    void flushReviewCardEdits();
  }, [flushReviewCardEdits]);

  const scheduleSave = useCallback(
    (doc: Doc, patch: Partial<Pick<Doc, "title" | "content" | "kind" | "hasTitle">>) => {
      const existing = pendingSave.current;
      if (existing && existing.id !== doc.id) void flushPending();

      const baseRevision =
        existing && existing.id === doc.id ? existing.baseRevision : (doc.revision ?? "");
      const mergedPatch = {
        ...(existing && existing.id === doc.id ? existing.patch : {}),
        ...patch,
      };

      if (existing) window.clearTimeout(existing.timer);
      const timer = window.setTimeout(() => {
        const pending = pendingSave.current;
        if (pending && pending.timer === timer) {
          pendingSave.current = null;
          void commitPending(pending);
        }
      }, 650);

      pendingSave.current = {
        id: doc.id,
        patch: mergedPatch,
        baseRevision,
        timer,
      };
    },
    [commitPending, flushPending],
  );

  const touchDoc = useCallback(
    (doc: Doc, patch: Partial<Pick<Doc, "title" | "content" | "kind" | "hasTitle">>) => {
      setDocs((previous) =>
        previous.map((item) =>
          item.id === doc.id
            ? { ...item, ...patch, updatedAt: new Date().toISOString() }
            : item,
        ),
      );
      setSaveError(null);
      setSaveState("saving");
      scheduleSave(doc, patch);
    },
    [scheduleSave],
  );

  const setDocumentTitle = useCallback(
    (doc: Doc, selectedText: string) => {
      const normalized = selectedText.replace(/\s+/g, " ").trim();
      if (!normalized) return;
      const title =
        normalized.length > 120 ? `${normalized.slice(0, 119).trimEnd()}…` : normalized;
      touchDoc(doc, { title, hasTitle: true });
    },
    [touchDoc],
  );

  const setDocumentProcessed = useCallback(
    async (doc: Doc) => {
      setDocMenu(null);
      try {
        const flushed = await flushPending();
        if (!flushed) return;
        const fresh = await getDocument(doc.id);
        const updated = await updateDocument(fresh.id, {
          processed: !fresh.processed,
          baseRevision: fresh.revision,
        });
        setDocs((previous) =>
          previous.map((item) => (item.id === updated.id ? updated : item)),
        );
        setServiceOnline(true);
        setTreeNotice(
          updated.processed
            ? `Marked “${documentTitle(updated, "Untitled")}” as processed. It stays in the library and is excluded from review.`
            : `Returned “${documentTitle(updated, "Untitled")}” to review.`,
        );
        void refreshReviewCount();
      } catch (error) {
        setTreeNotice(
          error instanceof Error
            ? error.message
            : "Could not update the processed state.",
        );
      }
    },
    [flushPending, refreshReviewCount],
  );

  const createDoc = useCallback(async (parentId: string | null = null) => {
    try {
      await flushPending();
      const created = await createDocument({
        kind: "Note",
        parentId,
      });
      setServiceOnline(true);
      setLoadError(null);
      setSaveError(null);
      setSaveState("saved");
      setDocs((previous) => [created, ...previous]);
      setActiveId(created.id);
      setMode("write");
      setQuery("");
      if (parentId) expandDocumentPath(parentId);
      setEditorFocusToken((value) => value + 1);
    } catch (error) {
      setServiceOnline(false);
      setLoadError(
        error instanceof Error ? error.message : "Could not create the document.",
      );
    }
  }, [expandDocumentPath, flushPending]);

  const openDocMenu = useCallback(
    (event: ReactMouseEvent<HTMLButtonElement>, doc: Doc) => {
      event.preventDefault();
      event.stopPropagation();
      if (docMenu?.id === doc.id) {
        setDocMenu(null);
        return;
      }
      setCardMenu(null);
      const rect = event.currentTarget.getBoundingClientRect();
      const width = 210;
      const height = 150;
      const left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8));
      const top =
        rect.bottom + 6 + height > window.innerHeight
          ? Math.max(8, rect.top - height - 6)
          : rect.bottom + 6;
      setDocMenu({ id: doc.id, left, top });
    },
    [docMenu],
  );

  const openCardMenu = useCallback(
    (event: ReactMouseEvent<HTMLButtonElement>, card: Card) => {
      event.preventDefault();
      event.stopPropagation();
      if (cardMenu?.id === card.id) {
        setCardMenu(null);
        return;
      }
      setDocMenu(null);
      const rect = event.currentTarget.getBoundingClientRect();
      const width = 210;
      const height = 96;
      const left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8));
      const top =
        rect.bottom + 6 + height > window.innerHeight
          ? Math.max(8, rect.top - height - 6)
          : rect.bottom + 6;
      setCardMenu({ id: card.id, left, top });
    },
    [cardMenu],
  );

  const toggleSettingsMenu = useCallback(() => {
    if (settingsMenu) {
      setSettingsMenu(null);
      return;
    }
    const rect = settingsButtonRef.current?.getBoundingClientRect();
    if (!rect) return;
    const width = 228;
    const left = Math.max(
      8,
      Math.min(rect.right - width, window.innerWidth - width - 8),
    );
    setDocMenu(null);
    setSettingsMenu({
      left,
      bottom: window.innerHeight - rect.top + 7,
    });
  }, [settingsMenu]);

  const reloadActive = useCallback(() => {
    if (!externalDoc) return;
    const pending = pendingSave.current;
    if (pending && pending.id === externalDoc.id) {
      window.clearTimeout(pending.timer);
      pendingSave.current = null;
    }
    setDocs((previous) =>
      previous.map((doc) => (doc.id === externalDoc.id ? externalDoc : doc)),
    );
    setActiveId(externalDoc.id);
    setSaveState("saved");
    setSaveError(null);
    setExternalDoc(null);
    setExtractError(null);
    setEditorResetToken((value) => value + 1);
  }, [externalDoc]);

  const refreshFromDisk = useCallback(async () => {
    const seq = ++refreshSeq.current;
    try {
      const [fresh, collection, freshHighlights] = await Promise.all([
        listDocuments(),
        getCollection().catch(() => null),
        listHighlights().catch(() => null),
      ]);
      if (seq !== refreshSeq.current) return;
      setServiceOnline(true);
      if (freshHighlights) setHighlights(freshHighlights);
      if (collection) {
        setCollectionName(collection.name);
        setCollectionRevision(collection.revision);
      }
      const active = docsRef.current.find((doc) => doc.id === activeIdRef.current);
      const freshActive = fresh.find((doc) => doc.id === activeIdRef.current);
      const busy =
        active !== undefined &&
        (pendingSave.current?.id === active.id || savingIds.current.has(active.id));

      if (active && freshActive && busy) {
        refreshQueued.current = true;
        setDocs((previous) =>
          previous.map((doc) =>
            doc.id === active.id
              ? doc
              : (fresh.find((candidate) => candidate.id === doc.id) ?? doc),
          ),
        );
        return;
      }

      if (active && freshActive && active.revision !== freshActive.revision) {
        setExternalDoc(freshActive);
        setSaveState("conflict");
        setDocs((previous) =>
          previous.map((doc) =>
            doc.id === active.id
              ? doc
              : (fresh.find((candidate) => candidate.id === doc.id) ?? doc),
          ),
        );
        return;
      }

      setDocs(fresh);
    } catch {
      setServiceOnline(false);
    }
  }, []);

  useEffect(() => {
    refreshRunner.current = () => {
      void refreshFromDisk();
    };
  }, [refreshFromDisk]);

  const applyAgentEdit = useCallback(
    async (edit: ChatEdit) => {
      if (edit.target === "cards" || edit.action === "cards") {
        void refreshCardCount();
        return;
      }
      try {
        const [fresh, freshHighlights] = await Promise.all([
          getDocument(edit.docId),
          listHighlights().catch(() => null),
        ]);
        if (freshHighlights) setHighlights(freshHighlights);
        setDocs((previous) => {
          const exists = previous.some((doc) => doc.id === fresh.id);
          return exists
            ? previous.map((doc) => (doc.id === fresh.id ? fresh : doc))
            : [fresh, ...previous];
        });
        const busy =
          pendingSave.current?.id === fresh.id || savingIds.current.has(fresh.id);
        if (activeIdRef.current === fresh.id) {
          setExternalDoc(busy ? fresh : null);
          setSaveState(busy ? "conflict" : "saved");
          if (!busy) {
            setExtractError(null);
            setEditorResetToken((value) => value + 1);
          }
        }
        setServiceOnline(true);
      } catch {
        void refreshFromDisk();
      }
    },
    [refreshCardCount, refreshFromDisk],
  );

  useEffect(() => {
    const source = new EventSource(apiUrl("/api/events"));
    source.addEventListener("ready", () => setServiceOnline(true));
    source.addEventListener("change", () => {
      void refreshFromDisk();
    });
    source.onerror = () => setServiceOnline(false);
    return () => source.close();
  }, [refreshFromDisk]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const modifier = event.metaKey || event.ctrlKey;
      const target = event.target as HTMLElement | null;
      const typing =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable);

      if (modifier && event.key.toLowerCase() === "n") {
        event.preventDefault();
        void createDoc();
        return;
      }

      if (event.key === "Escape") {
        setExtractError(null);
        setDocMenu(null);
        setSettingsMenu(null);
        setProjectDeleteTarget(null);
        setProjectDeleteError(null);
        setProjectSkillError(null);
        setModelOpen(false);
        setModelError(null);
        return;
      }

      if (modifier && !typing && event.key.toLowerCase() === "k") {
        event.preventDefault();
        searchRef.current?.focus();
        return;
      }

      if (modifier && event.altKey && event.key.toLowerCase() === "b") {
        event.preventDefault();
        setPanels((previous) => ({ ...previous, right: !previous.right }));
        return;
      }

      if (modifier && !typing && event.key.toLowerCase() === "b") {
        event.preventDefault();
        setPanels((previous) => ({ ...previous, left: !previous.left }));
        return;
      }

      if (!modifier && !typing && event.key === "/") {
        event.preventDefault();
        searchRef.current?.focus();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [createDoc]);

  useEffect(() => {
    const onProcessedShortcut = (event: KeyboardEvent) => {
      if (
        event.key !== "Enter" ||
        !(event.ctrlKey || event.metaKey) ||
        !event.shiftKey ||
        event.altKey ||
        event.repeat ||
        event.isComposing
      ) {
        return;
      }
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) {
        return;
      }
      const doc = mode === "review" ? reviewDoc : mode === "write" ? activeDoc : null;
      if (!doc) return;
      event.preventDefault();
      event.stopPropagation();
      void setDocumentProcessed(doc);
    };

    window.addEventListener("keydown", onProcessedShortcut, true);
    return () => window.removeEventListener("keydown", onProcessedShortcut, true);
  }, [activeDoc, mode, reviewDoc, setDocumentProcessed]);

  const selectedVisibleKeys = useMemo(
    () => new Set(selectableEntries.map((entry) => entry.key)),
    [selectableEntries],
  );
  const selectedHiddenCount = useMemo(
    () => [...selectedKeys].filter((key) => !selectedVisibleKeys.has(key)).length,
    [selectedKeys, selectedVisibleKeys],
  );
  const selectedRootNodes = useMemo(() => {
    const roots: LibraryNode[] = [];
    const visit = (node: LibraryNode, parentSelected: boolean) => {
      const selected = selectedKeys.has(node.key);
      if (selected && !parentSelected && node.kind !== "collection") roots.push(node);
      for (const child of node.children) visit(child, parentSelected || selected);
    };
    for (const child of libraryTree.children) visit(child, false);
    return roots;
  }, [libraryTree, selectedKeys]);
  const bulkDeleteInfo = useMemo(() => {
    if (!bulkDelete) return null;
    const roots = bulkDelete.keys
      .map((key) => libraryNodeByKey.get(key) ?? null)
      .filter((node): node is LibraryNode => node !== null && node.kind !== "collection");
    const affected = new Set<string>();
    for (const node of roots) {
      for (const key of librarySubtreeKeys(node)) affected.add(key);
    }
    const documents: Doc[] = [];
    const cards: Card[] = [];
    let rootsWithChildren = 0;
    for (const node of roots) {
      if (node.children.length > 0) rootsWithChildren += 1;
    }
    for (const key of affected) {
      const node = libraryNodeByKey.get(key);
      if (!node) continue;
      if (node.kind === "document") documents.push(node.doc);
      else if (node.kind === "card") cards.push(node.card);
    }
    return { roots, documents, cards, rootsWithChildren };
  }, [bulkDelete, libraryNodeByKey]);

  const openBulkDelete = useCallback(() => {
    if (selectedKeys.size === 0) return;
    setBulkDelete({ keys: [...selectedKeys] });
    setBulkDeleteError(null);
  }, [selectedKeys]);

  const performBulkDelete = useCallback(async () => {
    if (!bulkDeleteInfo || bulkDeleting) return;
    setBulkDeleting(true);
    setBulkDeleteError(null);

    const removedDocuments = new Set<string>();
    const removedCards = new Set<string>();

    try {
      const [documentSaved, cardSaved] = await Promise.all([
        flushPending(),
        flushCardEditorRef.current(),
      ]);
      if (!documentSaved || !cardSaved) {
        throw new Error("Save the open editor before deleting items.");
      }

      for (const document of bulkDeleteInfo.documents) {
        try {
          await deleteDocument(document.id);
          removedDocuments.add(document.id);
        } catch (error) {
          if (error instanceof ApiError && error.status === 404) {
            removedDocuments.add(document.id);
            continue;
          }
          throw error;
        }
      }
      const latestCards = bulkDeleteInfo.cards.length > 0 ? await listCards() : [];
      const latestCardRevisions = new Map(
        latestCards.map((card) => [card.id, card.revision]),
      );
      for (const card of bulkDeleteInfo.cards) {
        try {
          await deleteCard(
            card.id,
            latestCardRevisions.get(card.id) ?? card.revision,
          );
          removedCards.add(card.id);
        } catch (error) {
          if (error instanceof ApiError && error.status === 404) {
            removedCards.add(card.id);
            continue;
          }
          throw error;
        }
      }

      setServiceOnline(true);
      setTreeNotice(
        `Deleted ${removedDocuments.size} ${
          removedDocuments.size === 1 ? "document" : "documents"
        } and ${removedCards.size} ${removedCards.size === 1 ? "card" : "cards"}.`,
      );
      setBulkDelete(null);
      setSelectedKeys(new Set());
      setSelectionAnchor(null);
    } catch (error) {
      setServiceOnline(error instanceof ApiError);
      const message = error instanceof Error ? error.message : "Could not delete the selected items.";
      setBulkDeleteError(message);
      setTreeNotice(message);
      setBulkDelete(null);
      setSelectedKeys(new Set());
      setSelectionAnchor(null);
    } finally {
      const remainingDocs = docsRef.current.filter((document) => !removedDocuments.has(document.id));
      const remainingCards = cards.filter((card) => !removedCards.has(card.id));
      if (removedDocuments.size > 0) {
        setDocs(remainingDocs);
        setHighlights((previous) =>
          previous.filter(
            (highlight) =>
              !removedDocuments.has(highlight.parentId) &&
              !removedDocuments.has(highlight.childId),
          ),
        );
      }
      if (removedCards.size > 0) setCards(remainingCards);
      if (removedDocuments.has(activeIdRef.current)) {
        const nextActive = remainingDocs[0]?.id ?? "";
        setActiveId(nextActive);
        if (!nextActive) setMode("write");
      }
      if (focusCardId && removedCards.has(focusCardId)) setFocusCardId(null);
      setExternalDoc((previous) =>
        previous && (removedDocuments.has(previous.id) || removedCards.has(previous.id))
          ? null
          : previous,
      );
      if (
        (mode === "review" || mode === "cards") &&
        (removedDocuments.has(activeIdRef.current) || removedCards.size > 0)
      ) {
        leaveReview();
      }
      if (removedDocuments.has(activeIdRef.current)) {
        setActiveId(remainingDocs[0]?.id ?? "");
      }
      if (removedCards.size > 0 && focusCardId && removedCards.has(focusCardId)) {
        setFocusCardId(null);
        if (mode === "cards") setMode("write");
      }
      setBulkDeleting(false);
      void refreshCardCount();
      void refreshReviewCount();
    }
  }, [
    bulkDeleteInfo,
    bulkDeleting,
    cards,
    focusCardId,
    flushCardEditorRef,
    flushPending,
    leaveReview,
    mode,
    refreshCardCount,
    refreshReviewCount,
  ]);

  const moveSelectedTo = useCallback(
    async (target: LibraryNode, rootKeys?: string[]) => {
      const roots = (rootKeys ?? selectedRootNodes.map((node) => node.key))
        .map((key) => libraryNodeByKey.get(key) ?? null)
        .filter((node): node is LibraryNode => node !== null && node.kind !== "collection");
      if (roots.length === 0) return;
      const affected = new Set<string>();
      for (const node of roots) {
        for (const key of librarySubtreeKeys(node)) affected.add(key);
      }
      if (target.kind !== "collection" && affected.has(target.key)) {
        setTreeNotice("An item cannot be moved into its own branch.");
        return;
      }
      const parentId = target.kind === "collection" ? COLLECTION_ROOT_ID : target.id;
      const [documentSaved, cardSaved] = await Promise.all([
        flushPending(),
        flushCardEditorRef.current(),
      ]);
      if (!documentSaved || !cardSaved) {
        setTreeNotice("Save the open editor before moving items.");
        return;
      }

      const freshDocs = new Map<string, Doc>();
      const freshCards = new Map<string, Card>();
      try {
        await Promise.all(
          roots
            .filter((node): node is Extract<LibraryNode, { kind: "document" }> => node.kind === "document")
            .map(async (node) => {
              freshDocs.set(node.doc.id, await getDocument(node.doc.id));
            }),
        );
        if (roots.some((node) => node.kind === "card")) {
          for (const card of await listCards()) freshCards.set(card.id, card);
        }
      } catch (error) {
        setTreeNotice(
          error instanceof Error ? error.message : "Could not refresh the selected items.",
        );
        return;
      }

      const updatedDocs = new Map<string, Doc>();
      const updatedCards = new Map<string, Card>();
      let errorMessage: string | null = null;

      for (const node of roots) {
        try {
          if (node.kind === "document") {
            const updated = await updateDocument(node.doc.id, {
              parentId,
              baseRevision: freshDocs.get(node.doc.id)?.revision ?? node.doc.revision,
            });
            updatedDocs.set(updated.id, updated);
          } else if (node.kind === "card") {
            const updated = await updateCard(node.card.id, {
              parentId,
              baseRevision: freshCards.get(node.card.id)?.revision ?? node.card.revision,
            });
            updatedCards.set(updated.id, updated);
          }
        } catch (error) {
          errorMessage =
            error instanceof Error ? error.message : "Could not move the selected items.";
          break;
        }
      }

      if (updatedDocs.size > 0) {
        setDocs((previous) =>
          previous.map((document) => updatedDocs.get(document.id) ?? document),
        );
      }
      if (updatedCards.size > 0) {
        setCards((previous) =>
          previous.map((card) => updatedCards.get(card.id) ?? card),
        );
      }

      if (errorMessage) {
        setServiceOnline(true);
        setTreeNotice(errorMessage);
        void refreshCardCount();
        return;
      }

      setServiceOnline(true);
      setSelectedKeys(new Set());
      setSelectionAnchor(null);
      if (target.kind !== "collection") expandDocumentPath(target.id);
      if (target.kind === "collection") {
        setTreeNotice(
          `Moved ${roots.length} ${
            roots.length === 1 ? "item" : "items"
          } to the collection root.`,
        );
      } else {
        const destination = (
          target.kind === "document"
            ? documentTitle(target.doc, "Untitled")
            : target.card.question
        ).replace(/[.!?]+$/, "");
        setTreeNotice(
          `Moved ${roots.length} ${
            roots.length === 1 ? "item" : "items"
          } under “${destination}”.`,
        );
      }
      void refreshCardCount();
    },
    [
      expandDocumentPath,
      flushCardEditorRef,
      flushPending,
      libraryNodeByKey,
      refreshCardCount,
      selectedRootNodes,
    ],
  );

  const handleLibraryDragStart = useCallback(
    (event: ReactDragEvent<HTMLDivElement>, node: LibraryNode) => {
      if (node.kind === "collection") {
        event.preventDefault();
        return;
      }
      const target = event.target;
      if (
        target instanceof Element &&
        target.closest(".doc-caret, .doc-options, .collection-rename")
      ) {
        event.preventDefault();
        return;
      }
      const roots = selectedKeys.has(node.key) ? selectedRootNodes : [node];
      if (roots.length === 0) return;
      const keys = roots.map((root) => root.key);
      draggingKeysRef.current = keys;
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", node.key);
    },
    [selectedKeys, selectedRootNodes],
  );

  const handleLibraryDragOver = useCallback(
    (event: ReactDragEvent<HTMLDivElement>, target: LibraryNode) => {
      const keys = draggingKeysRef.current;
      if (keys.length === 0) return;
      const valid = keys.every((key) => {
        const root = libraryNodeByKey.get(key);
        return root ? !librarySubtreeKeys(root).has(target.key) : false;
      });
      if (!valid) {
        event.dataTransfer.dropEffect = "none";
        return;
      }
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      setDropTargetKey(target.key);
    },
    [libraryNodeByKey],
  );

  const handleLibraryDrop = useCallback(
    (event: ReactDragEvent<HTMLDivElement>, target: LibraryNode) => {
      event.preventDefault();
      event.stopPropagation();
      setDropTargetKey(null);
      const keys = draggingKeysRef.current;
      draggingKeysRef.current = [];
      if (keys.length === 0) return;
      void moveSelectedTo(target, keys);
    },
    [moveSelectedTo],
  );

  const handleLibraryDragEnd = useCallback(() => {
    draggingKeysRef.current = [];
    setDropTargetKey(null);
  }, []);

  const openCollectionRename = useCallback(() => {
    setCollectionDraft(collectionName);
    setCollectionRenameError(null);
    setCollectionRenameOpen(true);
  }, [collectionName]);

  const saveCollectionRename = useCallback(async () => {
    const name = collectionDraft.trim();
    if (!name) {
      setCollectionRenameError("A collection name is required.");
      return;
    }
    setCollectionRenaming(true);
    setCollectionRenameError(null);
    try {
      const collection = await renameCollection(name, collectionRevision ?? undefined);
      setCollectionName(collection.name);
      setCollectionRevision(collection.revision);
      setCollectionRenameOpen(false);
      setTreeNotice(`Collection renamed to “${collection.name}”.`);
      setServiceOnline(true);
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        const current = (error.payload as { current?: { name?: unknown; revision?: unknown } })
          .current;
        if (typeof current?.name === "string" && typeof current.revision === "string") {
          setCollectionName(current.name);
          setCollectionRevision(current.revision);
        }
      }
      setCollectionRenameError(
        error instanceof Error ? error.message : "Could not rename the collection.",
      );
    } finally {
      setCollectionRenaming(false);
    }
  }, [collectionDraft, collectionRevision]);

  const openModelSettings = useCallback(() => {
    setModelForm((current) => ({
      baseUrl: modelStatus?.baseUrl ?? current.baseUrl,
      model: modelStatus?.model ?? current.model,
      apiKey: "",
    }));
    setModelError(null);
    setModelOptions([]);
    setModelListState("idle");
    setModelListMessage("");
    setForgetConfirm(false);
    setModelOpen(true);
  }, [modelStatus]);

  const closeModelSettings = useCallback(() => {
    setModelOpen(false);
    setModelError(null);
    setModelOptions([]);
    setModelListState("idle");
    setModelListMessage("");
    setForgetConfirm(false);
    setModelForm((current) => ({ ...current, apiKey: "" }));
  }, []);

  const handleLoadModels = useCallback(async () => {
    if (modelListState === "loading") return;
    if (!modelForm.baseUrl.trim()) {
      setModelListState("error");
      setModelListMessage("Enter a base URL first.");
      return;
    }

    setModelListState("loading");
    setModelListMessage("");
    try {
      const result = await listModels({
        baseUrl: modelForm.baseUrl,
        apiKey: modelForm.apiKey,
      });
      setModelOptions(result.models);
      setModelListState(result.ok ? "ready" : "error");
      setModelListMessage(
        result.ok
          ? `${result.models.length} model${result.models.length === 1 ? "" : "s"} available.`
          : result.message ?? "Could not load models. Enter a model ID manually.",
      );
    } catch (error) {
      setModelOptions([]);
      setModelListState("error");
      setModelListMessage(
        error instanceof Error
          ? error.message
          : "Could not load models. Enter a model ID manually.",
      );
    }
  }, [modelForm.baseUrl, modelForm.apiKey, modelListState]);

  const handleConnectModel = useCallback(async () => {
    if (connecting) return;
    if (!modelForm.baseUrl.trim() || !modelForm.model.trim()) {
      setModelError("A base URL and model name are required.");
      return;
    }

    setConnecting(true);
    setModelError(null);
    try {
      const status = await connectModel({
        baseUrl: modelForm.baseUrl,
        model: modelForm.model,
        apiKey: modelForm.apiKey,
      });
      setModelStatus(status);
      setModelOpen(false);
      setForgetConfirm(false);
      setModelForm((current) => ({ ...current, apiKey: "" }));
    } catch (error) {
      setModelError(error instanceof Error ? error.message : "Could not connect to the model.");
    } finally {
      setConnecting(false);
    }
  }, [connecting, modelForm]);

  const handleDisconnectModel = useCallback(async () => {
    if (connecting) return;
    setConnecting(true);
    setModelError(null);
    try {
      setModelStatus(await disconnectModel());
      setModelForm((current) => ({ ...current, apiKey: "" }));
      setModelOptions([]);
      setModelListState("idle");
      setModelListMessage("");
      setForgetConfirm(false);
    } catch (error) {
      setModelError(error instanceof Error ? error.message : "Could not disconnect the model.");
    } finally {
      setConnecting(false);
    }
  }, [connecting]);

  const sendMessage = useCallback(
    (override?: string) => {
      const text = (override ?? draft).trim();
      if (!text || thinking) return;
      if (!modelStatus?.connected) {
        openModelSettings();
        return;
      }

      const userMessage: ChatMessage = {
        id: makeId("msg"),
        role: "user",
        text,
        at: new Date().toISOString(),
      };
      const assistantId = makeId("msg");
      const history = messages
        .filter((message) => message.text.trim() && !message.streaming)
        .slice(-8)
        .map((message) => ({ role: message.role, text: message.text }));

      const controller = new AbortController();
      chatAbortRef.current = controller;

      setMessages((previous) => [
        ...previous,
        userMessage,
        {
          id: assistantId,
          role: "assistant",
          text: "",
          at: new Date().toISOString(),
          citations: [],
          mode: "agent",
          toolTrace: [],
          edits: [],
          streaming: true,
        },
      ]);
      setDraft("");
      setThinking(true);

      void streamChat(
        {
          question: text,
          activeDocId: activeId || undefined,
          history,
        },
        (event) => {
          if (event.event === "meta") {
            setMessages((previous) =>
              previous.map((message) =>
                message.id === assistantId
                  ? {
                      ...message,
                      mode: event.data.mode,
                      citations: event.data.citations.map((citation) => ({
                        label: citation.fileName,
                        docId: citation.docId,
                        index: citation.index,
                        heading: citation.heading,
                        quote: citation.quote,
                      })),
                      streaming: true,
                    }
                  : message,
              ),
            );
            return;
          }

          if (event.event === "delta") {
            setMessages((previous) =>
              previous.map((message) =>
                message.id === assistantId
                  ? { ...message, text: message.text + event.data.text }
                  : message,
              ),
            );
            return;
          }

          if (event.event === "tool") {
            if (event.data.phase === "start") {
              const start = event.data;
              setMessages((previous) =>
                previous.map((message) =>
                  message.id === assistantId
                    ? {
                        ...message,
                        toolTrace: [
                          ...(message.toolTrace ?? []),
                          {
                            id: start.id,
                            name: start.name,
                            label: start.label,
                            status: "running",
                          },
                        ],
                      }
                    : message,
                ),
              );
            } else {
              const result = event.data;
              setMessages((previous) =>
                previous.map((message) =>
                  message.id === assistantId
                    ? {
                        ...message,
                        toolTrace: (message.toolTrace ?? []).map((item) =>
                          item.id === result.id
                            ? {
                                ...item,
                                status: result.ok ? "done" : "error",
                                summary: result.summary,
                              }
                            : item,
                        ),
                      }
                    : message,
                ),
              );
            }
            return;
          }

          if (event.event === "edit") {
            const edit: ChatEdit = { ...event.data };
            setMessages((previous) =>
              previous.map((message) =>
                message.id === assistantId
                  ? {
                      ...message,
                      edits: [...(message.edits ?? []), edit],
                    }
                  : message,
              ),
            );
            void applyAgentEdit(edit);
            return;
          }

          if (event.event === "sources") {
            setMessages((previous) =>
              previous.map((message) =>
                message.id === assistantId
                  ? {
                      ...message,
                      citations: event.data.citations.map((citation) => ({
                        label: citation.fileName,
                        docId: citation.docId,
                        index: citation.index,
                        heading: citation.heading,
                        quote: citation.quote,
                      })),
                    }
                  : message,
              ),
            );
            return;
          }

          if (event.event === "error") {
            setMessages((previous) =>
              previous.map((message) =>
                message.id === assistantId
                  ? {
                      ...message,
                      text: message.text
                        ? `${message.text}\n\n> **The agent stopped:** ${event.data.message}`
                        : `**The assistant could not answer.**\n\n${event.data.message}`,
                      toolTrace: (message.toolTrace ?? []).map((item) =>
                        item.status === "running" ? { ...item, status: "error" } : item,
                      ),
                      mode: "error",
                      streaming: false,
                    }
                  : message,
              ),
            );
            setThinking(false);
            return;
          }

          if (event.event === "done") {
            setMessages((previous) =>
              previous.map((message) =>
                message.id === assistantId
                  ? {
                      ...message,
                      text:
                        message.text.trim() ||
                        "The assistant returned an empty response.",
                      streaming: false,
                    }
                  : message,
              ),
            );
            setThinking(false);
          }
        },
        controller.signal,
      )
        .then(() => {
          setThinking(false);
          setMessages((previous) =>
            previous.map((message) =>
              message.id === assistantId && message.streaming
                ? {
                    ...message,
                    streaming: false,
                    text:
                      message.text.trim() ||
                      "The answer ended before the assistant finished.",
                    mode: message.text.trim() ? message.mode : "error",
                  }
                : message,
            ),
          );
        })
        .catch((error: unknown) => {
          if (error instanceof DOMException && error.name === "AbortError") {
            setMessages((previous) =>
              previous.map((message) =>
                message.id === assistantId
                  ? {
                      ...message,
                      text: message.text.trim() || "Stopped.",
                      toolTrace: (message.toolTrace ?? []).map((item) =>
                        item.status === "running" ? { ...item, status: "error" } : item,
                      ),
                      streaming: false,
                    }
                  : message,
              ),
            );
            setThinking(false);
            return;
          }
          setMessages((previous) =>
            previous.map((message) =>
              message.id === assistantId
                ? {
                    ...message,
                    text: message.text.trim()
                      ? `${message.text}\n\n> **The agent stopped:** ${
                          error instanceof Error ? error.message : "The request failed."
                        }`
                      : `**The assistant could not answer.**\n\n${
                          error instanceof Error ? error.message : "The request failed."
                        }`,
                    toolTrace: (message.toolTrace ?? []).map((item) =>
                      item.status === "running" ? { ...item, status: "error" } : item,
                    ),
                    mode: "error",
                    streaming: false,
                  }
                : message,
            ),
          );
          setThinking(false);
        })
        .finally(() => {
          if (chatAbortRef.current === controller) chatAbortRef.current = null;
        });
    },
    [activeId, applyAgentEdit, draft, messages, modelStatus, openModelSettings, thinking],
  );

  const stopChat = useCallback(() => {
    chatAbortRef.current?.abort();
  }, []);

  const openCitation = useCallback((docId?: string) => {
    if (!docId) return;
    setActiveId(docId);
    setMode("write");
  }, []);

  const handleUndoEdit = useCallback(
    async (edit: ChatEdit) => {
      if (edit.undone || edit.undoing) return;
      const isCards = edit.target === "cards" || edit.action === "cards";
      const busy =
        pendingSave.current?.id === edit.docId || savingIds.current.has(edit.docId);
      if (busy && !isCards) {
        setSaveError("Finish the current document save before undoing an agent edit.");
        return;
      }
      setMessages((previous) =>
        previous.map((message) =>
          message.edits?.some((item) => item.id === edit.id)
            ? {
                ...message,
                edits: message.edits.map((item) =>
                  item.id === edit.id ? { ...item, undoing: true } : item,
                ),
              }
            : message,
        ),
      );

      try {
        const result = isCards ? null : await undoEdit(edit.id);
        setMessages((previous) =>
          previous.map((message) =>
            message.edits?.some((item) => item.id === edit.id)
              ? {
                  ...message,
                  edits: message.edits.map((item) =>
                    item.id === edit.id
                      ? { ...item, undoing: false, undone: true }
                      : item,
                  ),
                }
              : message,
          ),
        );

        if (isCards) {
          await undoCardBatch(edit.id);
        } else if (result?.document) {
          setDocs((previous) =>
            previous.map((doc) => (doc.id === result.document?.id ? result.document : doc)),
          );
          if (activeIdRef.current === result.document.id) {
            setExternalDoc(null);
            setExtractError(null);
            setSaveState("saved");
            setEditorResetToken((value) => value + 1);
          }
        } else {
          const remaining = docsRef.current.filter((doc) => doc.id !== edit.docId);
          setDocs(remaining);
          setHighlights((previous) =>
            previous.filter(
              (highlight) =>
                highlight.childId !== edit.docId && highlight.parentId !== edit.docId,
            ),
          );
          if (activeIdRef.current === edit.docId) {
            setActiveId(remaining[0]?.id ?? "");
            if (remaining.length === 0) setMode("write");
          }
          setExternalDoc((current) => (current?.id === edit.docId ? null : current));
        }

        setServiceOnline(true);
        setSaveError(null);
        setExtractError(null);
        if (isCards) void refreshCardCount();
        else void refreshReviewCount();
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : "Could not undo this edit.";
        setMessages((previous) =>
          previous.map((message) =>
            message.edits?.some((item) => item.id === edit.id)
              ? {
                  ...message,
                  edits: message.edits.map((item) =>
                    item.id === edit.id
                      ? { ...item, undoing: false, undone: false }
                      : item,
                  ),
                }
              : message,
          ),
        );
        setSaveError(errorMessage);
        setExtractError(errorMessage);
      }
    },
    [refreshCardCount, refreshReviewCount],
  );

  const extractTopic = useCallback(async (selected: { text: string; heading: string }) => {
    const inReview = mode === "review";
    const sourceDoc = inReview ? reviewDoc : activeDoc;
    if (!sourceDoc || extracting || cardDrafting) return;
    const sourceId = sourceDoc.id;
    setExtracting(true);
    setExtractError(null);
    setExtractNotice(null);
    try {
      const saved = await flushPending();
      if (!saved) {
        setExtractError("Could not save the source before extracting.");
        return;
      }
      const fresh = await getDocument(sourceId);
      const extracted = await extractDocument(sourceId, {
        quote: selected.text,
        heading: selected.heading || undefined,
        baseRevision: fresh.revision,
      });
      const created = extracted.document;
      setServiceOnline(true);
      setSaveError(null);
      setSaveState("saved");
      setExternalDoc(null);
      setDocs((previous) => [created, ...previous.filter((doc) => doc.id !== created.id)]);
      setHighlights((previous) => [
        ...previous.filter((highlight) => highlight.id !== extracted.highlight.id),
        extracted.highlight,
      ]);
      setActiveId(sourceId);
      if (!inReview) setMode("write");
      setQuery("");
      expandDocumentPath(sourceId);
      window.getSelection()?.removeAllRanges();
      setExtractNotice({
        id: created.id,
        label: documentTitle(created, "Extract"),
      });
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        setServiceOnline(true);
        if (error.payload.document) {
          setExternalDoc(error.payload.document);
          setSaveState("conflict");
        }
        setExtractError("The source changed on disk. Reload it before extracting.");
      } else {
        if (error instanceof ApiError) setServiceOnline(true);
        else setServiceOnline(false);
        setExtractError(
          error instanceof Error ? error.message : "Could not extract the selection.",
        );
      }
    } finally {
      setExtracting(false);
    }
  }, [activeDoc, cardDrafting, expandDocumentPath, extracting, flushPending, mode, reviewDoc]);

  const makeCardsFromSelection = useCallback(async (selected: { text: string; heading: string }) => {
    if (!activeDoc || extracting || cardDrafting) return;
    if (!modelStatus?.connected) {
      openModelSettings();
      return;
    }

    const sourceId = activeDoc.id;
    setCardDrafting(true);
    setCardDraftError(null);
    try {
      const saved = await flushPending();
      if (!saved) {
        setCardDraftError("Could not save the source before making cards.");
        return;
      }
      const fresh = await getDocument(sourceId);
      if (!fresh.revision) {
        setCardDraftError("The source has no current revision. Reload it and try again.");
        return;
      }
      const result = await draftCards({
        sourceId,
        baseRevision: fresh.revision,
        quote: selected.text,
        heading: selected.heading || undefined,
      });
      setServiceOnline(true);
      setCardDraftNotice({
        batchId: result.batch.id,
        count: result.cards.length,
        sourceLabel: result.source.label,
      });
      await refreshCardCount();
      expandDocumentPath(sourceId);
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        setServiceOnline(true);
        if (error.payload.document) {
          setExternalDoc(error.payload.document);
          setSaveState("conflict");
        }
        setCardDraftError("The source changed on disk. Reload it before making cards.");
      } else {
        if (error instanceof ApiError) setServiceOnline(true);
        else setServiceOnline(false);
        setCardDraftError(
          error instanceof Error ? error.message : "Could not make cards from the selection.",
        );
      }
    } finally {
      setCardDrafting(false);
    }
  }, [
    activeDoc,
    cardDrafting,
    expandDocumentPath,
    extracting,
    flushPending,
    modelStatus?.connected,
    openModelSettings,
    refreshCardCount,
  ]);

  const makeCardsFromExtract = useCallback(async () => {
    if (
      !activeDoc ||
      activeDoc.kind !== "Topic" ||
      !activeDoc.parentId ||
      extracting ||
      cardDrafting
    ) {
      return;
    }
    if (!modelStatus?.connected) {
      openModelSettings();
      return;
    }

    const sourceId = activeDoc.id;
    setCardDrafting(true);
    setCardDraftError(null);
    try {
      const saved = await flushPending();
      if (!saved) {
        setCardDraftError("Could not save the extract before making cards.");
        return;
      }
      const fresh = await getDocument(sourceId);
      if (!fresh.revision) {
        setCardDraftError("The extract has no current revision. Reload it and try again.");
        return;
      }
      const result = await generateExtractCards({
        sourceId,
        baseRevision: fresh.revision,
      });
      setServiceOnline(true);
      setCardDraftNotice({
        batchId: result.batch?.id ?? null,
        count: result.cards.length,
        sourceLabel: result.source.label,
      });
      await refreshCardCount();
      if (result.cards.length > 0) expandDocumentPath(sourceId);
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        setServiceOnline(true);
        if (error.payload.document) {
          setExternalDoc(error.payload.document);
          setSaveState("conflict");
        }
        setCardDraftError("The extract changed on disk. Reload it before making cards.");
      } else {
        if (error instanceof ApiError) setServiceOnline(true);
        else setServiceOnline(false);
        setCardDraftError(
          error instanceof Error ? error.message : "Could not make cards from this extract.",
        );
      }
    } finally {
      setCardDrafting(false);
    }
  }, [
    activeDoc,
    cardDrafting,
    expandDocumentPath,
    extracting,
    flushPending,
    modelStatus?.connected,
    openModelSettings,
    refreshCardCount,
  ]);

  const undoCardDraft = useCallback(async () => {
    if (!cardDraftNotice?.batchId || undoingCardDraft) return;
    setUndoingCardDraft(true);
    setCardDraftError(null);
    try {
      await undoCardBatch(cardDraftNotice.batchId);
      setCardDraftNotice(null);
      await refreshCardCount();
      setServiceOnline(true);
    } catch (error) {
      if (error instanceof ApiError) setServiceOnline(true);
      else setServiceOnline(false);
      setCardDraftError(
        error instanceof Error ? error.message : "Could not undo the card batch.",
      );
    } finally {
      setUndoingCardDraft(false);
    }
  }, [cardDraftNotice, refreshCardCount, undoingCardDraft]);

  const readEditorSelection = useCallback((): { text: string; heading: string } | null => {
    const editor = document.querySelector(".mu-editor");
    const selection = window.getSelection();
    if (
      !editor ||
      !selection ||
      selection.isCollapsed ||
      selection.rangeCount === 0
    ) {
      return null;
    }

    const range = selection.getRangeAt(0);
    if (!editor.contains(range.commonAncestorContainer)) return null;

    const text = selection.toString().replace(/\s+/g, " ").trim();
    if (text.length < 2) return null;

    let heading = "";
    for (const node of Array.from(editor.querySelectorAll("h1, h2, h3, h4, h5, h6"))) {
      if (
        node.compareDocumentPosition(range.startContainer) &
        Node.DOCUMENT_POSITION_FOLLOWING
      ) {
        heading =
          (node.textContent ?? "").replace(/^#{1,6}\s*/, "").trim() || heading;
      }
    }

    return { text, heading };
  }, []);

  useEffect(() => {
    const onExtractShortcut = (event: KeyboardEvent) => {
      if (
        !event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.isComposing ||
        event.repeat ||
        event.key.toLowerCase() !== "x"
      ) {
        return;
      }
      const selected = readEditorSelection();
      if (!selected) return;
      // Muya's clipboard listener cuts a multi-block selection on any
      // non-modifier keydown, so this must run before its document listener.
      event.preventDefault();
      event.stopPropagation();
      if (!activeDoc || extracting) return;
      void extractTopic(selected);
    };

    window.addEventListener("keydown", onExtractShortcut, true);
    return () => window.removeEventListener("keydown", onExtractShortcut, true);
  }, [activeDoc, extractTopic, extracting, readEditorSelection]);

  const showDesktopContextMenu = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      const bridge = window.desktop;
      if (!bridge?.showContextMenu) return;
      const target = event.target;
      if (!(target instanceof Element)) return;

      const docRow = target.closest("[data-doc-id]") as HTMLElement | null;
      const cardRow = target.closest("[data-card-id]") as HTMLElement | null;
      const editor = target.closest(".mu-editor") as HTMLElement | null;
      const isEditor = Boolean(editor);
      const isEditable = Boolean(target.closest("input, textarea, [contenteditable='true']"));
      const article = target.closest(".markdown") as HTMLElement | null;
      const isChat = Boolean(target.closest(".messages"));
      if (!docRow && !cardRow && !isEditor && !isEditable && !article && !isChat) return;

      event.preventDefault();

      const card = cardRow
        ? (cards.find((item) => item.id === cardRow.dataset.cardId) ?? null)
        : null;
      const doc = cardRow
        ? null
        : docRow
          ? (docs.find((item) => item.id === docRow.dataset.docId) ?? null)
          : mode === "review"
            ? reviewDoc
            : activeDoc;
      const parentId = card
        ? card.id
        : docRow && doc
          ? doc.id
          : null;
      const selection = window.getSelection();
      let text = selection?.toString().replace(/\s+/g, " ").trim() ?? "";
      let heading = "";
      const selectionScope = article ?? editor;
      if (selectionScope) {
        const range =
          selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
        if (
          !selection ||
          !range ||
          !selectionScope.contains(range.commonAncestorContainer)
        ) {
          text = "";
        } else {
          for (const node of Array.from(
            selectionScope.querySelectorAll("h1, h2, h3, h4, h5, h6"),
          )) {
            if (
              node.compareDocumentPosition(range.startContainer) &
              Node.DOCUMENT_POSITION_FOLLOWING
            ) {
              heading =
                (node.textContent ?? "").replace(/^#{1,6}\s*/, "").trim() ||
                heading;
            }
          }
        }
      }

      const kind: DesktopContextKind = cardRow
        ? "library-card"
        : docRow
          ? docRow.dataset.collectionRoot === "true"
            ? "library-card"
            : "library"
          : isEditor
            ? "editor"
            : isEditable
              ? "editable"
              : article
                ? "document"
                : "chat";

      const payload: DesktopContextPayload = {
        kind,
        docId: doc?.id,
        cardId: card?.id,
        label: card
          ? card.question
          : doc
            ? documentTitle(doc, "Untitled")
            : "",
        fileName: doc?.fileName,
        selection: text,
        heading,
        processed: doc?.processed,
      };

      void bridge
        .showContextMenu(payload)
        .then((command) => {
          if (!command) return;
          switch (command) {
            case "new-document":
              void createDoc(parentId);
              break;
            case "new-card":
              openNewCardUnder(parentId);
              break;
            case "delete":
              if (doc) {
                setDocMenu(null);
                setBulkDelete({ keys: [`document:${doc.id}`] });
                setBulkDeleteError(null);
              }
              break;
            case "delete-card":
              if (card) {
                setBulkDelete({ keys: [`card:${card.id}`] });
                setBulkDeleteError(null);
              }
              break;
            case "toggle-processed":
              if (doc) void setDocumentProcessed(doc);
              break;
            case "extract":
              if (doc && text) void extractTopic({ text, heading });
              break;
            case "set-title":
              if (doc && text) setDocumentTitle(doc, text);
              break;
            case "cards":
              if (text) void makeCardsFromSelection({ text, heading });
              break;
            case "search":
              if (text) {
                setPanels((previous) => ({ ...previous, left: true }));
                setQuery(text.slice(0, 160));
                window.requestAnimationFrame(() => searchRef.current?.focus());
              }
              break;
          }
        })
        .catch((error) => {
          console.error("Desktop context menu failed.", error);
        });
    },
    [
      activeDoc,
      cards,
      createDoc,
      docs,
      extractTopic,
      makeCardsFromSelection,
      mode,
      openNewCardUnder,
      reviewDoc,
      setDocumentProcessed,
      setDocumentTitle,
    ],
  );

  const resizePanelBy = useCallback((side: PanelSide, delta: number) => {
    setPanelWidths((current) => {
      const next =
        side === "left"
          ? { left: current.left + delta, right: current.right }
          : { left: current.left, right: current.right + delta };
      return clampPanelWidths(next.left, next.right);
    });
  }, []);

  const beginPanelResize = useCallback(
    (side: PanelSide, event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      event.currentTarget.setPointerCapture(event.pointerId);
      resizeDrag.current = {
        side,
        startX: event.clientX,
        left: panelWidths.left,
        right: panelWidths.right,
      };
      setResizingSide(side);
    },
    [panelWidths],
  );

  const movePanelResize = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const drag = resizeDrag.current;
      if (!drag) return;
      event.preventDefault();
      const delta = event.clientX - drag.startX;
      setPanelWidths(
        clampPanelWidths(
          drag.side === "left" ? drag.left + delta : drag.left,
          drag.side === "right" ? drag.right - delta : drag.right,
        ),
      );
    },
    [],
  );

  const endPanelResize = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!resizeDrag.current) return;
      resizeDrag.current = null;
      setResizingSide(null);
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    },
    [],
  );

  const resetPanelWidth = useCallback((side: PanelSide) => {
    setPanelWidths((current) =>
      clampPanelWidths(
        side === "left" ? PANEL_DEFAULT_WIDTHS.left : current.left,
        side === "right" ? PANEL_DEFAULT_WIDTHS.right : current.right,
      ),
    );
  }, []);

  const handleResizeKeyDown = useCallback(
    (side: PanelSide, event: ReactKeyboardEvent<HTMLDivElement>) => {
      const step = event.shiftKey ? 40 : 16;
      if (event.key === "Home" || event.key === "End") {
        event.preventDefault();
        const limit = PANEL_LIMITS[side];
        setPanelWidths((current) =>
          clampPanelWidths(
            side === "left"
              ? event.key === "Home"
                ? limit.min
                : limit.max
              : current.left,
            side === "right"
              ? event.key === "Home"
                ? limit.min
                : limit.max
              : current.right,
          ),
        );
        return;
      }
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      const direction = event.key === "ArrowLeft" ? -1 : 1;
      resizePanelBy(side, side === "left" ? direction * step : -direction * step);
    },
    [resizePanelBy],
  );

  return (
    <div
      className={appClass}
      style={appStyle}
      onContextMenu={showDesktopContextMenu}
    >
      <aside
        id="library-panel"
        className="panel panel-left"
        aria-label="Library sidebar"
      >
        <header className="panel-head">
          <div className="brand">
            <BrandMark />
            <div className="brand-copy">
              <div className="wordmark">
                knowledge <span>os</span>
              </div>
              <div className="brand-sub">local library</div>
            </div>
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={() => setPanels((previous) => ({ ...previous, left: false }))}
            aria-label="Close library sidebar"
            title="Close library (Ctrl+B)"
          >
            <Icon name="chevronLeft" size={15} />
          </button>
        </header>

        <div className="panel-body">
          <div className="search-box">
            <Icon name="search" size={13} />
            <input
              ref={searchRef}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  setQuery("");
                  event.currentTarget.blur();
                }
              }}
              placeholder="Search library"
              aria-label="Search documents and cards"
              spellCheck={false}
            />
            {query ? (
              <button
                type="button"
                className="search-clear"
                onClick={() => {
                  setQuery("");
                  searchRef.current?.focus();
                }}
                aria-label="Clear search"
              >
                <Icon name="x" size={11} />
              </button>
            ) : (
              <kbd>/</kbd>
            )}
          </div>

          <div className="list-head">
            <span className="eyebrow">Library</span>
            <span className="list-count">
              {query
                ? `${selectableEntries.length} found`
                : `${docs.length} docs · ${cards.length} cards`}
            </span>
          </div>

          {selectedKeys.size > 0 && (
            <div className="selection-bar" role="status">
              <span>
                {selectedKeys.size} selected
                {selectedHiddenCount > 0
                  ? ` (${selectedHiddenCount} hidden)`
                  : ""}
              </span>
              <button type="button" className="selection-delete" onClick={openBulkDelete}>
                <Icon name="trash" size={12} />
                Delete
              </button>
              <button
                type="button"
                className="selection-clear"
                onClick={clearLibrarySelection}
                aria-label="Clear selection"
              >
                Clear
              </button>
            </div>
          )}

          {treeNotice && (
            <div className="tree-notice" role="status">
              <span>{treeNotice}</span>
              <button type="button" onClick={() => setTreeNotice(null)} aria-label="Dismiss">
                <Icon name="x" size={11} />
              </button>
            </div>
          )}

          <nav className="doc-list" aria-label="Library" onScroll={() => {
            setDocMenu(null);
            setCardMenu(null);
          }}>
            {loading ? (
              <div className="list-loading">Opening library…</div>
            ) : libraryEntries.length === 0 ? (
              <div className="list-empty">
                <Icon name="search" size={17} />
                <p>{query ? `No library items match “${query}”.` : "No items yet."}</p>
                {query ? (
                  <button type="button" onClick={() => setQuery("")}>
                    Clear search
                  </button>
                ) : (
                  <button type="button" onClick={() => void createDoc()}>
                    Create one
                  </button>
                )}
              </div>
            ) : (
              <>
                {libraryEntries.map((entry) => {
                  if (entry.kind === "collection") {
                    const isCollapsed = collapsed.has(entry.key);
                    const isDropTarget = dropTargetKey === entry.key;
                    return (
                      <div
                        className={`doc-row is-collection${isDropTarget ? " is-drop-target" : ""}`}
                        key={entry.key}
                        data-collection-root="true"
                        onDragOver={(event) => handleLibraryDragOver(event, entry)}
                        onDragLeave={() => setDropTargetKey(null)}
                        onDrop={(event) => handleLibraryDrop(event, entry)}
                      >
                        <span className="doc-caret-slot">
                          {entry.children.length > 0 ? (
                            <button
                              type="button"
                              className={`doc-caret ${isCollapsed ? "" : "is-open"}`}
                              onClick={() => toggleCollapsed(entry.key)}
                              aria-label={`${isCollapsed ? "Expand" : "Collapse"} collection`}
                              aria-expanded={!isCollapsed}
                              title={isCollapsed ? "Expand collection" : "Collapse collection"}
                            >
                              <Icon name="chevronRight" size={11} />
                            </button>
                          ) : null}
                        </span>
                        <button
                          type="button"
                          className="doc-item is-collection"
                          onClick={() => {
                            if (entry.children.length > 0) {
                              toggleCollapsed(entry.key);
                            }
                          }}
                          title={entry.name}
                        >
                          <span className="collection-mark" aria-hidden="true">
                            <Icon name="folder" size={13} />
                          </span>
                          <span className="doc-copy">
                            <span className="doc-name">{entry.name}</span>
                          </span>
                        </button>
                        <button
                          type="button"
                          className="doc-options collection-rename"
                          onClick={openCollectionRename}
                          aria-label="Rename collection"
                          title="Rename collection"
                        >
                          <Icon name="pencil" size={13} />
                        </button>
                      </div>
                    );
                  }

                  if (entry.kind === "card") {
                    const label = entry.card.question;
                    const hasChildren = entry.children.length > 0;
                    const isCollapsed = collapsed.has(entry.card.id);
                    const isSelected = selectedKeys.has(entry.key);
                    const isDropTarget = dropTargetKey === entry.key;
                    return (
                      <div
                        className={`doc-row is-card${isSelected ? " is-selected" : ""}${
                          isDropTarget ? " is-drop-target" : ""
                        }`}
                        key={entry.key}
                        data-card-id={entry.card.id}
                        draggable
                        onDragStart={(event) => handleLibraryDragStart(event, entry)}
                        onDragOver={(event) => handleLibraryDragOver(event, entry)}
                        onDragLeave={() => setDropTargetKey(null)}
                        onDrop={(event) => handleLibraryDrop(event, entry)}
                        onDragEnd={handleLibraryDragEnd}
                      >
                        <span
                          className="doc-caret-slot"
                          style={{ marginLeft: `${libraryIndent(entry.depth)}px` }}
                        >
                          {hasChildren ? (
                            <button
                              type="button"
                              className={`doc-caret ${isCollapsed ? "" : "is-open"}`}
                              onClick={() => toggleCollapsed(entry.card.id)}
                              aria-label={`${isCollapsed ? "Expand" : "Collapse"} ${label}`}
                              aria-expanded={!isCollapsed}
                              title={isCollapsed ? "Expand branch" : "Collapse branch"}
                            >
                              <Icon name="chevronRight" size={11} />
                            </button>
                          ) : null}
                        </span>
                        <button
                          type="button"
                          className={`doc-item is-card ${
                            mode === "cards" && focusCardId === entry.card.id
                              ? "is-active"
                              : ""
                          } ${isSelected ? "is-selected" : ""}`}
                          onClick={(event) => handleLibraryItemClick(event, entry)}
                          title={label}
                          data-depth={entry.depth}
                          aria-selected={isSelected}
                        >
                          <span className="card-mark" aria-hidden="true">Q</span>
                          <span className="doc-copy">
                            <span className="doc-name">{label}</span>
                          </span>
                        </button>
                        <button
                          type="button"
                          className="doc-options card-options"
                          onClick={(event) => openCardMenu(event, entry.card)}
                          aria-label={`Options for ${label}`}
                          aria-haspopup="menu"
                          aria-expanded={cardMenu?.id === entry.card.id}
                          title="Card options"
                        >
                          <Icon name="more" size={13} />
                        </button>
                      </div>
                    );
                  }

                  const { doc } = entry;
                  const label = documentTitle(doc, "Untitled");
                  const hasChildren = entry.children.length > 0;
                  const isCollapsed = collapsed.has(doc.id);
                  const isSelected = selectedKeys.has(entry.key);
                  const isDropTarget = dropTargetKey === entry.key;
                  return (
                    <div
                      className={`doc-row${isSelected ? " is-selected" : ""}${
                        isDropTarget ? " is-drop-target" : ""
                      }`}
                      key={entry.key}
                      data-doc-id={doc.id}
                      draggable
                      onDragStart={(event) => handleLibraryDragStart(event, entry)}
                      onDragOver={(event) => handleLibraryDragOver(event, entry)}
                      onDragLeave={() => setDropTargetKey(null)}
                      onDrop={(event) => handleLibraryDrop(event, entry)}
                      onDragEnd={handleLibraryDragEnd}
                    >
                      <span
                        className="doc-caret-slot"
                        style={{ marginLeft: `${libraryIndent(entry.depth)}px` }}
                      >
                        {hasChildren ? (
                          <button
                            type="button"
                            className={`doc-caret ${isCollapsed ? "" : "is-open"}`}
                            onClick={() => toggleCollapsed(doc.id)}
                            aria-label={`${isCollapsed ? "Expand" : "Collapse"} ${label}`}
                            aria-expanded={!isCollapsed}
                            title={isCollapsed ? "Expand branch" : "Collapse branch"}
                          >
                            <Icon name="chevronRight" size={11} />
                          </button>
                        ) : null}
                      </span>
                      <button
                        type="button"
                        className={`doc-item ${doc.id === activeId ? "is-active" : ""} ${
                          entry.depth > 1 ? "is-child" : ""
                        } ${doc.processed ? "is-processed" : ""} ${
                          isSelected ? "is-selected" : ""
                        }`}
                        onClick={(event) => handleLibraryItemClick(event, entry)}
                        aria-current={doc.id === activeId ? "page" : undefined}
                        aria-selected={isSelected}
                        data-depth={entry.depth}
                        title={label}
                      >
                        <span className={`kind-dot kind-${doc.kind.toLowerCase()}`} />
                        <span className="doc-copy">
                          <span className="doc-name">{label}</span>
                        </span>
                      </button>
                      <button
                        type="button"
                        className="doc-options"
                        onClick={(event) => openDocMenu(event, doc)}
                        aria-label={`Options for ${label}`}
                        aria-haspopup="menu"
                        aria-expanded={docMenu?.id === doc.id}
                        title="Document options"
                      >
                        <Icon name="more" size={13} />
                      </button>
                    </div>
                  );
                })}
                {!query && docs.length === 0 && cards.length === 0 && (
                  <div className="list-empty">
                    <Icon name="file" size={17} />
                    <p>This collection is empty.</p>
                    <button type="button" onClick={() => void createDoc()}>
                      Create a document
                    </button>
                  </div>
                )}
                {query && selectableEntries.length === 0 && (
                  <div className="list-empty">
                    <Icon name="search" size={17} />
                    <p>No items match “{query}”.</p>
                    <button type="button" onClick={() => setQuery("")}>
                      Clear search
                    </button>
                  </div>
                )}
              </>
            )}
          </nav>
        </div>

        <div className="panel-foot">
          <span className={`local-dot ${serviceOnline ? "" : "is-offline"}`} />
          <span>{serviceOnline ? "Local service" : "Service offline"}</span>
          <span className="foot-format">MD</span>
          <button
            type="button"
            ref={settingsButtonRef}
            className={`foot-settings settings-trigger${settingsMenu ? " is-open" : ""}`}
            onClick={toggleSettingsMenu}
            aria-label="Settings"
            aria-haspopup="menu"
            aria-expanded={Boolean(settingsMenu)}
            aria-controls="workspace-settings-menu"
            title="Settings"
          >
            <Icon name="settings" size={13} />
          </button>
        </div>
      </aside>

      <div
        className={`panel-resizer panel-resizer-left ${
          resizingSide === "left" ? "is-active" : ""
        }`}
        role="separator"
        aria-orientation="vertical"
        aria-controls="library-panel"
        aria-label="Resize library sidebar"
        aria-valuemin={PANEL_LIMITS.left.min}
        aria-valuemax={PANEL_LIMITS.left.max}
        aria-valuenow={panelWidths.left}
        tabIndex={0}
        title="Drag to resize the library; double-click to reset"
        onPointerDown={(event) => beginPanelResize("left", event)}
        onPointerMove={movePanelResize}
        onPointerUp={endPanelResize}
        onPointerCancel={endPanelResize}
        onLostPointerCapture={() => {
          resizeDrag.current = null;
          setResizingSide(null);
        }}
        onDoubleClick={() => resetPanelWidth("left")}
        onKeyDown={(event) => handleResizeKeyDown("left", event)}
      />

      <main className="stage" aria-label="Document workspace">
        {loadError && !loading && (
          <div className="service-banner" role="alert">
            <span>{loadError}</span>
            <button type="button" onClick={() => void loadLibrary()}>
              Retry
            </button>
          </div>
        )}

        {loading ? (
          <div className="stage-empty loading-state">
            <div className="empty-mark">
              <Icon name="spark" size={20} />
            </div>
            <h1>Opening library</h1>
            <p>Reading the local Markdown bundle…</p>
          </div>
        ) : mode === "cards" ? (
          <>
            <header className="stage-head">
              <div className="stage-top">
                <div className="stage-top-left">
                  {!panels.left && (
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => setPanels((previous) => ({ ...previous, left: true }))}
                      aria-label="Open library sidebar"
                      title="Open library (Ctrl+B)"
                    >
                      <Icon name="panelLeft" size={15} />
                    </button>
                  )}
                  <div className="crumbs">
                    <span>Card</span>
                  </div>
                </div>
                <div className="stage-top-right">
                  <button
                    type="button"
                    className="review-open"
                    onClick={() => void startReview()}
                    disabled={reviewBusy}
                    title="Review due topics and cards. Topics advance their fixed schedule; cards use FSRS grades."
                  >
                    <Icon name="clock" size={13} />
                    <span>Review</span>
                    {reviewDueTotal > 0 && (
                      <span className="review-count">{reviewDueTotal}</span>
                    )}
                  </button>
                  {!panels.right && (
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => setPanels((previous) => ({ ...previous, right: true }))}
                      aria-label="Open assistant sidebar"
                      title="Open assistant (Ctrl+Alt+B)"
                    >
                      <Icon name="spark" size={15} />
                    </button>
                  )}
                </div>
              </div>
            </header>

            <div className="stage-body card-stage">
              <CardEditor
                key={`card-editor-${focusCardId ?? "new"}`}
                onExitEdit={exitCards}
                onRegisterFlush={handleRegisterCardEditorFlush}
                onChanged={handleCardChanged}
                newCardParentId={newCardParent}
                onNewCardOpened={handleNewCardOpened}
                focusCardId={focusCardId}
              />
            </div>

            <footer className="stage-foot review-foot">
              <span className="stage-foot-left">Card · FSRS-7 · 90% retention</span>
              <span className="stage-foot-hint">
                Editing text does not change the review schedule
              </span>
            </footer>
          </>
        ) : mode === "review" ? (
          <>
            <header className="stage-head">
              <div className="stage-top">
                <div className="stage-top-left">
                  {!panels.left && (
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => setPanels((previous) => ({ ...previous, left: true }))}
                      aria-label="Open library sidebar"
                      title="Open library (Ctrl+B)"
                    >
                      <Icon name="panelLeft" size={15} />
                    </button>
                  )}
                  <div className="crumbs">
                    <span>Review</span>
                    {reviewSession && reviewSession.items.length > 0 && (
                      <span className="review-progress">
                        {reviewComplete
                          ? "complete"
                          : `${Math.min(reviewIndex + 1, reviewSession.items.length)} of ${reviewSession.items.length}${reviewEntry ? ` · ${reviewEntry.kind}` : ""}`}
                      </span>
                    )}
                  </div>
                  {reviewSourceExtracts.length > 0 && (
                    <ExtractCountBadge
                      count={reviewSourceExtracts.length}
                      stale={reviewExtractStaleCount}
                    />
                  )}
                </div>
                <div className="stage-top-right">
                  <button type="button" className="review-exit" onClick={exitReview}>
                    Exit review
                  </button>
                  {!panels.right && (
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => setPanels((previous) => ({ ...previous, right: true }))}
                      aria-label="Open assistant sidebar"
                      title="Open assistant (Ctrl+Alt+B)"
                    >
                      <Icon name="spark" size={15} />
                    </button>
                  )}
                </div>
              </div>
            </header>

            <div className="stage-body" ref={reviewBodyRef}>
              {reviewError && !reviewDoc && !cardItem ? (
                <div className="stage-empty review-empty">
                  <div className="empty-mark">
                    <Icon name="clock" size={22} />
                  </div>
                  <h1>Review unavailable</h1>
                  <p>{reviewError}</p>
                  <button
                    type="button"
                    className="new-doc empty-action"
                    onClick={() => void startReview()}
                    disabled={reviewBusy}
                  >
                    <span>Try again</span>
                  </button>
                  <button type="button" className="review-empty-back" onClick={exitReview}>
                    Back to library
                  </button>
                </div>
              ) : reviewDoc ? (
                <div className="editor-wrap review-wrap">
                  <div className="editor-column">
                    <RichEditorBoundary
                      key={reviewDoc.id}
                      fallback={
                        <div className="editor-failure">
                          <p className="editor-failure-note">
                            Rich editor unavailable. Editing as Markdown instead.
                          </p>
                          <textarea
                            className="editor editor--fallback"
                            value={reviewDoc.content}
                            onChange={(event) =>
                              touchDoc(reviewDoc, { content: event.target.value })
                            }
                            aria-label="Document content"
                            spellCheck
                          />
                        </div>
                      }
                    >
                      <Suspense
                        fallback={<div className="editor-loading">Opening rich editor…</div>}
                      >
                        <MuyaEditor
                          key={`review-${reviewDoc.id}`}
                          documentId={reviewDoc.id}
                          markdown={reviewDoc.content}
                          onChange={(content) => {
                            if (content !== reviewDoc.content) {
                              touchDoc(reviewDoc, { content });
                            }
                          }}
                        />
                      </Suspense>
                    </RichEditorBoundary>
                  </div>
                  {reviewSourceExtracts.length > 0 && (
                    <SourceExtractions
                      key={`review-${reviewDoc.id}`}
                      extracts={reviewSourceExtracts}
                      onStaleCountChange={setReviewExtractStaleCount}
                    />
                  )}
                </div>
              ) : cardItem ? (
                <div className="card-review-wrap">
                  <article className="card-review">
                    <div
                      className="card-review-source"
                      title={cardItem.card.sourceLabel}
                    >
                      <span className="card-review-source-label">
                        {cardItem.card.sourceLabel
                          ? `From ${cardItem.card.sourceLabel}`
                          : "Manual card"}
                      </span>
                    </div>
                    <div className="card-review-question">
                      <ReviewCardField
                        value={reviewCardDraft?.question ?? cardItem.card.question}
                        onChange={(question) => handleReviewCardField({ question })}
                        onBlur={handleReviewCardBlur}
                        readOnly={!cardRevealed || !reviewCardDraft}
                        label="Question"
                        maxLength={CARD_LIMITS.question}
                      />
                    </div>
                    {cardRevealed ? (
                      <div className="card-review-answer">
                        <span className="eyebrow">Answer</span>
                        <ReviewCardField
                          value={reviewCardDraft?.answer ?? cardItem.card.answer}
                          onChange={(answer) => handleReviewCardField({ answer })}
                          onBlur={handleReviewCardBlur}
                          readOnly={!reviewCardDraft}
                          label="Answer"
                          maxLength={CARD_LIMITS.answer}
                        />
                        {(reviewCardSaving || reviewCardError || reviewCardDraft?.dirty) && (
                          <p
                            className={`card-review-edit-state${
                              reviewCardError ? " is-error" : ""
                            }`}
                            role="status"
                          >
                            {reviewCardError ??
                              (reviewCardSaving ? "Saving…" : "Unsaved changes")}
                          </p>
                        )}
                        {cardGraded && cardGradeResult ? (
                          <div className="card-grade-done" role="status">
                            <span>
                              Graded {CARD_GRADE_LABELS[cardGradeResult.grade]} · next
                              review {formatCardDue(cardGradeResult.schedule.dueAt)}
                            </span>
                          </div>
                        ) : (
                          <div className="card-grade-panel">
                            <span className="eyebrow">How well did you recall it?</span>
                            <div className="card-grade-grid">
                              {cardPreviews.map((preview) => (
                                <button
                                  key={preview.grade}
                                  type="button"
                                  className={`card-grade card-grade--${preview.grade}`}
                                  onClick={() => void gradeCard(preview.grade)}
                                  disabled={cardBusy || cardGraded}
                                >
                                  <span>{CARD_GRADE_LABELS[preview.grade]}</span>
                                  <small>{formatGradeInterval(preview.intervalDays)}</small>
                                </button>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="card-reveal"
                        onClick={revealCard}
                        disabled={cardBusy}
                      >
                        Show answer
                      </button>
                    )}
                  </article>
                </div>
              ) : (
                <div className="stage-empty review-empty">
                  <div className="empty-mark">
                    <Icon name="clock" size={22} />
                  </div>
                  <h1>{reviewSession ? "All clear for today" : "Opening review…"}</h1>
                  <p>
                    {reviewSession
                      ? reviewNextSummary ||
                        "New topics and cards will appear here when they are due."
                      : "Loading due topics and cards…"}
                  </p>
                  {reviewSession && (
                    <button type="button" className="new-doc empty-action" onClick={exitReview}>
                      <span>Back to library</span>
                    </button>
                  )}
                </div>
              )}
            </div>

            <footer className="stage-foot review-foot">
              <span className="stage-foot-left">
                {reviewError ? (
                  <span className="review-error">{reviewError}</span>
                ) : reviewCardError ? (
                  <span className="review-error">{reviewCardError}</span>
                ) : cardError ? (
                  <span className="review-error">{cardError}</span>
                ) : reviewDoc && reviewItem ? (
                  <span className="review-topic-meta">
                    <span
                      className={`save-state ${saveState}`}
                      title={saveError ?? undefined}
                    >
                      {saveState === "saving"
                        ? "Saving…"
                        : saveState === "error"
                          ? "Save failed"
                          : saveState === "conflict"
                            ? "Changed on disk"
                            : "Saved"}
                    </span>
                    <span>
                      Topic · Opened automatically · next review{" "}
                      {formatReviewDate(reviewItem.due)}
                    </span>
                  </span>
                ) : cardItem ? (
                  <span>
                    {cardGraded
                      ? "Card graded · schedule updated"
                      : cardRevealed
                        ? reviewCardSaving
                          ? "Saving card…"
                          : reviewCardDraft?.dirty
                            ? "Unsaved card changes"
                            : "Editable · choose Again, Hard, Good, or Easy"
                        : "Card · answer hidden · grade after revealing"}
                  </span>
                ) : reviewNextSummary ? (
                  <span>{reviewNextSummary}</span>
                ) : (
                  <span>No topics or cards scheduled.</span>
                )}
              </span>
              <span className="review-actions">
                {reviewIndex > 0 && (
                  <button
                    type="button"
                    className="review-prev"
                    onClick={previousReview}
                    disabled={reviewBusy || cardBusy}
                  >
                    Back
                  </button>
                )}
                {(!cardItem || cardGraded) && (
                  <button
                    type="button"
                    className="review-next"
                    onClick={() => {
                      if (
                        reviewSession &&
                        reviewIndex + 1 < reviewSession.items.length
                      ) {
                        nextReview();
                      } else {
                        exitReview();
                      }
                    }}
                    disabled={reviewBusy || cardBusy}
                  >
                    {reviewBusy
                      ? "Opening…"
                      : cardBusy
                        ? "Saving…"
                        : reviewSession &&
                            reviewIndex + 1 < reviewSession.items.length
                          ? reviewSession.items[reviewIndex + 1]?.kind === "card"
                            ? "Next card"
                            : "Next topic"
                          : "Done"}
                  </button>
                )}
              </span>
            </footer>
          </>
        ) : mode === "project" ? (
          <>
            <header className="stage-head">
              <div className="stage-top">
                <div className="stage-top-left">
                  {!panels.left && (
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => setPanels((previous) => ({ ...previous, left: true }))}
                      aria-label="Open library sidebar"
                      title="Open library (Ctrl+B)"
                    >
                      <Icon name="panelLeft" size={15} />
                    </button>
                  )}
                  <div className="crumbs">
                    <span>Project</span>
                    {projectLoaded && projectSkills.length > 0 && (
                      <span className="review-progress">
                        {projectSkills.length} skill{projectSkills.length === 1 ? "" : "s"}
                      </span>
                    )}
                  </div>
                </div>
                <div className="stage-top-right">
                  <button type="button" className="review-exit" onClick={exitProject}>
                    Exit project
                  </button>
                  {!panels.right && (
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => setPanels((previous) => ({ ...previous, right: true }))}
                      aria-label="Open assistant sidebar"
                      title="Open assistant (Ctrl+Alt+B)"
                    >
                      <Icon name="spark" size={15} />
                    </button>
                  )}
                </div>
              </div>
            </header>

            <div className="stage-body project-body" ref={projectBodyRef}>
              {!projectLoaded ? (
                <div className="stage-empty project-empty">
                  <div className="empty-mark">
                    <Icon name="spark" size={22} />
                  </div>
                  <h1>{projectError ? "Project unavailable" : "Opening project"}</h1>
                  <p>{projectError ?? "Reading project memory and skills…"}</p>
                  {projectError && (
                    <button
                      type="button"
                      className="new-doc empty-action"
                      onClick={() => void loadProject()}
                    >
                      <span>Try again</span>
                    </button>
                  )}
                  <button type="button" className="review-empty-back" onClick={exitProject}>
                    Back to library
                  </button>
                </div>
              ) : (
                <div className="project-wrap">
                  <header className="project-hero">
                    <span className="eyebrow">Project context</span>
                    <h1>Context that stays outside the library.</h1>
                    <p>
                      Project memory gives the assistant durable context about this project.
                      Skills give it reusable procedures. Neither is a document, a citation, or a
                      review topic.
                    </p>
                  </header>

                  {projectError && (
                    <div className="project-banner is-error" role="alert">
                      <span>{projectError}</span>
                      <button type="button" onClick={() => void loadProject()}>
                        Reload
                      </button>
                    </div>
                  )}
                  {projectNotice && (
                    <div className="project-banner is-success" role="status">
                      {projectNotice}
                    </div>
                  )}

                  <section className="project-card">
                    <div className="project-card-head">
                      <div>
                        <span className="eyebrow">Project memory</span>
                        <h2>Standing context</h2>
                      </div>
                      <span className="project-count">
                        {projectMemoryDraft.length} / {PROJECT_LIMITS.memoryChars}
                      </span>
                    </div>
                    <p className="project-hint">
                      Preferences, definitions, and standing rules for this project. The
                      assistant receives this at the start of every chat. It is not evidence and
                      it is never cited as a source.
                    </p>
                    <textarea
                      className="project-memory-input"
                      value={projectMemoryDraft}
                      onChange={(event) => setProjectMemoryDraft(event.target.value)}
                      maxLength={PROJECT_LIMITS.memoryChars}
                      placeholder="Example: In this project, “proposition” means one truth-evaluable claim. Prefer short card answers and preserve British spelling."
                      aria-label="Project memory"
                      spellCheck
                    />
                    <div className="project-card-foot">
                      <span
                        className={`project-save-state ${
                          projectMemoryDirty ? "is-dirty" : ""
                        }`}
                      >
                        {projectMemoryDirty ? "Unsaved changes" : "Saved"}
                      </span>
                      <button
                        type="button"
                        className="project-save"
                        onClick={() => void saveProjectMemory()}
                        disabled={!projectMemoryDirty || projectBusy}
                      >
                        {projectBusy ? "Saving…" : "Save memory"}
                      </button>
                    </div>
                  </section>

                  <section className="project-card project-skills-card">
                    <div className="project-card-head">
                      <div>
                        <span className="eyebrow">Skills</span>
                        <h2>Reusable procedures</h2>
                      </div>
                      <button
                        type="button"
                        className="project-new"
                        onClick={openNewProjectSkill}
                        disabled={projectBusy || projectSkillDraft !== null}
                      >
                        <Icon name="plus" size={12} />
                        <span>New skill</span>
                      </button>
                    </div>
                    <p className="project-hint">
                      The assistant sees each skill’s name and description in its prompt. It loads
                      the full instructions only when the task calls for them.
                    </p>

                    {projectSkillDraft && (
                      <div className="project-skill-editor">
                        <div className="project-skill-editor-head">
                          <div>
                            <span className="eyebrow">
                              {projectSkillDraft.id ? "Edit skill" : "New skill"}
                            </span>
                            <h3>
                              {projectSkillDraft.id
                                ? projectSkillDraft.name || "Untitled skill"
                                : "Define a procedure"}
                            </h3>
                          </div>
                          <button
                            type="button"
                            className="project-link"
                            onClick={() => {
                              setProjectSkillDraft(null);
                              setProjectSkillError(null);
                            }}
                          >
                            Cancel
                          </button>
                        </div>
                        <label className="project-field">
                          <span>Name</span>
                          <input
                            value={projectSkillDraft.name}
                            onChange={(event) =>
                              setProjectSkillDraft((current) =>
                                current ? { ...current, name: event.target.value } : current,
                              )
                            }
                            maxLength={PROJECT_LIMITS.skillNameChars}
                            placeholder="Card writing"
                            autoFocus
                          />
                        </label>
                        <label className="project-field">
                          <span>Description</span>
                          <input
                            value={projectSkillDraft.description}
                            onChange={(event) =>
                              setProjectSkillDraft((current) =>
                                current
                                  ? { ...current, description: event.target.value }
                                  : current,
                              )
                            }
                            maxLength={PROJECT_LIMITS.skillDescriptionChars}
                            placeholder="How to turn a grounded passage into review cards."
                          />
                        </label>
                        <label className="project-field">
                          <span>Instructions</span>
                          <textarea
                            value={projectSkillDraft.content}
                            onChange={(event) =>
                              setProjectSkillDraft((current) =>
                                current ? { ...current, content: event.target.value } : current,
                              )
                            }
                            maxLength={PROJECT_LIMITS.skillContentChars}
                            rows={9}
                            placeholder="Write the procedure as instructions to the assistant."
                            spellCheck
                          />
                        </label>
                        {projectSkillError && (
                          <p className="project-form-error" role="alert">
                            {projectSkillError}
                          </p>
                        )}
                        <div className="project-form-actions">
                          <button
                            type="button"
                            className="project-cancel"
                            onClick={() => {
                              setProjectSkillDraft(null);
                              setProjectSkillError(null);
                            }}
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            className="project-save"
                            onClick={() => void saveProjectSkill()}
                            disabled={projectBusy}
                          >
                            {projectBusy ? "Saving…" : "Save skill"}
                          </button>
                        </div>
                      </div>
                    )}

                    {projectSkills.length === 0 && !projectSkillDraft ? (
                      <div className="project-empty-note">
                        <Icon name="spark" size={16} />
                        <p>
                          No skills yet. Add one when you notice a procedure you repeat with the
                          assistant.
                        </p>
                      </div>
                    ) : (
                      <div className="project-skill-list">
                        {projectSkills.map((skill) => (
                          <div className="project-skill-row" key={skill.id}>
                            <div className="project-skill-copy">
                              <div className="project-skill-title">
                                <span className="project-skill-name">{skill.name}</span>
                                <span className="project-skill-id">{skill.id}</span>
                              </div>
                              <p>{skill.description || "No description."}</p>
                            </div>
                            <div className="project-skill-actions">
                              <button
                                type="button"
                                className="project-link"
                                onClick={() => void editProjectSkill(skill)}
                                disabled={projectBusy}
                              >
                                Edit
                              </button>
                              <button
                                type="button"
                                className="project-link project-skill-delete"
                                onClick={() => {
                                  setProjectDeleteError(null);
                                  setProjectDeleteTarget(skill);
                                }}
                                disabled={projectBusy}
                              >
                                Delete
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                </div>
              )}
            </div>

            <footer className="stage-foot project-foot">
              <span className="stage-foot-left">
                {projectBusy
                  ? "Saving project context…"
                  : projectMemoryDirty
                    ? "Project memory has unsaved changes."
                    : projectLoaded
                      ? "Project context saved."
                      : "Project context unavailable."}
              </span>
              <span className="stage-foot-hint">
                Outside the library · never cited as a source
              </span>
            </footer>
          </>
        ) : activeDoc ? (

          <>
            <header className="stage-head">
              <div className="stage-top">
                <div className="stage-top-left">
                  {!panels.left && (
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => setPanels((previous) => ({ ...previous, left: true }))}
                      aria-label="Open library sidebar"
                      title="Open library (Ctrl+B)"
                    >
                      <Icon name="panelLeft" size={15} />
                    </button>
                  )}
                  <div className="crumbs">
                    <span>Library</span>
                  </div>
                  {mode === "write" && sourceExtracts.length > 0 && (
                    <ExtractCountBadge
                      count={sourceExtracts.length}
                      stale={extractStaleCount}
                    />
                  )}
                </div>

                <div className="stage-top-right">
                  {mode === "write" && activeDoc.kind === "Topic" && activeDoc.parentId && (
                    <button
                      type="button"
                      className="review-open extract-cards-action"
                      onClick={() => void makeCardsFromExtract()}
                      disabled={cardDrafting || extracting}
                      title="Ask the model to turn this extract into review cards. The material decides the card count."
                    >
                      <Icon name="spark" size={13} />
                      <span>{cardDrafting ? "Making cards…" : "Make cards"}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="review-open"
                    onClick={() => void startReview()}
                    disabled={reviewBusy}
                    title="Review due topics and cards. Topics advance their fixed schedule; cards use FSRS grades."
                  >
                    <Icon name="clock" size={13} />
                    <span>Review</span>
                    {reviewDueTotal > 0 && (
                      <span className="review-count">{reviewDueTotal}</span>
                    )}
                  </button>
                  {!panels.right && (
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => setPanels((previous) => ({ ...previous, right: true }))}
                      aria-label="Open assistant sidebar"
                      title="Open assistant (Ctrl+Alt+B)"
                    >
                      <Icon name="spark" size={15} />
                    </button>
                  )}
                </div>
              </div>
            </header>

            <div className="stage-body">
              <div className="editor-wrap editor-wrap-rich">
                <div className="editor-column">
                  <RichEditorBoundary
                    fallback={
                      <div className="editor-failure">
                        <p className="editor-failure-note">
                          Rich editor unavailable. Editing as Markdown instead.
                        </p>
                        <textarea
                          className="editor editor--fallback"
                          value={activeDoc.content}
                          onChange={(event) =>
                            touchDoc(activeDoc, { content: event.target.value })
                          }
                          aria-label="Document content"
                          spellCheck
                        />
                      </div>
                    }
                  >
                    <Suspense
                      fallback={<div className="editor-loading">Opening rich editor…</div>}
                    >
                      <MuyaEditor
                        key={activeDoc.id}
                        documentId={activeDoc.id}
                        markdown={activeDoc.content}
                        resetToken={editorResetToken}
                        focusToken={editorFocusToken}
                        onChange={(content) => {
                          if (content !== activeDoc.content) {
                            touchDoc(activeDoc, { content });
                          }
                        }}
                      />
                    </Suspense>
                  </RichEditorBoundary>
                </div>
                {sourceExtracts.length > 0 && (
                  <SourceExtractions
                    key={activeDoc.id}
                    extracts={sourceExtracts}
                    onStaleCountChange={setExtractStaleCount}
                  />
                )}
              </div>
            </div>

            <footer className="stage-foot">
              <span className="stage-foot-left">
                {saveState === "conflict" ? (
                  <button
                    type="button"
                    className="save-state conflict"
                    onClick={reloadActive}
                    title="The file changed on disk. Reload the current version."
                  >
                    <span className="save-pulse" />
                    Changed on disk — Reload
                  </button>
                ) : (
                  <span
                    className={`save-state ${saveState}`}
                    title={saveError ?? undefined}
                  >
                    {saveState === "saving" ? (
                      <span className="save-pulse" />
                    ) : saveState === "error" ? (
                      <span className="error-dot" />
                    ) : (
                      <Icon name="check" size={11} />
                    )}
                    {saveState === "saving"
                      ? "Saving…"
                      : saveState === "error"
                        ? "Save failed"
                        : "Saved"}
                  </span>
                )}
              </span>
              <span className="stage-foot-hint">
                Select text · <kbd>Alt</kbd>+<kbd>X</kbd> to extract
              </span>
            </footer>
          </>
        ) : (
          <div className="stage-empty">
            <div className="empty-mark">
              <Icon name="file" size={22} />
            </div>
            <h1>The library is empty</h1>
            <p>Create a document to begin. Your words are stored as Markdown.</p>
            <button
              type="button"
              className="new-doc empty-action"
              onClick={() => void createDoc()}
            >
              <Icon name="plus" size={14} />
              <span>New document</span>
            </button>
          </div>
        )}
      </main>

      <div
        className={`panel-resizer panel-resizer-right ${
          resizingSide === "right" ? "is-active" : ""
        }`}
        role="separator"
        aria-orientation="vertical"
        aria-controls="librarian-panel"
        aria-label="Resize assistant sidebar"
        aria-valuemin={PANEL_LIMITS.right.min}
        aria-valuemax={PANEL_LIMITS.right.max}
        aria-valuenow={panelWidths.right}
        tabIndex={0}
        title="Drag to resize the assistant; double-click to reset"
        onPointerDown={(event) => beginPanelResize("right", event)}
        onPointerMove={movePanelResize}
        onPointerUp={endPanelResize}
        onPointerCancel={endPanelResize}
        onLostPointerCapture={() => {
          resizeDrag.current = null;
          setResizingSide(null);
        }}
        onDoubleClick={() => resetPanelWidth("right")}
        onKeyDown={(event) => handleResizeKeyDown("right", event)}
      />

      {settingsMenu && (
        <div
          id="workspace-settings-menu"
          className="settings-menu"
          role="menu"
          style={{ left: settingsMenu.left, bottom: settingsMenu.bottom }}
          onMouseDown={(event) => event.stopPropagation()}
        >
          <div className="settings-menu-label">Settings</div>
          <button
            type="button"
            className="settings-menu-item"
            role="menuitem"
            onClick={() => {
              setSettingsMenu(null);
              startProject();
            }}
          >
            <Icon name="spark" size={14} />
            <span className="settings-menu-copy">
              <span className="settings-menu-title">Project context</span>
              <span className="settings-menu-sub">Memory &amp; skills</span>
            </span>
          </button>
        </div>
      )}

      {collectionRenameOpen && (
        <div
          className="dialog-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !collectionRenaming) {
              setCollectionRenameOpen(false);
              setCollectionRenameError(null);
            }
          }}
        >
          <div
            className="delete-dialog collection-rename-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="collection-rename-title"
          >
            <div className="delete-dialog-head">
              <span className="delete-dialog-icon collection-rename-icon">
                <Icon name="folder" size={16} />
              </span>
              <div>
                <h2 id="collection-rename-title">Rename collection</h2>
                <p className="delete-dialog-name">
                  The name is stored in <code>index.md</code>.
                </p>
              </div>
            </div>
            <label className="collection-name-field">
              <span>Collection name</span>
              <input
                value={collectionDraft}
                onChange={(event) => setCollectionDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void saveCollectionRename();
                  }
                  if (event.key === "Escape") {
                    setCollectionRenameOpen(false);
                    setCollectionRenameError(null);
                  }
                }}
                maxLength={120}
                autoFocus
                aria-label="Collection name"
              />
            </label>
            {collectionRenameError && (
              <p className="delete-dialog-error" role="alert">
                {collectionRenameError}
              </p>
            )}
            <div className="delete-dialog-actions">
              <button
                type="button"
                className="dialog-cancel"
                onClick={() => {
                  setCollectionRenameOpen(false);
                  setCollectionRenameError(null);
                }}
                disabled={collectionRenaming}
              >
                Cancel
              </button>
              <button
                type="button"
                className="dialog-save"
                onClick={() => void saveCollectionRename()}
                disabled={collectionRenaming || !collectionDraft.trim()}
              >
                {collectionRenaming ? "Saving…" : "Save name"}
              </button>
            </div>
          </div>
        </div>
      )}

      {docMenu && menuDoc && (
        <div
          className="doc-menu"
          role="menu"
          style={{ left: docMenu.left, top: docMenu.top }}
          onMouseDown={(event) => event.stopPropagation()}
        >
          <div className="doc-menu-label">{documentTitle(menuDoc, "Untitled")}</div>
          <button
            type="button"
            className="doc-menu-process"
            role="menuitem"
            onClick={() => void setDocumentProcessed(menuDoc)}
          >
            <Icon name="check" size={13} />
            <span>{menuDoc.processed ? "Mark as unprocessed" : "Mark as processed"}</span>
          </button>
          <button
            type="button"
            className="doc-menu-delete"
            role="menuitem"
            onClick={() => {
              setDocMenu(null);
              setBulkDelete({ keys: [`document:${menuDoc.id}`] });
              setBulkDeleteError(null);
            }}
          >
            <Icon name="trash" size={13} />
            <span>Delete document</span>
          </button>
        </div>
      )}

      {cardMenu && menuCard && (
        <div
          className="doc-menu card-menu"
          role="menu"
          style={{ left: cardMenu.left, top: cardMenu.top }}
          onMouseDown={(event) => event.stopPropagation()}
        >
          <div className="doc-menu-label">{menuCard.question}</div>
          <button
            type="button"
            className="doc-menu-delete"
            role="menuitem"
            onClick={() => {
              setCardMenu(null);
              setBulkDelete({ keys: [`card:${menuCard.id}`] });
              setBulkDeleteError(null);
            }}
          >
            <Icon name="trash" size={13} />
            <span>Delete card</span>
          </button>
        </div>
      )}

      {bulkDeleteInfo && (
        <div
          className="dialog-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !bulkDeleting) {
              setBulkDelete(null);
              setBulkDeleteError(null);
            }
          }}
        >
          <div
            className="delete-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="bulk-delete-title"
            aria-describedby="bulk-delete-description"
          >
            <div className="delete-dialog-head">
              <span className="delete-dialog-icon">
                <Icon name="trash" size={16} />
              </span>
              <div>
                <h2 id="bulk-delete-title">
                  {bulkDeleteInfo.roots.length === 1
                    ? "Delete this item?"
                    : "Delete selected items?"}
                </h2>
                <p className="delete-dialog-name">
                  {bulkDeleteInfo.roots.length === 1
                    ? bulkDeleteInfo.roots[0].kind === "document"
                      ? documentTitle(bulkDeleteInfo.roots[0].doc, "Untitled")
                      : bulkDeleteInfo.roots[0].kind === "card"
                        ? bulkDeleteInfo.roots[0].card.question
                        : "Selected branch"
                    : `${bulkDeleteInfo.roots.length} selected branches`}
                </p>
              </div>
            </div>
            <p className="delete-dialog-description" id="bulk-delete-description">
              This removes {bulkDeleteInfo.documents.length}{" "}
              {bulkDeleteInfo.documents.length === 1 ? "document" : "documents"} and{" "}
              {bulkDeleteInfo.cards.length}{" "}
              {bulkDeleteInfo.cards.length === 1 ? "card" : "cards"} from this collection.
              This cannot be undone.
            </p>
            {bulkDeleteInfo.rootsWithChildren > 0 && (
              <p className="delete-dialog-note">
                {bulkDeleteInfo.rootsWithChildren === 1
                  ? "One selected item has children; all of its descendants are included."
                  : `${bulkDeleteInfo.rootsWithChildren} selected branches have children; all of their descendants are included.`}
              </p>
            )}
            {bulkDeleteError && (
              <p className="delete-dialog-error" role="alert">
                {bulkDeleteError}
              </p>
            )}
            <div className="delete-dialog-actions">
              <button
                type="button"
                className="dialog-cancel"
                onClick={() => {
                  setBulkDelete(null);
                  setBulkDeleteError(null);
                }}
                disabled={bulkDeleting}
                autoFocus
              >
                Cancel
              </button>
              <button
                type="button"
                className="dialog-delete"
                onClick={() => void performBulkDelete()}
                disabled={bulkDeleting}
              >
                {bulkDeleting
                  ? "Deleting…"
                  : bulkDeleteInfo.roots.length === 1
                    ? "Delete item"
                    : "Delete all"}
              </button>
            </div>
          </div>
        </div>
      )}

      {projectDeleteTarget && (
        <div
          className="dialog-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !projectDeleting) {
              setProjectDeleteTarget(null);
              setProjectDeleteError(null);
            }
          }}
        >
          <div
            className="delete-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="project-delete-title"
            aria-describedby="project-delete-description"
          >
            <div className="delete-dialog-head">
              <span className="delete-dialog-icon">
                <Icon name="trash" size={16} />
              </span>
              <div>
                <h2 id="project-delete-title">Delete skill?</h2>
                <p className="delete-dialog-name">{projectDeleteTarget.name}</p>
              </div>
            </div>
            <p className="delete-dialog-description" id="project-delete-description">
              This removes the skill’s Markdown file from the project. It is not part of the
              document library, and this cannot be undone.
            </p>
            {projectDeleteError && (
              <p className="delete-dialog-error" role="alert">
                {projectDeleteError}
              </p>
            )}
            <div className="delete-dialog-actions">
              <button
                type="button"
                className="dialog-cancel"
                onClick={() => {
                  setProjectDeleteTarget(null);
                  setProjectDeleteError(null);
                }}
                disabled={projectDeleting}
                autoFocus
              >
                Cancel
              </button>
              <button
                type="button"
                className="dialog-delete"
                onClick={() => void confirmDeleteProjectSkill()}
                disabled={projectDeleting}
              >
                {projectDeleting ? "Deleting…" : "Delete skill"}
              </button>
            </div>
          </div>
        </div>
      )}

      {cardDraftNotice && !cardDraftError && (
        <div className="card-toast" role="status" title={cardDraftNotice.sourceLabel}>
          <span>
            {cardDraftNotice.count > 0
              ? `Made ${cardDraftNotice.count} card${cardDraftNotice.count === 1 ? "" : "s"} from this source.`
              : "No testable claims found in this extract."}
          </span>
          {cardDraftNotice.batchId && (
            <button
              type="button"
              className="card-toast-link"
              onClick={() => void undoCardDraft()}
              disabled={undoingCardDraft}
            >
              {undoingCardDraft ? "Undoing…" : "Undo"}
            </button>
          )}
          <button
            type="button"
            className="card-toast-dismiss"
            onClick={() => setCardDraftNotice(null)}
            aria-label="Dismiss card notice"
          >
            <Icon name="x" size={11} />
          </button>
        </div>
      )}

      {extractNotice && (
        <div className="card-toast extract-created-toast" role="status" title={extractNotice.label}>
          <span>Extract created from this source.</span>
          <button
            type="button"
            className="card-toast-link"
            onClick={() => openExtract(extractNotice.id)}
          >
            Open
          </button>
          <button
            type="button"
            className="card-toast-dismiss"
            onClick={() => setExtractNotice(null)}
            aria-label="Dismiss extract notice"
          >
            <Icon name="x" size={11} />
          </button>
        </div>
      )}

      {cardDraftError && (
        <div className="extract-toast" role="alert">
          <span>{cardDraftError}</span>
          <button
            type="button"
            onClick={() => setCardDraftError(null)}
            aria-label="Dismiss card error"
          >
            <Icon name="x" size={11} />
          </button>
        </div>
      )}

      {extractError && (
        <div className="extract-toast" role="alert">
          <span>{extractError}</span>
          <button type="button" onClick={() => setExtractError(null)} aria-label="Dismiss">
            <Icon name="x" size={11} />
          </button>
        </div>
      )}

      <aside
        id="librarian-panel"
        className="panel panel-right"
        aria-label="Assistant sidebar"
      >
        <header className="panel-head chat-head">
          <div className="librarian">
            <div className="librarian-avatar">
              <Icon name="spark" size={14} />
            </div>
            <div>
              <div className="panel-title">Assistant</div>
              <div className="panel-sub">
                <span
                  className={`status-dot ${
                    modelStatus?.connected ? "" : "is-offline"
                  }`}
                />
                {modelStatus?.connected
                  ? "Tool-capable document agent"
                  : "Connect a tool-capable model"}
              </div>
            </div>
          </div>
          <div className="chat-head-actions">
            <button
              type="button"
              className="icon-btn"
              onClick={openModelSettings}
              aria-label="Model settings"
              title="Model settings"
            >
              <Icon name="settings" size={15} />
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={() => setPanels((previous) => ({ ...previous, right: false }))}
              aria-label="Close assistant sidebar"
              title="Close assistant (Ctrl+Alt+B)"
            >
              <Icon name="chevronRight" size={15} />
            </button>
          </div>
        </header>

        <div className="context-card">
          <div className="context-icon">
            <Icon name="file" size={13} />
          </div>
          <div className="context-copy">
            <span className="context-label">Reading</span>
            <span className="context-title">
              {activeDoc ? documentTitle(activeDoc, "Untitled") : "Entire library"}
            </span>
          </div>
          <button type="button" className="context-action" onClick={openModelSettings}>
            {modelStatus?.connected ? "Model" : "Connect"}
          </button>
        </div>

        <div className="messages" ref={messagesRef} role="log" aria-live="polite">
          {visibleMessages.map((message) => (
            <MessageView
              key={message.id}
              message={message}
              onCitation={openCitation}
              onUndoEdit={handleUndoEdit}
            />
          ))}

          {visibleMessages.length <= 1 && !thinking && (
            <div className="suggestions">
              <span className="eyebrow">
                {modelStatus?.connected ? "Try asking" : "Get started"}
              </span>
              {modelStatus?.connected ? (
                <>
                  <button type="button" onClick={() => sendMessage("Summarize this document")}>
                    Summarize this
                  </button>
                  <button type="button" onClick={() => sendMessage("Find related notes")}>
                    Find related notes
                  </button>
                  <button type="button" onClick={() => sendMessage("What is in my library?")}>
                    Survey the library
                  </button>
                </>
              ) : (
                <button type="button" onClick={openModelSettings}>
                  Connect a tool-capable model
                </button>
              )}
            </div>
          )}
        </div>

        <div className="composer">
          <div className="composer-box">
            <textarea
              ref={chatInputRef}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  sendMessage();
                }
              }}
              placeholder="Ask about your library or anything…"
              aria-label="Message the assistant"
              rows={1}
            />
            <div className="composer-bar">
              <span className="composer-context">
                <Icon name="spark" size={11} />
                {modelStatus?.connected ? modelStatus.model : "No model connected"}
              </span>
              <div className="composer-actions">
                {thinking ? (
                  <button
                    type="button"
                    className="stop-btn"
                    onClick={stopChat}
                    aria-label="Stop assistant"
                  >
                    Stop
                  </button>
                ) : (
                  <>
                    <span className="enter-hint">↵</span>
                    <button
                      type="button"
                      className="send-btn"
                      onClick={() => sendMessage()}
                      disabled={!draft.trim()}
                      aria-label="Send message"
                    >
                      <Icon name="send" size={14} />
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
          <p className="composer-note">
            {modelStatus?.connected
              ? modelStatus.source === "environment"
                ? "Tool-capable environment model — edits are undoable."
                : "Document agent — edits are undoable."
              : "Connect a tool-capable OpenAI-compatible model to chat."}
          </p>
        </div>
      </aside>

      {modelOpen && (
        <div
          className="dialog-backdrop"
          onMouseDown={() => {
            if (!connecting) closeModelSettings();
          }}
        >
          <form
            className="model-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="model-dialog-title"
            onMouseDown={(event) => event.stopPropagation()}
            onSubmit={(event) => {
              event.preventDefault();
              void handleConnectModel();
            }}
          >
            <div className="delete-dialog-head">
              <div className="delete-dialog-icon model-dialog-icon">
                <Icon name="spark" size={16} />
              </div>
              <div>
                <h2 id="model-dialog-title">Connect a model</h2>
                <p className="delete-dialog-name">
                  OpenAI-compatible models with tool calling. Connecting tests a
                  completion and a tool call.
                </p>
              </div>
            </div>

            <label className="model-field">
              <span>Base URL</span>
              <input
                type="url"
                value={modelForm.baseUrl}
                onChange={(event) => {
                  setModelForm((current) => ({ ...current, baseUrl: event.target.value }));
                  setModelOptions([]);
                  setModelListState("idle");
                  setModelListMessage("");
                }}
                placeholder="https://api.openai.com/v1"
                autoComplete="url"
                spellCheck={false}
                autoFocus
                disabled={connecting}
              />
            </label>

            <div className="model-field">
              <span>Model</span>
              <div className="model-field-row">
                <input
                  type="text"
                  aria-label="Model"
                  value={modelForm.model}
                  onChange={(event) =>
                    setModelForm((current) => ({ ...current, model: event.target.value }))
                  }
                  placeholder="gpt-4o-mini"
                  autoComplete="off"
                  spellCheck={false}
                  disabled={connecting}
                />
                <button
                  type="button"
                  className="model-load"
                  onClick={() => void handleLoadModels()}
                  disabled={connecting || modelListState === "loading"}
                >
                  {modelListState === "loading"
                    ? "Loading…"
                    : modelListState === "ready"
                      ? "Refresh"
                      : "Load models"}
                </button>
              </div>
              {modelOptions.length > 0 && (
                <div
                  className="model-options"
                  role="listbox"
                  aria-label="Available models"
                >
                  {modelOptions.map((model) => (
                    <button
                      key={model}
                      type="button"
                      role="option"
                      aria-selected={modelForm.model === model}
                      className={`model-option${modelForm.model === model ? " is-selected" : ""}`}
                      onClick={() =>
                        setModelForm((current) => ({ ...current, model }))
                      }
                      disabled={connecting}
                    >
                      {model}
                    </button>
                  ))}
                </div>
              )}
              {modelListMessage && (
                <span
                  className={`model-list-note${modelListState === "error" ? " is-error" : ""}`}
                  role={modelListState === "error" ? "alert" : "status"}
                >
                  {modelListMessage}
                </span>
              )}
            </div>

            <label className="model-field">
              <span>API key</span>
              <input
                type="password"
                value={modelForm.apiKey}
                onChange={(event) => {
                  setModelForm((current) => ({ ...current, apiKey: event.target.value }));
                  setModelOptions([]);
                  setModelListState("idle");
                  setModelListMessage("");
                }}
                placeholder={
                  modelStatus?.connected
                    ? "Leave blank to keep the saved key"
                    : "Required for remote endpoints"
                }
                autoComplete="new-password"
                spellCheck={false}
                disabled={connecting}
              />
            </label>

            <p className="delete-dialog-note">
              Chat messages are sent to the configured endpoint. A successful connection
              saves the base URL, model, and API key as plain JSON in the app config
              directory — not in the Markdown library. The key is never returned to the
              browser or included in chat history.
            </p>

            {modelStatus?.source === "saved" && (
              <p className="model-source-note">
                Using the saved model configuration. Leave the key blank to keep it.
              </p>
            )}

            {modelStatus?.source === "environment" && (
              <p className="model-source-note">
                Currently using the model configured in the server environment.
              </p>
            )}

            {forgetConfirm && (
              <p className="model-list-note is-error" role="alert">
                This removes the saved model and API key from this computer. Click
                “Confirm forget” to continue.
              </p>
            )}

            {modelError && (
              <p className="delete-dialog-error" role="alert">
                {modelError}
              </p>
            )}

            <div className="delete-dialog-actions model-dialog-actions">
              {modelStatus?.connected && modelStatus.source !== "environment" && (
                <button
                  type="button"
                  className="dialog-disconnect"
                  onClick={() => {
                    if (!forgetConfirm) {
                      setForgetConfirm(true);
                      return;
                    }
                    void handleDisconnectModel();
                  }}
                  disabled={connecting}
                >
                  {forgetConfirm ? "Confirm forget" : "Forget model"}
                </button>
              )}
              <button
                type="button"
                className="dialog-cancel"
                onClick={closeModelSettings}
                disabled={connecting}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="dialog-connect"
                disabled={
                  connecting ||
                  !modelForm.baseUrl.trim() ||
                  !modelForm.model.trim()
                }
              >
                {connecting
                  ? "Testing…"
                  : modelStatus?.connected
                    ? "Reconnect"
                    : "Connect"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
