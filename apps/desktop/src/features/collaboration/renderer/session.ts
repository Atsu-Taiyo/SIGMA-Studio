import { getDesktopBridge } from "@/lib/desktop-bridge";
import * as Y from "yjs";
import { InkHistory, InkView } from "./ink-view";
import { isEmptyInkIntent, type InkIntent } from "../model/ink-commit";
import { placeStrokesOnNewSheet } from "@/lib/ink-stash";
import type { InkStroke, SigmaDocument } from "@/features/document";
import { isPageSection } from "@/features/document/model/page-section";
import { DocumentChangeRefused } from "@/features/document-session/contracts";
import { isNotebookVersion, requiredSigmaDocVersion } from "@/features/document/model/version";
import { createCurrentLocaleTranslator } from "@/lib/i18n";
import type {
  DocumentSession,
  DocumentSessionVersionEntry,
  DocumentSessionVersionHistory,
  SessionSelection,
  RemoteSessionSelection,
  SessionOverlayPresence,
  RemoteSessionOverlayPresence,
} from "@/features/document-session/contracts";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import {
  SharedDocument,
  LOCAL_ORIGIN,
  REMOTE_ORIGIN,
} from "../model/shared-document";
import {
  fromBase64,
  toBase64,
  MAX_DOCUMENT_BYTES,
  MAX_UPDATE_BYTES,
  type SaveState,
  type MemberRole,
} from "../model/protocol";
import type {
  CollaborationBridge,
  CollaborationEvent,
  SessionInfo,
  PresenceParticipant,
  SyncDetail,
} from "../model/bridge";
import { isObject, type ObjectValue } from "../model/value";
import { listChangedFigures } from "./changed-figures";
import { putBackImages } from "./returned-images";
import { leaveWrittenPages, takeOutSparePage } from "./written-pages";
import { richText } from "../model/rich-text";
import type { PresenceState } from "../model/bridge";
import {
  MAX_PRESENCE_MESSAGE_BYTES,
  MAX_PRESENCE_PREVIEW_SHAPES,
  MAX_PRESENCE_SHAPE_IDS,
} from "../model/presence";
import { sessionCheckpoint } from "./session-checkpoint";
import { shareProjection } from "./projection";
import { textBlockComesFirst } from "./text-block-order";
import { deletedEntityIds, reassignDeletedEntityIds } from "../model/reinserted-ids";
import { settleMerge } from "../model/merged-document";
import { isWrittenAfter, separateReferences } from "../model/repeated-references";
import { createId } from "@/lib/id";
import { collaborationAvatarSource } from "../model/profile-avatar";
import { countPerformanceEvent, measurePerformance } from "@/lib/performance";

const EMPTY_ROSTER: PresenceParticipant[] = [];

/** Where an undo step keeps the 3D figures it changed, for `writeInStepOf`. */
const STEP_FIGURES = "figures";
/** The history group a step was written with (`DocumentSession.change`). */
const STEP_GROUP = "historyGroup";
type Step = Y.UndoManager["undoStack"][number];
/** A step that was taken back or done again. `keptPages`: its pages stay, as someone else has written on them, and `changed` tells whether anything else of it went. */
interface Restored { step: Step; changed: boolean; keptPages: boolean }
type ChangeOptions = NonNullable<Parameters<DocumentSession["change"]>[2]>;
const readStepFigures = (step: Step | null | undefined) => (step?.meta.get(STEP_FIGURES) ?? []) as string[];
/** Makes what `written` did a part of `step`. */
function joinStep(step: Step, written: Step): void {
  step.insertions = Y.mergeDeleteSets([step.insertions, written.insertions]);
  step.deletions = Y.mergeDeleteSets([step.deletions, written.deletions]);
}
/** Whether `step` wrote a reference that `marks` were written over. */
function wroteMarkedReference({ store }: Y.Doc, step: Step, marks: Step): boolean {
  const readReference = ({ content }: Y.Item) => content instanceof Y.ContentFormat && content.key === "reference" ? content.value as ObjectValue | null : undefined;
  // The last one before the text it is on. A mark that only ends there repeats it.
  const isOver = (item: Y.Item) => readReference(item) !== undefined && !Y.isDeleted(marks.insertions, item.id) && (!item.deleted || Y.isDeleted(marks.deletions, item.id));
  const findMarked = (mark: Y.Item) => {
    let item: Y.Item | null = mark;
    while (item.right && (item.right.deleted || !item.right.countable)) item = item.right;
    while (item && !isOver(item)) item = item.left;
    return item && readReference(item)?.id !== readReference(mark)?.id ? item : undefined;
  };
  return [...marks.insertions.clients].some(([client, ranges]) => ranges.some(({ clock, len }) => Array.from({ length: len }).some((_, index) => {
    const item = findMarked(Y.getItem(store, Y.createID(client, clock + index)));
    return Boolean(item) && Y.isDeleted(step.insertions, item!.id);
  })));
}

/**
 * What the shared document's "a deleted entity never comes back" rule did to this replica's own
 * changes (MISS R3 / R26). Both stay at zero unless a change wrote an entity under a deleted id.
 * `reassigned`: the change added the entity, so it was written under a fresh id instead of being
 * dropped. `ignored`: the change edited an entity a peer had deleted, and the edit was dropped.
 */
export const DELETED_ENTITY_WRITE_COUNTERS = {
  reassigned: "DocumentSession.deletedEntityIdReassigned",
  ignored: "DocumentSession.deletedEntityWriteIgnored",
} as const;

/** An id for an entity that takes the place of one written under a deleted id. */
function replacementEntityId(entity: ObjectValue): string {
  const type = typeof entity.type === "string" && /^[A-Za-z][A-Za-z0-9]*$/.test(entity.type) ? entity.type : "node";
  return createId(type === "paragraph" ? "p" : type);
}

/** Which character a selection point stays with when someone inserts exactly there: -1 the one before, 0 the one after. */
type SelectionSide = 0 | -1;

/**
 * A caret stays after the character before it: what was just typed here. Tied to the character after
 * it (Yjs' default), a peer typing at this very spot pushed the caret past their text, the next
 * keystroke here landed after theirs, and two people typing at one spot came out mixed ("［オ編ー集…").
 * A range keeps text inserted at either edge outside it: its start stays with the selected character
 * after it, its end with the one before it. Across blocks, offsets cannot tell the start from the end,
 * so `anchorComesFirst` reads the block order (null when unknown: both ends then stay as a caret does).
 */
function selectionSides(
  selection: SessionSelection,
  anchorComesFirst: () => boolean | null,
): { anchor: SelectionSide; head: SelectionSide } {
  const { anchor, head } = selection;
  const forward = anchor.blockId !== head.blockId
    ? anchorComesFirst()
    : anchor.offset === head.offset ? null : anchor.offset < head.offset;
  return { anchor: forward === true ? 0 : -1, head: forward === false ? 0 : -1 };
}

