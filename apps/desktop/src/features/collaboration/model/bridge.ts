import type { SigmaDocument } from "@/features/document";
import type { SessionOverlayPresence } from "@/features/document-session/contracts";
import type { SharedApproval } from "./approval";
import type {
  MemberRole,
  OperationIdentity,
  SaveState,
  SharedBinding,
} from "./protocol";

export interface SessionInfo {
  binding: SharedBinding;
  state: string;
  role: MemberRole;
  status: SaveState;
  actorId: string;
  assets: Record<string, string>;
  detail?: SyncDetail;
  /**
   * Which record on this device holds the document. It changes, within the same epoch, when the document
   * follows the server's version (`keepCopyAndFollowServer`): an editor of the previous one starts over.
   */
  journal?: string;
  /** Input is stopped while the document's record is switched (the `input` event says when it comes back). */
  inputPaused?: boolean;
}
/**
 * What waits on this device for a shared document (#251): edits the server has not acknowledged,
 * images not sent yet, and images or a refusal that keep the edits from being sent and need the user.
 */
export interface SyncDetail {
  pendingOperations: number;
  pendingAssets: number;
  /**
   * The material went on to another version (`epoch-error`) and this device has, or may have, edits that it lacks: they are
   * kept in a copy before it is opened. Without this the app opens it by itself (MISS.md R44).
   */
  held?: boolean;
  recovery?: SyncRecovery;
  refusal?: SyncRefusal;
}
/**
 * The server refused the unsent edits for something other than their images (MISS.md R21), also as one
 * merged update, so they are not sent again until they, the app or the server change, or the user retries.
 */
export interface SyncRefusal {
  /** The server's code (e.g. `INVALID_REQUEST`). */
  code: string;
  /** Which check refused them, as the server words it (codes and schema paths, never the material). */
  reason?: string;
  /** The place of the refused edit among the unsent edits (1 = the oldest), when the server names it. */
  position?: number;
}
/** The images the server refuses the unsent edits for, which this device could not repair (#251). */
export interface SyncRecovery {
  images: SyncRecoveryImage[];
}
export interface SyncRecoveryImage {
  /** The `sigma-doc-storage://` image id, or the asset's id for a reference that is no such image. */
  assetId: string;
  /** The image's file name as inserted, when the document still has it. */
  name: string | null;
  /**
   * `missing`: neither this device nor the server has the image. `refused`: the server will not store
   * it. `invalid-reference`: the `src` is no image of this document (e.g. an older storage form).
   */
  reason: "missing" | "refused" | "invalid-reference";
}
export interface CollaborationProfile {
  actorId: string;
  email?: string;
  /** 本人が決めた名前があればそれ、なければ Google の名前。 */
  displayName?: string;
  /** 本人が名前を決めているときの Google の名前。名前を変える前のコメントを自分のものと見分けるのに使う。 */
  providerDisplayName?: string;
  /** Google のアイコン。 */
  avatarUrl?: string;
  /** 本人が決めたアイコンの版 (無ければ Google のアイコン)。表示は `collaborationAvatarSource`。 */
  avatarVersion?: number;
}
/** 共有サーバーの `/profile` `/profiles/lookup` の 1 人ぶん。 */
export interface CollaborationProfileRecord {
  userId: string;
  /** 本人が決めた名前。無ければ `providerDisplayName` (Google の名前) で表示する。 */
  displayName?: string;
  providerDisplayName?: string;
  avatarVersion: number;
  providerAvatarUrl?: string;
}
export interface PresenceParticipant {
  clientId: string;
  actorId: string;
  role: MemberRole;
  profile: CollaborationProfile;
  state: PresenceState | null;
}
export interface CollaborationInfo {
  configured: boolean;
  user: CollaborationProfile | null;
  sessions: SessionInfo[];
  /** Local files still governed by a shared journal, including while signed out. */
  restrictedFileIds: string[];
}
export interface SharedBackup {
  offline?: boolean;
  id: string;
  epoch: number;
  created_at: string;
  /** Absent from servers before automatic versions (#244): every entry was a manual backup. */
  kind?: "auto" | "manual" | "restore";
  /** The server preserves this version from before an agent's edits. */
  protectedFromAgent?: boolean;
}
/** One version's content, for looking at it before restoring. */
export interface SharedVersion extends SharedBackup {
  document: unknown;
}
export interface PresenceState {
  pageId?: string;
  blockId?: string;
  selection?: {
    anchor: string;
    head: string;
    anchorBlockId: string;
    headBlockId: string;
  };
  overlay?: SessionOverlayPresence;
}
/** `inkState`: accepted chunk states (base64 Yjs state) with their revisions, unsent intents, kept strokes. */
export interface SharedInkState {
  chunks: { id: string; state: string; revision: number }[];
  pending: unknown[];
  stash: unknown[];
}
export type CollaborationEvent =
  | {
      type: "update";
      fileId: string;
      epoch: number;
      update: string;
      /** What this device wrote because of `update`, to be applied after it: marks for its own references (MISS.md R37), or the first page (R43). */
      marks?: string;
      identity: OperationIdentity;
      approvalIds?: string[];
    }
  | { type: "status"; fileId: string; status: SaveState; role: MemberRole; detail?: SyncDetail }
  | { type: "asset-ready"; fileId: string; assetId: string }
  | { type: "reset"; fileId: string }
  /**
   * The ink of a shared 2.1 material changed in main: its accepted state (a chunk update, an accepted combined
   * write), its unsent intents (`pending`) or the strokes kept aside (`stash`). A window reads it with `inkState`.
   */
  | { type: "ink"; fileId: string; pending: number; stash: number }
  /**
   * Input stops (`paused`) while main switches the document's record, and comes back. A window answers a
   * stop with `inputPaused` once every edit it took has reached main.
   */
  | { type: "input"; fileId: string; pauseId: string; paused: boolean }
  | {
      type: "roster";
      fileId: string;
      ownClientId: string;
      participants: PresenceParticipant[];
    };
