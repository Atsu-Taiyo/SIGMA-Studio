import type { InkStroke, SigmaDocument } from "@/features/document";
export interface SessionTextPoint {
  blockId: string;
  offset: number;
}
export interface SessionSelection {
  anchor: SessionTextPoint;
  head: SessionTextPoint;
}
export interface RemoteSessionSelection extends SessionSelection {
  actorId: string;
  clientId?: string;
}

export interface SessionOverlayBounds {
  x: number;
  y: number;
  w: number;
  h: number;
  rotation?: number;
  pivot?: { x: number; y: number };
}

export interface SessionOverlayPresence {
  selectedShapeIds: string[];
  preview?: {
    kind: "move" | "resize" | "rotate" | "crop";
    shapes: Array<SessionOverlayBounds & { id: string }>;
  };
}

export interface RemoteSessionOverlayPresence extends SessionOverlayPresence {
  actorId: string;
  clientId: string;
  displayName: string;
  avatarSource?: string;
}

/** One saved version of a document whose versions are kept by its session's host (a shared document's server). */
export interface DocumentSessionVersionEntry {
  versionId: string;
  capturedAt: string;
  /** `auto`: kept while it was being edited. `manual`: saved by hand. `restore`: the state just before a restore. */
  kind: "auto" | "manual" | "restore";
  protectedFromAgent?: boolean;
}

/**
 * The versions a session's host keeps (#244). A shared document's versions live on its server, not in the
 * device's version history, so the history panel reads them here. Documents without it use the device's history.
 */
export interface DocumentSessionVersionHistory {
  /** Previously downloaded host versions, available before a network refresh. */
  listCached?(): Promise<DocumentSessionVersionEntry[]>;
  isOffline?(): boolean;
  /** Newest first. */
  list(): Promise<DocumentSessionVersionEntry[]>;
  get(versionId: string): Promise<SigmaDocument | null>;
  /** Whether this user may put everyone's document back to a version. Everyone may look. */
  canRestore(): boolean;
  /** Puts everyone's document back to the version. The restored document arrives as a new session. */
  restore(versionId: string): Promise<void>;
}

/** A host declined the edit before writing anything. The message is safe to show to the author. */
export class DocumentChangeRefused extends Error {}

/** Host-neutral editing authority. Public editors need neither cloud nor Yjs. */
export interface DocumentSession {
  readonly writable: boolean;
  /**
   * Not writable for a moment only: another record is taking the place of this one, and the document takes input again without
   * anyone doing something. The editor holds it like any document that is being replaced, and does not show it as one to read.
   */
  readonly replacing?: boolean;
  project(): SigmaDocument;
  /**
   * `derived`: the picture of a 3D figure. It belongs to the step that last changed the figure, whatever was done since, and a redo stays.
   * `historyGroup`: the change is one step of undo with the last step, when that step was written with the same group.
   * `coalesce`: it follows by itself from the last step (a figure goes along with its text). It belongs to that step, however late it comes, and a redo stays.
   * `pages`: the document with nothing but the new pages of the change. They are a step of their own, before what is on them:
   * others may have written there by the time when that is undone.
   */
  change(before: SigmaDocument, after: SigmaDocument, options?: { derived?: boolean; coalesce?: boolean; historyGroup?: string; pages?: SigmaDocument }): SigmaDocument;
  restore(direction: "undo" | "redo"): SigmaDocument | null;
  /** The strokes which the last undone or not yet undone step changed, when it is known to have changed nothing else. */
  nextInk?(direction: "undo" | "redo"): {
    added: InkStroke[]; removed: InkStroke[]; changed: { before: InkStroke; after: InkStroke }[];
  } | undefined;
  restoreOperations?(operationIds: string[]): Promise<boolean>;
  /**
   * Calls the listener with the proposal ids of this user's approval as soon as the session has applied
   * the approved change (after `subscribe` listeners). The host's answer to the approval request can come
   * later: it still records the proposals.
   */
  subscribeApprovals?(listener: (proposalIds: readonly string[]) => void): () => void;
  subscribe(listener: () => void): () => void;
  /**
   * The user entered a title field. A host that lists the document by its title elsewhere takes the title once the
   * returned function says the field was left, not each letter on the way.
   */
  editTitle?(): () => void;
  flush(): Promise<void>;
  exportDocument?(): Promise<SigmaDocument>;
  setSelection?(selection: SessionSelection | null): void;
  /** Current local text selection, followed through changes by the session's authority. */
  getSelection?(): SessionSelection | null;
  /**
   * Calls the listener right before the document changes from outside the editing surfaces (a peer's edit, an undo).
   * They still show the document that the offsets of `setSelection` count in: the last chance to report a selection.
   */
  subscribeBeforeUpdate?(listener: () => void): () => void;
  /** The session rejected this operation and kept the previous document. */
  subscribeUpdateFailure?(listener: (operation: "undo" | "redo" | "receive") => void): () => void;
  /** Calls the listener when an undo left a page that it would have taken away: someone else has written on it since. */
  subscribeKeptPages?(listener: () => void): () => void;
  remoteSelections?(): RemoteSessionSelection[];
  setOverlayPresence?(presence: SessionOverlayPresence | null): void;
  remoteOverlayPresence?(): RemoteSessionOverlayPresence[];
  subscribePresence?(listener: () => void): () => void;
  resolveAssetSource?(source: string): string;
  /** The asset's own bytes as a `data:` URL, for code that parses it. An `<img>` uses `resolveAssetSource`. */
  readAssetSource?(source: string): Promise<string>;
  assetSourceVersion?(): number;
  subscribeAssets?(listener: () => void): () => void;
  /** Versions kept by the host instead of the device's version history. */
  readonly versionHistory?: DocumentSessionVersionHistory;
}
export interface DocumentSessionHost {
  /** Keep a mounted detached document current until its pane is removed. */
  retainVisibleFile?(fileId: string): () => void;
  get(fileId: string): DocumentSession | undefined;
  /** Optional active-view lifecycle. Cached sessions are not necessarily being viewed. */
  setActiveFile?(fileId: string | null): void | Promise<void>;
  /** Host-neutral authority for files whose session is temporarily unavailable. */
  isReadOnly?(fileId: string): boolean;
  /** Subscribe when session availability or file authority changes. */
  subscribeAuthority?(listener: () => void): () => void;
  /**
   * Resolves once `get` returns the session of a file the library lists as shared (`shared`),
   * rereading the host's sessions if needed, or once the host has found none. Resolves at
   * once for other files. Editors await it before showing a shared file they just loaded.
   */
  attachSession?(fileId: string, shared: boolean): Promise<void>;
}