export class RendererDocumentSession implements DocumentSession {
  private replica: SharedDocument;
  get shared(): SharedDocument { return this.replica; }
  private undo: Y.UndoManager;
  private listeners = new Set<() => void>();
  private unreportedReceiveFailure = false;
  private updateFailureListeners = new Set<(operation: "undo" | "redo" | "receive") => void>();
  private keptPagesListeners = new Set<() => void>();
  private beforeUpdateListeners = new Set<() => void>();
  private approvalListeners = new Set<(proposalIds: readonly string[]) => void>();
  private pending: Promise<unknown> = Promise.resolve();
  private readonly pendingWrites: (() => Promise<unknown>)[] = [];
  private drainingWrites = false;
  private writeFailed = false;
  /** Input stopped while main switches the document's record (the `input` event). */
  private inputPaused: boolean;
  private activeApprovalIds?: string[];
  private kind: "manual" | "undo" | "redo" = "manual";
  private composing = false;
  private drawingNow = false;
  private ink?: InkView;
  /** The view has the ink of every layer, and every edit made here. */
  private inkShown = false;
  private readonly inkHistory = new InkHistory();
  private inkRead = 0;
  /** The handwriting was read once: the first picture of the material can have it. Without any, at once. */
  readonly firstInk: Promise<void> = Promise.resolve();
  private refreshDeferred = false;
  private sentBody?: string;
  private pairing?: InkIntent;
  /** What `sendTogether` has to send so far. */
  private together?: Uint8Array[];
  private queued: CollaborationEvent[] = [];
  private statusListeners = new Set<() => void>();
  private presenceListeners = new Set<() => void>();
  private assetListeners = new Set<() => void>();
  private participants = new Map<string, PresenceParticipant>();
  private ownClientId?: string;
  private rosterCache: PresenceParticipant[] = EMPTY_ROSTER;
  private selection: SessionSelection | null = null;
  private overlayPresence: SessionOverlayPresence | null = null;
  private lastPresence = "";
  private presenceSentAt = 0;
  private presenceTimer?: ReturnType<typeof setTimeout>;
  private pendingPresence: PresenceState | null | undefined;
  private presenceSending = false;
  private heartbeat?: ReturnType<typeof setInterval>;
  private active = false;
  private readonly aiOrigin = Symbol("approved-by-this-actor");
  // A replica-local view cache, not a server revision or an editable JSON store.
  private projectionVersion = 0;
  private projectedVersion = -1;
  private projection?: SigmaDocument;
  /**
   * Replica-local pixels for assets whose reference has not reached the main
   * journal yet. The CRDT always contains only sigma-doc-storage:// ids.
   */
  private readonly pendingAssetPreviews = new Map<string, string>();
  private readonly assetReadyVersions = new Map<string, number>();
  private assetRevision = 0;
  private destroyed = false;
  /** Ids this replica wrote under a deleted id, and the id each was written under instead. */
  private readonly reassignedEntityIds = new Map<string, string>();
  status: SaveState;
  role: MemberRole;
  /** What waits on this device: unsent edits and images, and images that stop syncing (#251). */
  syncDetail: SyncDetail | undefined;
  /**
   * 共有教材の過去の版は共有サーバーが残す (#244)。見るのは参加者全員、戻すのは編集者以上
   * (サーバーも同じ規則で断る)。戻すと参加者全員の教材が置き換わり、新しい世代のセッションで届く。
   */
  private historyOffline = false;
  private historyEntries(backups: import("../model/bridge").SharedBackup[]): DocumentSessionVersionEntry[] {
    this.historyOffline = backups.some(backup => backup.offline);
    return backups.filter(backup => Number.isFinite(Date.parse(backup.created_at))).map((backup): DocumentSessionVersionEntry => ({
      versionId: backup.id, capturedAt: backup.created_at,
      kind: backup.kind === "auto" || backup.kind === "restore" ? backup.kind : "manual",
      ...(backup.protectedFromAgent === true ? { protectedFromAgent: true } : {}),
    })).sort((a, b) => Date.parse(b.capturedAt) - Date.parse(a.capturedAt));
  }
  readonly versionHistory: DocumentSessionVersionHistory = {
    listCached: async () => this.historyEntries(await this.bridge.cachedBackups?.(this.info.binding.localFileId) ?? []),
    isOffline: () => this.historyOffline,
    list: async () => this.historyEntries(await this.bridge.backups(this.info.binding.localFileId)),
    get: async (versionId) => {
      const version = await this.bridge.version(this.info.binding.localFileId, versionId);
      return version.id === versionId ? parseSigmaDocument(version.document) : null;
    },
    canRestore: () => (this.bridge.canRestoreVersion?.(this.info.binding.localFileId) ?? true)
      && (this.role === "owner" || this.role === "admin" || this.role === "editor"),
    restore: (versionId) => this.bridge.restore(this.info.binding.localFileId, versionId),
  };
  constructor(
    readonly info: SessionInfo,
    private readonly bridge: CollaborationBridge,
    private readonly commitView: (notify: () => void) => void = notify => notify(),
    /** What was on screen of the record that this one takes the place of. It stays until the strokes of this one are read. */
    private before?: SigmaDocument,
  ) {
    this.replica = new SharedDocument(
      fromBase64(info.state, MAX_DOCUMENT_BYTES),
    );
    this.role = info.role;
    this.status = info.status;
    this.syncDetail = info.detail;
    this.inputPaused = Boolean(info.inputPaused);
    this.undo = this.trackReplica();
    if (bridge.inkState && bridge.queueInk && isNotebookVersion(this.shared.project().version)) {
      this.ink = new InkView();
      this.firstInk = this.refreshInk();
    }
  }
  private trackReplica(): Y.UndoManager {
    const undo = this.shared.createUndoManager(
      new Set([LOCAL_ORIGIN, this.aiOrigin]),
    );
    undo.on("stack-item-added", ({ stackItem }) => {
      if (this.activeApprovalIds?.length) stackItem.meta.set("approvalIds", this.activeApprovalIds);
      // What takes back a step, or does it again, changes the same figures.
      stackItem.meta.set(STEP_FIGURES, readStepFigures(this.undo.currStackItem));
    });
    this.shared.doc.on("update", (update: Uint8Array, origin: unknown) => {
      this.projectionVersion += 1;
      if (origin !== LOCAL_ORIGIN && origin !== this.undo) return;
      this.inkShown = false;
      if (this.together) this.together.push(update);
      else this.send(update);
    });
    return undo;
  }
  private send(update: Uint8Array): void {
    const { binding, journal } = this.info;
    const operationId = crypto.randomUUID();
    const kind = this.kind;
    this.sentBody = operationId;
    this.status = "local-saving";
    this.notifyStatus();
    const paired = this.pairing;
    this.enqueueWrite(() => this.bridge.update(binding.localFileId, toBase64(update), operationId, kind, binding.epoch, journal,
      ...(paired ? [paired] as const : [] as const)));
  }
  get writable(): boolean {
    return (
      this.role !== "viewer" &&
      !this.writeFailed && (!this.ink || this.ink.ready) &&
      !this.inputPaused &&
      !["permission-error", "save-error", "epoch-error"].includes(this.status)
    );
  }
  get replacing(): boolean {
    return !this.writable && this.role !== "viewer" && !this.writeFailed && !this.syncDetail?.held
      && !["permission-error", "save-error"].includes(this.status)
      // A material that is being opened has not been written to yet.
      && (!this.ink || this.ink.ready || Boolean(this.before));
  }
  /** The view of the document as it is now, when an editor has taken it. */
  get shown(): SigmaDocument | undefined { return this.projectedVersion === this.projectionVersion ? this.projection : undefined; }
  /** Stops input while main switches the document's record, or gives it back. */
  setInputPaused(paused: boolean): void {
    if (this.inputPaused === paused) return;
    const writable = this.writable;
    this.inputPaused = paused;
    if (writable !== this.writable) this.notifyDocument();
  }
  /** Resolves once every edit taken so far has reached main: true when every one of them was saved. */
  async writesSaved(): Promise<boolean> {
    await this.pending.catch(() => {});
    return !this.writeFailed && this.pendingWrites.length === 0;
  }
  editTitle(): () => void {
    const visit = crypto.randomUUID();
    const report = (editing: boolean) => void this.bridge.titleEditing?.(this.info.binding.localFileId, visit, editing).catch(() => {});
    report(true);
    return () => void this.writesSaved().then(() => report(false));
  }
  project(): SigmaDocument {
    if (this.projectedVersion !== this.projectionVersion || !this.projection) {
      this.projection = measurePerformance("DocumentSession.project", () => shareProjection(this.projection, this.readDocument()));
      this.projectedVersion = this.projectionVersion;
    }
    return this.projection;
  }
  private readDocument(): SigmaDocument {
    if (!this.ink?.ready) return (this.ink && this.before) ?? parseSigmaDocument(this.shared.project());
    const whole = this.ink.project(this.shared);
    this.inkShown ||= Boolean(whole);
    // The body can come before a chunk that it places. The last whole view stays until both are here, or until an edit made here
    // has to be seen. At first, without a connection, there may be none: what is here is shown.
    return whole ?? (this.inkShown ? this.projection! : this.ink.project(this.shared, true)!);
  }
  /** Writes all of the change, or throws and leaves the document, what is sent and the undo steps as they were (MISS.md R39). */
  change(before: SigmaDocument, after: SigmaDocument, options: ChangeOptions = {}): SigmaDocument {
    if (!this.writable) throw new Error("READ_ONLY");
    // 新しい版を要する操作は、本文と筆跡を分ける前に断る。
    if (after.version !== before.version || requiredSigmaDocVersion(after) !== before.version) throw new DocumentChangeRefused(createCurrentLocaleTranslator("chrome")("collaboration.newerFormatInSharedMaterial"));
    const { selection } = this;
    const addedAssetIds: string[] = [];
    try {
      const { pages } = options;
      if (!this.ink) return this.writeChange(before, after, addedAssetIds, options, pages && { document: pages });
      const edit = this.ink.split(before, after);
      const intent = isEmptyInkIntent(edit.intent) ? undefined : edit.intent;
      if (intent) this.undo.stopCapturing();
      this.sentBody = undefined;
      let depth = this.undo.undoStack.length;
      this.pairing = intent?.unplace.length ? intent : undefined;
      try {
        this.writeChange(edit.before, edit.after, addedAssetIds, options,
          pages && { document: this.ink.split(before, pages).after, written: () => { depth = this.undo.undoStack.length; } });
      } finally { this.pairing = undefined; }
      // What follows by itself leaves what can be redone, of the ink too.
      if (intent || (this.sentBody && !options.coalesce)) this.inkHistory.record(this.undo.undoStack.length, this.undo.undoStack.length > depth, structuredClone(intent));
      if (intent) {
        this.undo.stopCapturing();
        this.undo.redoStack.length = 0;
        this.saveInk(intent, "manual");
      }
      return this.project();
    } catch (error) {
      // An image that stays known here passes for one the others can get, and is not sent the next time.
      for (const assetId of addedAssetIds) {
        delete this.info.assets[assetId];
        this.pendingAssetPreviews.delete(assetId);
      }
      this.selection = selection;
      throw error;
    }
  }
  private saveInk(intent: InkIntent, kind: "manual" | "undo" | "redo") {
    const ink = this.ink!;
    const file = this.info.binding.localFileId;
    const pairedBody = intent.unplace.length ? this.sentBody : undefined;
    ink.saving.push(intent);
    this.inkShown = false;
    this.projectionVersion++;
    this.status = "local-saving";
    this.notifyStatus();
    this.enqueueWrite(async () => {
      await this.bridge.queueInk!(file, intent, { kind, ...(pairedBody && { pairedBody }) });
      // Keep the local intent visible until the read covering this IPC replaces it.
      await this.refreshInk(intent);
    });
  }