/** Deleting the signed-in account (`./account-deletion`). `actorId` is the account the screen shows. */
export interface AccountDeletionBridge {
  preview(actorId: string): Promise<import("./account-deletion").AccountDeletionPreviewResult>;
  delete(actorId: string, consent: import("./account-deletion").AccountDeletionConsent): Promise<import("./account-deletion").AccountDeletionResult>;
}
export interface CollaborationBridge {
  agentTokens?: import("./agent-tokens").AgentTokenBridge;
  accountDeletion?: AccountDeletionBridge;
  info(): Promise<CollaborationInfo>;
  signInWithGoogle(): Promise<void>;
  cancelSignIn(): Promise<void>;
  signOut(): Promise<void>;
  start(fileId: string, document: SigmaDocument): Promise<SessionInfo>;
  join(token: string): Promise<{ fileId: string }>;
  update(
    fileId: string,
    update: string,
    operationId: string,
    kind: "manual" | "undo" | "redo",
    epoch: number,
    /**
     * `SessionInfo.journal` of the session the edit was made in. An edit of a record that followed the
     * server's version is kept in that record and in its copy, never in the new one.
     */
    journal?: string,
    /** Stage the layer removal with its page so a concurrent flush cannot send the page first. */
    pairedInk?: import("./ink-commit").InkIntent,
  ): Promise<void>;
  /**
   * The repair of entities lost with their container that a window made after its write
   * (`SharedDocument.offerRepair`, MISS.md R34). Main sends it alone once the edits before it are
   * taken, and gives it back as an `update` event once the server takes it; a refused one is dropped.
   * It is not an edit: it is kept only until it is sent, and never holds up the edits.
   */
  repair?(fileId: string, update: string, operationId: string, epoch: number, journal?: string): Promise<void>;
  /**
   * An ink edit of a shared 2.1 material (`InkIntent`), sent with a combined write (ink/commit) after the body
   * edits made before it. `pairedBody`: the operation id of the body edit that goes with it (a page removal),
   * sent to main right after it with `update`; main holds it until the ink is taken and puts the layer back
   * if it is refused.
   */
  queueInk?(fileId: string, intent: unknown, options?: { kind?: "manual" | "undo" | "redo"; pairedBody?: string }): Promise<void>;
  /** The ink a window shows a shared 2.1 material with: accepted chunk states, unsent intents and kept strokes. */
  inkState?(fileId: string): Promise<SharedInkState | null>;
  /** Takes the kept strokes (`InkStashNotice`): the window places them on a new page or drops them. */
  takeInkStash?(fileId: string): Promise<unknown[]>;
  /**
   * Answers an `input` event that stopped input: `saved` when every edit this window took for the file
   * reached main before it stopped. The switch waits for it, and is given up when one was not saved.
   */
  inputPaused?(fileId: string, pauseId: string, saved: boolean): Promise<void>;
  /**
   * The user entered (`editing`) or left a title field; `visit` is this one visit. The shared catalog gets no title
   * that is still being typed.
   */
  titleEditing?(fileId: string, visit: string, editing: boolean): Promise<void>;
  flush(fileId: string, online?: boolean): Promise<void>;
  approve(fileId: string, approval: SharedApproval): Promise<void>;
  members(
    fileId: string,
  ): Promise<{ user_id: string; role: MemberRole; email: string }[]>;
  invite(
    fileId: string,
    role: "editor" | "viewer",
  ): Promise<{ token: string; tokenHash: string }>;
  changeMember(
    fileId: string,
    userId: string,
    role: "editor" | "viewer" | null,
  ): Promise<void>;
  revokeInvitation(fileId: string, tokenHash: string): Promise<void>;
  cachedBackups?(fileId: string): Promise<SharedBackup[]>;
  backups(fileId: string): Promise<SharedBackup[]>;
  version(fileId: string, backupId: string): Promise<SharedVersion>;
  backup(fileId: string): Promise<void>;
  upgradePaper?(fileId: string): Promise<void>;
  restore(fileId: string, backupId: string): Promise<void>;
  canRestoreVersion?(fileId: string): boolean;
  reload(fileId: string): Promise<void>;
  view(fileId: string | null): Promise<void>;
  visibleFiles?(fileIds: string[]): Promise<void>;
  presence(fileId: string, state: PresenceState | null): Promise<void>;
  end(fileId: string, action: "stop" | "delete" | "leave"): Promise<void>;
  copy(fileId: string): Promise<{ fileId: string }>;
  asset(fileId: string, assetId: string, source?: string): Promise<string>;
  /**
   * Puts a placeholder in place of each image in `SyncDetail.recovery` (keeping its place, size and
   * name) so the remaining edits can be sent (#251).
   */
  replaceMissingImages?(fileId: string): Promise<void>;
  /**
   * For edits the server refuses (`SyncDetail.refusal`): keeps this device's version, every unsent edit
   * included, as a local copy named `copyTitle`, then follows the server's version of the shared document.
   * This device's previous record of the document stays on disk.
   */
  keepCopyAndFollowServer?(fileId: string, copyTitle: string): Promise<{ fileId: string; title: string }>;
  /** Browser hosts resolve the same canonical asset id through their authenticated HTTP route. */
  assetUrl?(fileId: string, assetId: string): string;
  /** 自分のプロフィール (名前・アイコン) を取り直す。 */
  profile?(): Promise<CollaborationProfileRecord | null>;
  /** 自分の名前を変える。null や空白だけなら Google の名前へ戻す。 */
  updateProfile?(input: { displayName: string | null }): Promise<CollaborationProfileRecord>;
  /** 自分のアイコンを変える (256px 四方の WebP/PNG/JPEG)。 */
  setAvatar?(bytes: Uint8Array, type: "image/webp" | "image/png" | "image/jpeg"): Promise<CollaborationProfileRecord>;
  /** 自分のアイコンをやめて Google のアイコンへ戻す。 */
  clearAvatar?(): Promise<CollaborationProfileRecord>;
  /** 共有している相手の名前とアイコン。見えない人は返らない。 */
  profiles?(userIds: string[]): Promise<CollaborationProfileRecord[]>;
  onEvent(listener: (event: CollaborationEvent) => void): () => void;
}
