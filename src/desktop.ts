export type DesktopContextKind =
  | "library"
  | "document"
  | "editor"
  | "editable"
  | "chat";

export type DesktopContextPayload = {
  kind: DesktopContextKind;
  docId?: string;
  label?: string;
  fileName?: string;
  selection?: string;
  heading?: string;
};

export type DesktopCommand = "open" | "delete" | "extract" | "search" | "cards";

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