  private async refreshInk(saved?: InkIntent) {
    const ink = this.ink;
    if (!ink || this.destroyed) return;
    if (saved) ink.saved++;
    const read = ++this.inkRead;
    if (this.composing || this.drawingNow || ink.saving.length > ink.saved) {
      this.refreshDeferred = true;
      return;
    }
    try {
      const state = await this.bridge.inkState!(this.info.binding.localFileId);
      if (!state || this.destroyed || read !== this.inkRead) return;
      if (this.composing || this.drawingNow || ink.saving.length > ink.saved) {
        this.refreshDeferred = true;
        return;
      }
      const before = this.project();
      const ready = ink.ready;
      this.announceUpdate();
      if (ink.replace(state) || this.before) this.projectionVersion++;
      this.before = undefined;
      if (!ready || this.project() !== before) this.notifyDocument();
      this.notifyStatus();
    } catch {
      this.updateFailureListeners.forEach(listener => listener("receive"));
    }
  }

  get stashCount() { return this.ink?.stashCount ?? 0; }
  async resolveStash(place: boolean) {
    if (!this.ink || !this.stashCount || !this.writable || !this.bridge.takeInkStash) return;
    const strokes = await this.bridge.takeInkStash(this.info.binding.localFileId) as InkStroke[];
    this.ink.stashCount = 0;
    this.notifyStatus();
    // A removed layer can still own these IDs on the server.
    if (place && strokes.length) this.changeFromOutside(document => ({
      before: document, after: placeStrokesOnNewSheet(document, strokes.map(stroke => ({ ...stroke, id: createId("stroke") }))),
    }));
  }
  /** An edit which the editor does not make itself. It hears of it as of one of someone else, and it is one step to undo. */
  changeFromOutside(edit: (document: SigmaDocument) => { before: SigmaDocument; after: SigmaDocument }): void {
    this.announceUpdate();
    const { before, after } = edit(this.project());
    this.change(before, after);
    this.notifyDocument();
  }

