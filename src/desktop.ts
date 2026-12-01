export type DesktopContextKind =
  | "library"
  | "library-card"
  | "document"
  | "editor"
  | "editable"
  | "chat";

export type DesktopContextPayload = {
  kind: DesktopContextKind;
  docId?: string;
  cardId?: string;
  label?: string;
  fileName?: string;
  selection?: string;
  heading?: string;
  processed?: boolean;
};

export type DesktopCommand =
  | "new-document"
  | "new-card"
  | "delete"
  | "delete-card"
  | "toggle-processed"
  | "extract"
  | "set-title"
  | "search"
  | "cards";

export type DesktopBridge = {
  readonly isElectron: true;
  readonly apiBase: string;
  showContextMenu(payload: DesktopContextPayload): Promise<DesktopCommand | null>;
};

declare global {
  interface Window {
    desktop?: DesktopBridge;
  }
}

export {};