  private writeChange(before: SigmaDocument, after: SigmaDocument, addedAssetIds: string[], { derived, coalesce, historyGroup }: ChangeOptions,
    pages?: { document: SigmaDocument; written?: () => void }): SigmaDocument {
    const next = JSON.parse(JSON.stringify(after)) as ObjectValue;
    const assets: (() => Promise<unknown>)[] = [];
    const visit = (value: unknown): void => {
      if (Array.isArray(value)) {
        value.forEach(visit);
        return;
      }
      if (!isObject(value)) return;
      if (
        isObject(value.props) &&
        typeof value.props.src === "string" &&
        value.props.src.startsWith("sigma-doc-storage://")
      )
        value.props.src = canonicalAssetSource(value.props.src);
      if (
        value.type === "image" &&
        typeof value.id === "string" &&
        isObject(value.props) &&
        typeof value.props.src === "string" &&
        value.props.src.startsWith("data:")
      ) {
        const source = value.props.src;
        const existing = Object.entries(this.info.assets).find(
          ([, preview]) => preview === source,
        );
        const assetId = existing?.[0] ?? crypto.randomUUID();
        if (existing) {
          value.props.src = `sigma-doc-storage://${assetId}`;
          Object.values(value).forEach(visit);
          return;
        }
        this.info.assets[assetId] = value.props.src;
        this.pendingAssetPreviews.set(assetId, source);
        addedAssetIds.push(assetId);
        assets.push(
          () => this.bridge.asset(
            this.info.binding.localFileId,
            assetId,
            source,
          ),
        );
        value.props.src = `sigma-doc-storage://${assetId}`;
      }
      Object.values(value).forEach(visit);
    };
    visit(next);
    // The shared document drops whatever is written under a deleted id. An entity this change adds
    // must not vanish for reusing one (a derived id, a pasted block): give it a fresh id first.
    const names = { isDeleted: deletedEntityIds(this.shared), createId: replacementEntityId, remembered: this.reassignedEntityIds };
    // Not of a change which goes into a step that is there.
    const paged = pages && !derived && !coalesce && !(historyGroup && this.isLastGroup(historyGroup)) ? JSON.parse(JSON.stringify(pages.document)) as ObjectValue : undefined;
    if (paged && pages) reassignDeletedEntityIds(before as unknown as ObjectValue, pages.document as unknown as ObjectValue, paged, names);
    const deletedWrites = reassignDeletedEntityIds(before as unknown as ObjectValue, after as unknown as ObjectValue, next, names);
    deletedWrites.reassigned.forEach(() => countPerformanceEvent(DELETED_ENTITY_WRITE_COUNTERS.reassigned));
    deletedWrites.ignored.forEach(() => countPerformanceEvent(DELETED_ENTITY_WRITE_COUNTERS.ignored));
    if (this.selection && deletedWrites.reassigned.size > 0) {
      // The editing surface reported its caret under the id it still holds.
      this.selection = { anchor: this.currentTextPoint(this.selection.anchor), head: this.currentTextPoint(this.selection.head) };
    }
    separateReferences(before as unknown as ObjectValue, next);
    const figures = listChangedFigures(before, after);
    const write = () => {
      const start = JSON.parse(JSON.stringify(before)) as ObjectValue;
      if (paged) {
        this.undo.stopCapturing();
        this.shared.change(start, paged);
        this.undo.stopCapturing();
        pages?.written?.();
      }
      this.shared.change(paged ?? start, next);
    };
    const vector = this.shared.vector();
    const isWritten = isWrittenAfter(vector);
    this.writeWhole(vector, () => {
      if (derived) this.writeInStepOf(figures, write);
      else if (historyGroup) this.writeInGroup(historyGroup, write);
      else if (coalesce) this.writeInLastStep(write);
      else write();
      // Text put at the start of a formatted part of a reference stays a run of its own, with the same reference.
      this.settleMerge((character) => !isWritten(character), this.keepInStep);
      this.project();
      if (!derived) this.noteStepFigures(figures);
      // The change names these images: they go first.
      assets.forEach((send) => this.enqueueWrite(send));
    });
    this.offerRepair();
    if (addedAssetIds.length) {
      // The update listener above appends bridge.update after the durable asset
      // write. Keep the data URL visible until both have reached main, then
      // notify only image adapters so Chromium retries the authorized URL.
      this.enqueueWrite(async () => {
        if (this.destroyed) return;
        let changed = false;
        for (const assetId of addedAssetIds)
          changed = this.pendingAssetPreviews.delete(assetId) || changed;
        if (!changed) return;
        this.notifyAssets();
      });
    }
    return this.project();
  }
  /**
   * Writes a change of a history group: into the last step when that step was written with the same group (a drag
   * saved on its way, however long it rested), else as a step that carries the group.
   */
  private writeInGroup(group: string, write: () => void): void {
    if (this.isLastGroup(group)) {
      this.writeInLastStep(write);
      return;
    }
    const { lastChange } = this.undo;
    write();
    // Nothing written leaves no step of the group: a step from before must not take in the group's next change.
    if (this.undo.lastChange !== lastChange) this.undo.undoStack.at(-1)?.meta.set(STEP_GROUP, group);
  }
  /** Whether the last step was written with this group, and takes in what the group writes next. */
  private isLastGroup(group: string): boolean { return this.undo.undoStack.at(-1)?.meta.get(STEP_GROUP) === group; }
  /** Writes a change into the last step, however long ago that was, and leaves what can be redone. Without a step it is nobody's to undo. */
  private writeInLastStep(write: () => void): void {
    const last = this.undo.undoStack.at(-1);
    this.writeApart(write, (written) => { if (last) joinStep(last, written); });
  }
  private noteStepFigures(figures: string[]): void {
    const step = this.undo.undoStack.at(-1);
    if (step && figures.length > 0) step.meta.set(STEP_FIGURES, [...new Set([...readStepFigures(step), ...figures])]);
  }
  /**
   * Writes what follows from a change of the figures into the last step that changed one of them, whatever
   * was done since, and leaves what can be redone. When no step did, it is nobody's to undo.
   */
  private writeInStepOf(figures: string[], write: () => void): void {
    this.writeApart(write, (written) => {
      const findStep = (steps: Step[]) => steps.findLast((step) => readStepFigures(step).some((id) => figures.includes(id)));
      const [done, undone] = [findStep(this.undo.undoStack), findStep(this.undo.redoStack)];
      if (done) joinStep(done, written);
      // Doing that step again takes this away: Yjs does not write over what it does not know of.
      if (undone) undone.insertions = Y.mergeDeleteSets([undone.insertions, written.insertions]);
    });
  }
  /** Runs `write` without a step of its own, and leaves what can be undone and redone. `keep` gets what it wrote. */
  private writeApart(write: () => void, keep: (written: Step) => void): void {
    const { lastChange, redoStack, undoStack } = this.undo;
    this.undo.undoStack = [];
    this.undo.redoStack = [];
    try {
      write();
    } finally {
      const [written] = this.undo.undoStack;
      this.undo.undoStack = undoStack;
      this.undo.redoStack = redoStack;
      this.undo.lastChange = lastChange;
      if (written) keep(written);
    }
  }
  /**
   * Writes what a merge, an undo or an edit left the document without: marks for references that are one again, or the first
   * page. `isOthers` tells the text that is not of this device by its first character; `keep` gets what was written.
   */
  private settleMerge(isOthers: ReturnType<typeof isWrittenAfter>, keep: (written: Step) => void): void {
    if (!this.writable) return;
    let failure: unknown;
    try {
      const [first] = this.project().content;
      // With the ink, the view shows a page of its own before text that has none (`settleSections`). The others need one too.
      if (!first || !isPageSection(first) || this.shared.doc.getMap("entities").has(first.id)) return;
    } catch (error) {
      failure = error;
    }
    this.writeApart(() => { if (!settleMerge(this.shared, isOthers) && failure) throw failure; }, keep);
  }
  /**
   * Makes marks a part of the step that wrote the reference they mark: they go when an undo takes it away, and come
   * back with it. Left behind, they would mark the text that the undo puts in its place.
   */
  private readonly keepInStep = (marks: Step): void => {
    const step = this.undo.undoStack.findLast((step) => wroteMarkedReference(this.shared.doc, step, marks));
    if (step) joinStep(step, marks);
  };
  /**
   * Sends all that `write` changes as one edit: main gives marks of its own to an edit that comes without them, and
   * those may not go with the step.
   */
  private sendTogether<Result>(write: (updates: Uint8Array[]) => Result): Result {
    const updates: Uint8Array[] = this.together = [];
    try {
      return write(updates);
    } finally {
      this.together = undefined;
      if (updates.length) this.send(updates.length === 1 ? updates[0]! : Y.mergeUpdates(updates));
    }
  }
  /**
   * Sends what `write` changes, when the material can be read with it. When it throws, what it had written by then is
   * taken back first: Yjs keeps the part of a transaction that was done. `vector` is the state before it.
   */
  private writeWhole(vector: Uint8Array, write: () => void): void {
    const { lastChange, redoStack, undoStack } = this.undo;
    const { length } = undoStack;
    const last = undoStack.at(-1);
    const [insertions, deletions] = [last?.insertions, last?.deletions];
    this.sendTogether((updates) => {
      try {
        write();
      } catch (error) {
        if (updates.length) {
          this.takeBack(vector, updates);
          undoStack.length = length;
          if (last) Object.assign(last, { insertions, deletions });
          Object.assign(this.undo, { lastChange, redoStack, undoStack });
          // The others need the place of what was written, for what is written after it. Its content is gone.
          updates.splice(0, updates.length, this.shared.difference(vector));
        }
        throw error;
      }
    });
  }
  /** Undoes `updates`, all that this device wrote since `vector`, and keeps nothing of it for a redo. */
  private takeBack(vector: Uint8Array, updates: Uint8Array[]): void {
    const { clientID, store } = this.shared.doc;
    const clock = Y.decodeStateVector(vector).get(clientID) ?? 0;
    const insertions = Y.createDeleteSet();
    insertions.clients.set(clientID, [{ clock, len: Y.getState(store, clientID) - clock }]);
    const undo = new Y.UndoManager(this.shared.doc, { captureTransaction: () => false });
    undo.undoStack = [{ insertions, deletions: Y.decodeUpdate(Y.mergeUpdates(updates)).ds, meta: new Map() }];
    undo.undo();
    undo.destroy();
  }
  /** Buffer the entire operation, including reference marks and images. Nothing from a failed
   * attempt may reach main, including a compensating edit that could erase a peer's work. */
  private tryUpdate<Result>(operation: "undo" | "redo" | "receive", apply: () => Result): Result | undefined {
    const { selection, projection, projectedVersion, projectionVersion } = this;
    const checkpoint = sessionCheckpoint(this.shared, this.undo);
    let failed = false;
    this.kind = operation === "receive" ? "manual" : operation;
    try {
      return this.sendTogether(updates => {
        let result: Result;
        try {
          result = apply();
          if (projectionVersion !== this.projectionVersion) this.project();
          // Main decodes a single operation with MAX_UPDATE_BYTES. Even individually valid
          // steps may exceed it together, which would stop the journal at this operation.
          if (updates.length > 1) updates.splice(0, updates.length, Y.mergeUpdates(updates));
          if (updates.length && updates[0]!.byteLength > MAX_UPDATE_BYTES) throw new Error("PAYLOAD_LIMIT");
        } catch (error) {
          updates.length = 0;
          const { shared, history } = checkpoint.recover();
          this.undo.destroy();
          this.shared.destroy();
          this.replica = shared;
          this.undo = Object.assign(this.trackReplica(), history);
          Object.assign(this, { selection, projection, projectedVersion, projectionVersion });
          countPerformanceEvent("DocumentSession.updateFailed");
          console.error("Failed to apply a shared document update.", operation, error);
          failed = true;
          return undefined;
        }
        checkpoint.commit();
        return result;
      });
    } finally {
      this.activeApprovalIds = undefined;
      this.kind = "manual";
      if (failed) {
        // DesktopEditor may drain queued events before the shell subscribes to this file.
        if (operation === "receive" && !this.updateFailureListeners.size) this.unreportedReceiveFailure = true;
        this.updateFailureListeners.forEach(listener => listener(operation));
      }
    }
  }
  private restoreStep(direction: "undo" | "redo", ink?: InkIntent): Restored | null {
    this.undo.stopCapturing();
    const stack = direction === "undo" ? this.undo.undoStack : this.undo.redoStack;
    const step = stack.at(-1);
    this.activeApprovalIds = step?.meta.get("approvalIds") as string[] | undefined;
    const ownStrokes = new Set(ink && [...ink.added.map(({ stroke }) => stroke.id), ...ink.changed.map(({ after }) => after.id)]);
    const before = this.project();
    const rest = direction === "undo" && step ? leaveWrittenPages(this.shared, step, before, ownStrokes) : undefined;
    // Yjs goes on to the step before when nothing is left of this one. That one is for the next undo.
    const earlier = rest ? stack.splice(0, stack.length, rest).slice(0, -1) : [];
    // The layer of a page that stays does too.
    if (rest) this.pairing = undefined;
    const followSelection = this.followSelectionThroughUpdate();
    const isRestored = isWrittenAfter(this.shared.vector());
    const item = this.undo[direction]();
    followSelection();
    stack.unshift(...earlier);
    const reverse = (direction === "undo" ? this.undo.redoStack : this.undo.undoStack).at(-1);
    if (item && reverse) {
      const keep = (written: Step) => joinStep(reverse, written);
      this.settleMerge(character => !isRestored(character), keep);
      this.writeApart(() => takeOutSparePage(this.shared, before, this.project()), keep);
      this.writeApart(() => putBackImages(this.shared, this.project()), keep);
    }
    this.undo.stopCapturing();
    const restored = item ?? rest;
    return restored ? { step: restored, changed: Boolean(item), keptPages: Boolean(rest) } : null;
  }
  nextInk(direction: "undo" | "redo") {
    const step = this.ink && this.inkHistory.next(direction, this.undo.undoStack.length);
    if (!step || step.body) return undefined;
    const { added, removed, changed } = step.intent, strokes = (items: typeof added) => items.map(item => item.stroke);
    return { added: strokes(added), removed: strokes(removed), changed };
  }
  restore(direction: "undo" | "redo"): SigmaDocument | null {
    if (!this.writable) return null;
    this.announceUpdate();
    const step = this.ink && this.inkHistory.next(direction, this.undo.undoStack.length);
    const current = step && this.project();
    this.sentBody = undefined;
    const ink = step?.body ? this.inkHistory.inverse(step, current!) : undefined;
    this.pairing = ink?.unplace.length ? ink : undefined;
    let restored: Restored | null | undefined;
    try {
      restored = step && !step.body ? null : this.tryUpdate(direction, () => this.restoreStep(direction, step?.intent));
    } finally { this.pairing = undefined; }
    if (!restored && (!step || step.body)) return null;
    const { changed = true, keptPages = false } = restored ?? {};
    if (!changed) this.inkHistory.dropBody();
    if (step) {
      // Of the ink only what the step drew goes with it: strokes moved for a page that stays, and its layer, stay too.
      const taken = keptPages ? { ...step, body: changed, intent: { ...step.intent, changed: [], placed: [] } } : step;
      const intent = this.inkHistory.reverse(direction, taken, this.undo.undoStack.length, current!);
      if (!isEmptyInkIntent(intent)) this.saveInk(intent, direction);
    }
    this.offerRepair();
    if (keptPages) this.keptPagesListeners.forEach(listener => listener());
    const ids = restored?.step.meta.get("approvalIds") as string[] | undefined;
    const storage = getDesktopBridge()?.storage;
    if (ids?.length && storage) {
      void this.pending.then(() => direction === "undo" ? storage.markMcpEditProposalsReverted?.(ids) : storage.markMcpEditProposalsReapplied?.(ids)).catch(() => {});
    }
    return this.project();
  }
  receive(event: CollaborationEvent): void {
    if (this.destroyed) return;
    if (event.fileId !== this.info.binding.localFileId) return;
    if (event.type === "ink") {
      void this.refreshInk();
      return;
    }
    if (event.type === "roster") {
      if (!this.active) return;
      this.ownClientId = event.ownClientId;
      this.participants = new Map(
        event.participants.map((participant) => [participant.clientId, participant]),
      );
      this.updateRosterCache();
      this.presenceListeners.forEach((listener) => listener());
      return;
    }
    if (event.type === "status") {
      const { writable, replacing } = this;
      this.status = this.writeFailed ? "save-error" : event.status;
      this.role = event.role;
      this.syncDetail = event.detail;
      this.notifyStatus();
      if (writable !== this.writable || replacing !== this.replacing)
        this.notifyDocument();
      return;
    }
    if (event.type === "asset-ready") {
      this.assetReadyVersions.set(
        event.assetId,
        (this.assetReadyVersions.get(event.assetId) ?? 0) + 1,
      );
      this.notifyAssets();
      return;
    }
    if (event.type !== "update") return;
    if (event.epoch !== this.info.binding.epoch) return;
    if (this.composing || this.drawingNow) {
      this.queued.push(event);
      return;
    }
    this.announceUpdate();
    const ownApproval =
      event.identity.actorId === this.info.actorId &&
      event.identity.kind === "ai" && Boolean(event.approvalIds?.length);
    const version = this.projectionVersion;
    const { length } = this.undo.undoStack;
    const applied = this.tryUpdate("receive", () => {
      if (ownApproval) this.undo.stopCapturing();
      this.activeApprovalIds = ownApproval ? event.approvalIds : undefined;
      const beforeApproval = ownApproval ? this.project() : null;
      const followSelection = this.followSelectionThroughUpdate();
      const isReceived = isWrittenAfter(this.shared.vector());
      this.shared.applyUpdate(
        fromBase64(event.update, MAX_DOCUMENT_BYTES),
        ownApproval ? this.aiOrigin : REMOTE_ORIGIN,
      );
      followSelection();
      this.activeApprovalIds = undefined;
      if (ownApproval) this.undo.stopCapturing();
      const { marks } = event;
      if (marks) this.writeApart(() => this.shared.applyUpdate(fromBase64(marks, MAX_DOCUMENT_BYTES), this.aiOrigin), this.keepInStep);
      if (version !== this.projectionVersion) this.settleMerge(isReceived, this.keepInStep);
      if (beforeApproval) this.noteStepFigures(listChangedFigures(beforeApproval, this.project()));
      return true;
    });
    if (!applied) return;
    // An approval is a step like those written here: what was undone before it cannot be redone, the ink neither.
    if (this.undo.undoStack.length > length) this.inkHistory.record(this.undo.undoStack.length, true);
    // Main persistence and the server both echo local updates. Yjs already
    // deduplicates them; do not re-project or synchronously render that echo.
    if (version === this.projectionVersion) {
      countPerformanceEvent("DocumentSession.duplicateUpdateIgnored");
    } else {
      this.notifyDocument();
      this.presenceListeners.forEach((listener) => listener());
    }
    // The approved change is in the document (an echo was already in it): the approval no longer needs
    // the editor held, although main is still recording the proposals before it answers.
    if (ownApproval) this.approvalListeners.forEach((listener) => listener(event.approvalIds!));
  }
  composition(active: boolean): void {
    this.composing = active;
    this.resumeUpdates();
  }
  drawing(active: boolean): void {
    if (!this.ink) return;
    this.drawingNow = active;
    this.resumeUpdates();
  }
  private resumeUpdates() {
    if (!this.composing && !this.drawingNow) {
      if (this.refreshDeferred) {
        this.refreshDeferred = false;
        void this.refreshInk();
      }
      const events = this.queued;
      this.queued = [];
      events.forEach((event) => this.receive(event));
    }
  }
  async restoreOperations(operationIds: string[]): Promise<boolean> {
    if (!this.writable || !operationIds.length) return false;
    const requested = new Set(operationIds);
    const original = this.undo.undoStack;
    const selected = original.filter((item) => (item.meta.get("approvalIds") as string[] | undefined)?.some((id) => requested.has(id)));
    const covered = new Set(selected.flatMap((item) => item.meta.get("approvalIds") as string[]));
    if (operationIds.some((id) => !covered.has(id))) return false;
    const redoable = this.undo.redoStack.length;
    // The whole selection must succeed before any proposal is marked reverted.
    this.announceUpdate();
    let keptPages = false;
    const applied = this.tryUpdate("undo", () => {
      this.undo.undoStack = [...selected];
      while (this.undo.undoStack.length) if (this.restoreStep("undo")?.keptPages) keptPages = true;
      this.undo.undoStack = original.filter(item => !selected.includes(item));
      return true;
    });
    if (!applied) return false;
    this.inkHistory.leaveOut(selected.map(item => original.indexOf(item)), this.undo.redoStack.length - redoable);
    this.offerRepair();
    this.notifyDocument();
    if (keptPages) this.keptPagesListeners.forEach(listener => listener());
    await this.pending;
    await getDesktopBridge()?.storage.markMcpEditProposalsReverted?.([...covered]);
    return true;
  }
  private notifyDocument(): void {
    // Only a changed document (or write permission) needs an atomic view commit.
    // Status, presence and duplicate echoes must not flush pending local renders.
    this.commitView(() => this.listeners.forEach(listener => listener()));
  }
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  private announceUpdate(): void {
    this.beforeUpdateListeners.forEach((listener) => {
      try {
        listener();
      } catch (error) {
        // A surface that cannot tell its selection must not stop the update. The error is still reported.
        queueMicrotask(() => { throw error; });
      }
    });
  }
  subscribeUpdateFailure(listener: (operation: "undo" | "redo" | "receive") => void): () => void {
    this.updateFailureListeners.add(listener);
    if (this.unreportedReceiveFailure) {
      this.unreportedReceiveFailure = false;
      listener("receive");
    }
    return () => { this.updateFailureListeners.delete(listener); };
  }
  subscribeKeptPages(listener: () => void): () => void {
    this.keptPagesListeners.add(listener);
    return () => { this.keptPagesListeners.delete(listener); };
  }
  subscribeBeforeUpdate(listener: () => void): () => void {
    this.beforeUpdateListeners.add(listener);
    return () => {
      this.beforeUpdateListeners.delete(listener);
    };
  }
  subscribeApprovals(listener: (proposalIds: readonly string[]) => void): () => void {
    this.approvalListeners.add(listener);
    return () => {
      this.approvalListeners.delete(listener);
    };
  }
  subscribeStatus(listener: () => void): () => void {
    this.statusListeners.add(listener);
    return () => {
      this.statusListeners.delete(listener);
    };
  }
  subscribePresence(listener: () => void): () => void {
    this.presenceListeners.add(listener);
    return () => {
      this.presenceListeners.delete(listener);
    };
  }
  resolveAssetSource(source: string): string {
    if (!source.startsWith("sigma-doc-storage://")) return source;
    const canonical = canonicalAssetSource(source);
    const assetId = canonical.slice(20);
    const preview = this.pendingAssetPreviews.get(assetId);
    if (preview) return preview;
    const browserSource = this.bridge.assetUrl?.(this.info.binding.localFileId, assetId);
    if (browserSource) return browserSource;
    const readyVersion = this.assetReadyVersions.get(assetId);
    return readyVersion ? `${canonical}?ready=${readyVersion}` : canonical;
  }
  async readAssetSource(source: string): Promise<string> {
    if (!source.startsWith("sigma-doc-storage://")) return source;
    const assetId = canonicalAssetSource(source).slice(20);
    // The renderer cannot fetch this scheme; a pending image's pixels are still local.
    return this.pendingAssetPreviews.get(assetId) ?? this.bridge.asset(this.info.binding.localFileId, assetId);
  }
  assetSourceVersion(): number {
    return this.assetRevision;
  }
  subscribeAssets(listener: () => void): () => void {
    this.assetListeners.add(listener);
    return () => {
      this.assetListeners.delete(listener);
    };
  }
  setSelection(selection: SessionSelection | null): void {
    this.selection = selection && { anchor: this.currentTextPoint(selection.anchor), head: this.currentTextPoint(selection.head) };
    this.queuePresence(selection === null);
  }
  /** A surface may still name a block by the deleted id it wrote; the text lives under its replacement. */
  private currentTextPoint(point: SessionSelection["anchor"]): SessionSelection["anchor"] {
    const replacement = this.reassignedEntityIds.get(point.blockId);
    if (replacement === undefined) return point;
    const isDeleted = deletedEntityIds(this.shared);
    return isDeleted(point.blockId) && !isDeleted(replacement) ? { ...point, blockId: replacement } : point;
  }
  getSelection(): SessionSelection | null {
    return this.selection;
  }
  private followSelectionThroughUpdate(): () => void {
    // Capture against the CRDT *before* applying a peer's update. Raw offsets
    // from the old projection have no meaning once text before them changes.
    const selection = this.selection;
    if (!selection) return () => {};
    const sides = this.selectionSides(selection);
    const anchor = this.relativeSelectionPoint(selection.anchor, sides.anchor);
    const head = this.relativeSelectionPoint(selection.head, sides.head);
    if (!anchor || !head) return () => {};
    return () => {
      const nextAnchor = Y.createAbsolutePositionFromRelativePosition(anchor, this.shared.doc);
      const nextHead = Y.createAbsolutePositionFromRelativePosition(head, this.shared.doc);
      this.selection = nextAnchor && nextHead ? {
        anchor: { blockId: selection.anchor.blockId, offset: nextAnchor.index },
        head: { blockId: selection.head.blockId, offset: nextHead.index },
      } : null;
    };
  }
  private selectionSides(selection: SessionSelection): { anchor: SelectionSide; head: SelectionSide } {
    return selectionSides(selection, () => {
      try {
        return textBlockComesFirst(this.project(), selection.anchor.blockId, selection.head.blockId);
      } catch {
        return null; // A document that cannot be projected must not stop a peer's update from applying.
      }
    });
  }
  private relativeSelectionPoint(point: SessionSelection["anchor"], side: SelectionSide): Y.RelativePosition | undefined {
    const fragment = this.shared.getRichFragment(point.blockId, "children");
    if (!fragment) return;
    const text = richText(fragment);
    return Y.createRelativePositionFromTypeIndex(text, Math.min(text.length, Math.max(0, point.offset)), side);
  }
  setOverlayPresence(presence: SessionOverlayPresence | null): void {
    const normalized = presence?.selectedShapeIds.length ? structuredClone(presence) : null;
    const ending = normalized === null || (
      this.overlayPresence?.preview !== undefined && normalized.preview === undefined
    );
    this.overlayPresence = normalized;
    this.queuePresence(ending);
  }
  setActive(active: boolean): void {
    if (this.active === active) return;
    this.active = active;
    if (active) {
      this.queuePresence(true, true);
      this.heartbeat = setInterval(() => this.queuePresence(false, true), 10_000);
    } else {
      clearInterval(this.heartbeat);
      clearTimeout(this.presenceTimer);
      this.heartbeat = undefined;
      this.presenceTimer = undefined;
      this.participants.clear();
      this.ownClientId = undefined;
      this.rosterCache = EMPTY_ROSTER;
      this.queueExplicitPresence(null, true);
      this.presenceListeners.forEach((listener) => listener());
    }
  }
  private buildPresence(): PresenceState | null {
    const value = this.selection;
    // Others see this caret where it will stay when they type at it (`selectionSides`).
    const sides = value && this.selectionSides(value);
    const encode = (point: SessionSelection["anchor"], side: SelectionSide): string | undefined => {
      const relative = this.relativeSelectionPoint(point, side);
      return relative ? toBase64(Y.encodeRelativePosition(relative)) : undefined;
    };
    const anchor = value && sides && encode(value.anchor, sides.anchor);
    const head = value && sides && encode(value.head, sides.head);
    const textState: PresenceState | null =
      value && anchor && head
        ? {
            blockId: value.head.blockId,
            selection: {
              anchor,
              head,
              anchorBlockId: value.anchor.blockId,
              headBlockId: value.head.blockId,
            },
          }
        : null;
    if (!textState && !this.overlayPresence) return null;
    return fitPresenceStateToWireBudget({
      ...(textState ?? {}),
      ...(this.overlayPresence ? { overlay: this.overlayPresence } : {}),
    });
  }
  private queuePresence(immediate = false, heartbeat = false): void {
    if (!this.active) return;
    const state = this.buildPresence();
    const serialized = JSON.stringify(state);
    if (
      !heartbeat &&
      serialized === this.lastPresence &&
      Date.now() - this.presenceSentAt < 9_000
    )
      return;
    this.queueExplicitPresence(state, immediate || state === null);
  }
  private queueExplicitPresence(state: PresenceState | null, immediate: boolean): void {
    this.pendingPresence = state;
    clearTimeout(this.presenceTimer);
    this.presenceTimer = undefined;
    const delay = immediate ? 0 : Math.max(0, 50 - (Date.now() - this.presenceSentAt));
    if (delay === 0) {
      this.drainPresence();
      return;
    }
    this.presenceTimer = setTimeout(() => {
      this.presenceTimer = undefined;
      this.drainPresence();
    }, delay);
  }
  private drainPresence(): void {
    if (this.presenceSending || this.pendingPresence === undefined) return;
    const state = this.pendingPresence;
    this.pendingPresence = undefined;
    this.presenceSending = true;
    this.lastPresence = JSON.stringify(state);
    this.presenceSentAt = Date.now();
    void this.bridge.presence(this.info.binding.localFileId, state)
      .catch(() => {})
      .finally(() => {
        this.presenceSending = false;
        if (this.pendingPresence !== undefined)
          this.queueExplicitPresence(this.pendingPresence, this.pendingPresence === null);
      });
  }
  remoteSelections(): RemoteSessionSelection[] {
    const result: RemoteSessionSelection[] = [];
    for (const participant of this.participants.values()) {
      if (participant.clientId === this.ownClientId) continue;
      const selection = participant.state?.selection;
      if (!selection) continue;
      try {
        const anchor = Y.createAbsolutePositionFromRelativePosition(
          Y.decodeRelativePosition(fromBase64(selection.anchor, 2048)),
          this.shared.doc,
        );
        const head = Y.createAbsolutePositionFromRelativePosition(
          Y.decodeRelativePosition(fromBase64(selection.head, 2048)),
          this.shared.doc,
        );
        if (anchor && head)
          result.push({
            actorId: participant.actorId,
            clientId: participant.clientId,
            anchor: { blockId: selection.anchorBlockId, offset: anchor.index },
            head: { blockId: selection.headBlockId, offset: head.index },
          });
      } catch {
        /* Malformed or expired ephemeral data never affects the document. */
      }
    }
    return result;
  }
  remoteOverlayPresence(): RemoteSessionOverlayPresence[] {
    const result: RemoteSessionOverlayPresence[] = [];
    for (const participant of this.participants.values()) {
      if (participant.clientId === this.ownClientId || !participant.state?.overlay) continue;
      const profile = participant.profile;
      result.push({
        ...structuredClone(participant.state.overlay),
        actorId: participant.actorId,
        clientId: participant.clientId,
        displayName: profile.displayName || profile.email || participant.actorId,
        ...(collaborationAvatarSource(profile) ? { avatarSource: collaborationAvatarSource(profile) } : {}),
      });
    }
    return result;
  }
  roster(): PresenceParticipant[] {
    return this.rosterCache;
  }
  private updateRosterCache(): void {
    this.rosterCache = [...this.participants.values()].filter(
      (participant) => participant.clientId !== this.ownClientId,
    );
  }
  async flush(): Promise<void> {
    // Keep the failed write (and every dependent update) queued. A new save
    // retries it with the same asset/operation ids, before writing references.
    if (this.writeFailed && !this.drainingWrites) {
      this.drainWrites();
    }
    await this.pending;
    await this.bridge.flush(this.info.binding.localFileId);
  }
  /**
   * Hands main the repair of entities lost with their container (MISS.md R34), after this window's
   * write. It is not applied here: it comes back as the server's update once the server takes it,
   * and this window's writes never build on it. Main drops it when the server refuses it, so it
   * never holds up the writes.
   */
  private offerRepair(): void {
    const repair = this.bridge.repair?.bind(this.bridge);
    if (!repair) return;
    const update = this.shared.offerRepair();
    if (!update) return;
    const { localFileId, epoch } = this.info.binding;
    const encoded = toBase64(update);
    const operationId = crypto.randomUUID();
    const journal = this.info.journal;
    this.enqueueWrite(() => repair(localFileId, encoded, operationId, epoch, journal).catch(() => {}));
  }
  private enqueueWrite(write: () => Promise<unknown>): void {
    this.pendingWrites.push(write);
    if (!this.drainingWrites && !this.writeFailed) this.drainWrites();
  }
  private drainWrites(): void {
    this.drainingWrites = true;
    this.pending = (async () => {
      while (this.pendingWrites.length) {
        await this.pendingWrites[0]!();
        this.pendingWrites.shift();
      }
      // In the same turn as the last look at the queue: a write that came between the two would wait for the next one.
      this.drainingWrites = false;
      if (this.writeFailed) {
        this.writeFailed = false;
        if (this.status === "save-error") this.status = "local-saved";
        this.notifyStatus();
        this.notifyDocument();
      }
    })().catch((error: unknown) => {
      this.drainingWrites = false;
      this.writeFailed = true;
      this.status = "save-error";
      this.notifyStatus();
      this.notifyDocument();
      throw error;
    });
    void this.pending.catch(() => {});
  }
  async exportDocument(): Promise<SigmaDocument> {
    await this.flush();
    const document = structuredClone(this.project());
    const visit = async (value: unknown): Promise<void> => {
      if (Array.isArray(value)) {
        await Promise.all(value.map(visit));
        return;
      }
      if (!isObject(value)) return;
      if (
        typeof value.src === "string" &&
        value.src.startsWith("sigma-doc-storage://")
      )
        value.src = await this.bridge.asset(
          this.info.binding.localFileId,
          canonicalAssetSource(value.src).slice(20),
        );
      await Promise.all(Object.values(value).map(visit));
    };
    await visit(document);
    return document;
  }
  destroy(): void {
    this.destroyed = true;
    this.ink?.destroy();
    clearInterval(this.heartbeat);
    clearTimeout(this.presenceTimer);
    if (this.active) this.queueExplicitPresence(null, true);
    this.undo.destroy();
    this.shared.destroy();
    this.listeners.clear();
    this.beforeUpdateListeners.clear();
    this.updateFailureListeners.clear();
    this.approvalListeners.clear();
    this.statusListeners.clear();
    this.presenceListeners.clear();
    this.assetListeners.clear();
    this.pendingAssetPreviews.clear();
    this.assetReadyVersions.clear();
    this.participants.clear();
    this.rosterCache = EMPTY_ROSTER;
  }
  private notifyStatus(): void {
    for (const listener of this.statusListeners) listener();
  }
  private notifyAssets(): void {
    this.assetRevision += 1;
    for (const listener of this.assetListeners) listener();
  }
}

function canonicalAssetSource(source: string): string {
  return source.replace(/\?.*$/, "");
}

export function fitPresenceStateToWireBudget(state: PresenceState): PresenceState {
  const next = structuredClone(state);
  if (next.overlay) {
    next.overlay.selectedShapeIds = next.overlay.selectedShapeIds.slice(0, MAX_PRESENCE_SHAPE_IDS);
    if (next.overlay.preview)
      next.overlay.preview.shapes = next.overlay.preview.shapes.slice(0, MAX_PRESENCE_PREVIEW_SHAPES);
  }
  const fits = () => new TextEncoder().encode(JSON.stringify({ type: "awareness", state: next })).byteLength <= MAX_PRESENCE_MESSAGE_BYTES;
  while (next.overlay?.preview?.shapes.length && !fits()) next.overlay.preview.shapes.pop();
  if (next.overlay?.preview && next.overlay.preview.shapes.length === 0) delete next.overlay.preview;
  while (next.overlay?.selectedShapeIds.length && !fits()) next.overlay.selectedShapeIds.pop();
  if (next.overlay?.selectedShapeIds.length === 0) delete next.overlay;
  if (!fits()) delete next.overlay;
  return next;
}
