import { promises as fs } from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import WebSocket from "ws";
import type { SigmaDocument } from "@/features/document";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { createId } from "@/lib/id";
import { normalizeDocumentTitleText, resolveDocumentTitle } from "@/lib/document-title";
import { areSigmaDocumentsEquivalent } from "@/lib/document-equivalence";
import { areWholeDocumentsEquivalent } from "@/lib/whole-document-equivalence";
import type { LocalSigmaDocStore } from "../local-sigma-doc-store";
import { REPAIR_RESERVE_BYTES, SharedDocument } from "../../src/features/collaboration/model/shared-document";
import { applyMarks, isWrittenAfter } from "../../src/features/collaboration/model/repeated-references";
import { isMergeReason, readMerged, readWithEdit, SETTLE_ATTEMPTS, type Settled } from "../../src/features/collaboration/model/merged-document";
import { repairIdsForSharing } from "../../src/features/collaboration/model/shareable-ids";
import {
  fromBase64,
  toBase64,
  MAX_ASSET_BYTES,
  MAX_UPDATE_BYTES,
  MAX_DOCUMENT_BYTES,
  type MemberRole,
  type SaveState,
  type OperationIdentity,
  type SharedBinding,
} from "../../src/features/collaboration/model/protocol";
import {
  isObject,
  sameValue,
  type ObjectValue,
} from "../../src/features/collaboration/model/value";
import type {
  SharedBackup,
  SharedVersion,
  CollaborationEvent,
  CollaborationInfo,
  CollaborationProfile,
  PresenceParticipant,
  SessionInfo,
  PresenceState,
  SyncDetail,
  SyncRecoveryImage,
} from "../../src/features/collaboration/model/bridge";
import type { SharedApproval } from "../../src/features/collaboration/model/approval";
import { readRefusalCode, readRefusalReason } from "../../src/features/collaboration/model/refusal-reason";
import { CollaborationAuth, collaborationConfig } from "./auth";
import { PersonalDataClient } from "./personal-data";
import { CollaborationProfiles } from "./profiles";
import { ASSET_RECOVERY_REQUIRED, CollaborationHttpError, HeldRefusal, isAssetRefusal, isServerRejection, isAssetUploadRefusal, isEditRefusal, readResponseBytes, readResponseJson, responseError, retryDelay, syncFailureStatus } from "./transport";
import { documentImageReferences, documentVersion, mergedOperationId, mergeOperationUpdates, MISSING_IMAGE_PLACEHOLDER, updateAssetReferences } from "./asset-repair";
import { assertShareable } from "./shareable";
import { contentAssetId, parseSharedImage, prepareSharedAssets, sharedImageSource, STORAGE_SOURCE, storageAssetIds } from "./shared-assets";
import { durableWrite, SharedDocumentJournal, type JournalSummary } from "./journal";
import { logLedgerEvent } from "../ledger-log";
import { isRemoteId, readAgentTokenCreation, readAgentTokenList, readAgentTokenRevocation, readAgentTokenRevocations, validBackup, validateAcknowledgements, validateApproval, validateDocumentIdentity, validateSnapshot, validateSync } from "./response-validation";
import type { CreateAgentToken } from "@/features/collaboration/model/agent-tokens";
import {
  deleteAccount,
  previewAccountDeletion,
  readAccountDeletionFetchResponse,
  type AccountDeletionConsent,
  type AccountDeletionPreviewResult,
  type AccountDeletionResult,
  type AccountDeletionTransport,
} from "@/features/collaboration/model/account-deletion";
import type { DeviceProtocolAction, DeviceProtocolMove } from "@/features/collaboration/model/sync-protocol";
import type { InkStroke } from "@/features/document";
import type { SharedInkState } from "@/features/collaboration/model/bridge";
import { isNewerSigmaDocVersion, isNotebookVersion, isSigmaDocVersion, requiredSigmaDocVersion } from "@/features/document/model/version";
import { afterUpgrade, prepareUpgrade, type UpgradeRequest } from "@/features/collaboration/model/upgrade";
import { notebookSharingEnabled, serverVersions } from "./notebook-start";
import { acceptInkCommit, initialNotebookBody, nextStartInkCommit, withMissingChunks, type InkCommitAccepted, type InkIntent, type SharedNotebook } from "@/features/collaboration/model/ink-commit";
import { InkSession, inkChoiceOf } from "./ink-session";
import { carryInkStash, hasUnsentInk } from "./ink-outbox";
import { readLatestNotebook, type InkChunksPage } from "./ink-sync";
import {
  inkChunkSharedId, joinInkFromSharing, matchesInkSet, placedChunkIds, sharedTextPositions, type InkSet, type SharedInkChunk,
} from "@/features/collaboration/model/ink-units";

import { isNetworkUnavailable, transportFailure } from "../network-unavailable";
import { SharedVersionCache } from "./version-cache";
import type { TitleChange } from "./shared-titles";

/** `info()` が自分のプロフィールの初回の取得を待つ上限。 */
const PROFILE_INFO_WAIT_MS = 1500;

interface Session {
  journal: SharedDocumentJournal;
  role: MemberRole;
  status: SaveState;
  socket?: WebSocket;
  syncing?: Promise<void>;
  tail: Promise<unknown>;
  assets: Record<string, string>;
  stopped?: boolean;
  failed?: boolean;
  /** The material is in a later epoch than this record (`leaveEpoch`). */
  outdated?: boolean;
  /** This device has, or may have, what the material lacks: only the person goes on from this record (`followEpoch`). */
  held?: boolean;
  /** The material as it is now is being opened in place of this record (`openEpoch`). */
  opening?: Promise<void>;
  /** When the server was last asked at once whether the epoch is over (`askEpoch`). */
  askedAt?: number;
  viewing?: boolean;
  clientId?: string;
  connectionGeneration?: number;
  lastSynchronizedAt?: number;
  retryFailures?: number;
  retryAt?: number;
  presenceSocket?: WebSocket;
  presencePayload?: string;
  pendingAssetRevision?: number;
  uploadedAssetRevision?: number;
  /**
   * Images referenced by past versions read through `version` (#244). They may be gone from the
   * current document, so `assetResponse` serves these too while the versions are being looked at.
   */
  versionAssets?: Set<string>;
  /** Images saved on this device that have not reached the server yet (#251). */
  unsentAssets?: Set<string>;
  /** Images the server stored (or served) during this run; a repair need not send them again. */
  confirmedAssets?: Set<string>;
  /** Images the server will not store; sending them again gets the same answer. */
  refusedAssets?: Set<string>;
  /** Images neither this device nor the server has, found while repairing (cleared by a retry). */
  unresolvedAssets?: Set<string>;
  /**
   * The unsent edits the server refused for images that could not be repaired (#251). While the
   * edits (`key`) are unchanged they are not sent again until the user retries.
   */
  recovery?: { key: string; images: SyncRecoveryImage[] };
  /** Unsent edits the server refused for something other than their images (`REFUSAL_FILE`). */
  refusal?: EditRefusal;
  /** The user asked to sync (the retry button): refused edits are sent once more. */
  retryRefused?: boolean;
  /** How often this sync had edits refused with what they need, because another writer had moved on (`SETTLE_ATTEMPTS`). */
  refusedSettled?: number;
  /** Input is stopped for this record while it is switched (`pauseInput`). */
  inputPause?: InputPause;
  /**
   * This record followed the server's version, and its copy holds `device` (`keepCopyAndFollowServer`).
   * An edit of it that reaches main afterwards is kept here and in the copy (`keepFollowedEdit`).
   */
  followed?: { copyFileId: string; device: SigmaDocument; title: string };
  /** The record this one replaced by following the server's version, while edits may still name it. */
  followedFrom?: Session;
  /**
   * The repair of entities lost with their container that a window made after its edits (MISS.md
   * R34), sent alone once the edits before it are taken (`sendRepair`). It is no edit, and the edits
   * never build on it, so it is not in the journal: a refused one is dropped, a newer one replaces it.
   */
  repair?: { update: string; operationId: string };
  /** The ink of a shared 2.1 material: the accepted state and the unsent combined writes (`InkSession`). */
  ink?: InkSession;
  stagingInk?: string;
  startingNotebook?: SigmaDocument;
}
/** Input stopped for a switch of a record, until every window that may write has answered (`inputPaused`). */
interface InputPause {
  id: string;
  waiting: Set<number>;
  settle(error?: Error): void;
}
/** How long windows get to stop input and save what they took before a switch of a record is given up. */
const INPUT_PAUSE_TIMEOUT_MS = 15_000;
/** The material went on to a format that only a newer app reads. */
const NEWER_FORMAT = "NEWER_FORMAT_REQUIRES_UPDATE";
/** Whether a saved document is `device`, its strokes too (its id and title aside, which a copy has its own of). */
function holdsVersion(saved: SigmaDocument | null | undefined, device: SigmaDocument): boolean {
  return Boolean(saved && areWholeDocumentsEquivalent(saved, { ...device, docId: saved.docId, metadata: { ...device.metadata, title: saved.metadata.title } }));
}
/**
 * Unsent edits the server refused (`isEditRefusal`), also as one merged update (MISS.md R21). Kept beside
 * the document's journal, so a restart does not send them again either: they are tried again when they
 * change (`key`), when the app or the server is updated, or when the user retries. Edits refused only for
 * what they make together with another writer's are also tried again when another one arrives (`document`).
 */
interface EditRefusal {
  version: 1;
  /** The unsent edits that were refused (`outboxKey`). */
  key: string;
  /** What this device's document held at that try (`documentVersion`), for a `MergeRefusal`. */
  document?: string;
  appVersion: string | null;
  /**
   * The hash of what the server's `/health` named as its deployment then (null: it named none). It is
   * only compared with the next one, so the server's text itself is not kept (review of #574).
   */
  serverRevisionHash: string | null;
  /** Only a code this app knows (`readRefusalCode`), otherwise the HTTP status. */
  code: string;
  status: number;
  /** As `readRefusalReason` rebuilds it: only words this app knows, never the server's text as it came. */
  reason?: string;
  /** The refused unsent edit the server named, and its place among the unsent edits (1 = the oldest). */
  operationId?: string;
  position?: number;
  at: string;
}
const REFUSAL_FILE = "refused.json";
/** The server refused an edit for what it makes together with another writer's: a repeated id (MISS.md R37), or text before the first page (R43). */
const isMergeRefusal = (error: unknown): error is CollaborationHttpError => isEditRefusal(error) && isMergeReason(error.details.reason);
/**
 * The server refused edits for nothing but what they make together with another writer's, and they could not be sent with
 * what that needs either (`sendSettled`). `document`: what this device's document held then.
 */
class MergeRefusal extends CollaborationHttpError {
  constructor(refusal: CollaborationHttpError, readonly document: string) {
    super(refusal.message, refusal.status, refusal.retryAfterMs, refusal.details);
  }
}
/** A refusal's code, status and reason as they are kept and logged: the reason rebuilt from known words only. */
function refusalCause(error: CollaborationHttpError): Pick<EditRefusal, "code" | "status" | "reason"> {
  const reason = readRefusalReason(error.details.reason);
  return { code: readRefusalCode(error.message, error.status), status: error.status, ...(reason ? { reason } : {}) };
}
function revisionHash(revision: string): string {
  return createHash("sha256").update(revision).digest("hex");
}
/** How long the server's deployment revision is taken as known before asking `/health` again. */
const SERVER_REVISION_TTL_MS = 10 * 60_000;
/**
 * A kept refusal, read like a reply: a file another build wrote can hold the server's code, reason or
 * revision as they came. Only what this app knows is taken, field by field, and a revision as its hash.
 */
function parseRefusal(raw: string): EditRefusal | undefined {
  const value: unknown = JSON.parse(raw);
  if (!isObject(value) || value.version !== 1 || typeof value.key !== "string" || !/^[0-9a-f]{64}$/.test(value.key)
    || typeof value.status !== "number" || typeof value.at !== "string" || !Number.isFinite(Date.parse(value.at))
    || !(value.appVersion === null || (typeof value.appVersion === "string" && /^[\x20-\x7E]{1,100}$/.test(value.appVersion)))) return undefined;
  const serverRevisionHash = typeof value.serverRevisionHash === "string" && /^[0-9a-f]{64}$/.test(value.serverRevisionHash)
    ? value.serverRevisionHash
    : typeof value.serverRevision === "string" ? revisionHash(value.serverRevision) : null;
  const reason = readRefusalReason(value.reason);
  const named = typeof value.operationId === "string" && /^[0-9a-f-]{36}$/i.test(value.operationId) && Number.isInteger(value.position);
  return {
    version: 1,
    key: value.key,
    ...(typeof value.document === "string" && /^[0-9a-f]{64}$/.test(value.document) ? { document: value.document } : {}),
    appVersion: value.appVersion,
    serverRevisionHash,
    code: readRefusalCode(value.code, value.status),
    status: value.status,
    ...(reason ? { reason } : {}),
    ...(named ? { operationId: value.operationId as string, position: value.position as number } : {}),
    at: new Date(value.at).toISOString(),
  };
}
/** A shared document's place in the registry. Replaced as a whole, never changed in place (`commitRegistry`). */
interface RegistryEntry {
  readonly sharedDocumentId: string;
  readonly actorId: string;
  readonly role: MemberRole;
  readonly operationId: string;
  readonly initialized: boolean;
  readonly staged?: boolean;
  readonly journalDirectory?: string;
}
/** The registry as it is on disk. Memory holds it frozen and takes a change only once it is written. */
interface Registry {
  readonly version: 1;
  readonly retiredJournals?: readonly string[];
  readonly files: Readonly<Record<string, RegistryEntry>>;
}
/** A change being made to the registry (`commitRegistry`): entries and the retired list are replaced. */
interface RegistryDraft {
  version: 1;
  retiredJournals?: readonly string[];
  files: Record<string, RegistryEntry>;
}
function frozenRegistry(registry: RegistryDraft): Registry {
  for (const entry of Object.values(registry.files)) Object.freeze(entry);
  Object.freeze(registry.files);
  if (registry.retiredJournals) Object.freeze(registry.retiredJournals);
  return Object.freeze(registry);
}
/** Whether two entries name the same record of the same shared document (a role may differ). */
function sameRecord(a: RegistryEntry | undefined, b: RegistryEntry): boolean {
  return Boolean(a) && a!.sharedDocumentId === b.sharedDocumentId && a!.actorId === b.actorId
    && (a!.journalDirectory ?? a!.sharedDocumentId) === (b.journalDirectory ?? b.sharedDocumentId);
}
export class CollaborationSessions {
  readonly directory: string;
  readonly auth: CollaborationAuth | null;
  /** 自分で決めた名前とアイコン、共有している相手の名前とアイコン。 */
  readonly profiles: CollaborationProfiles;
  /** The account's own small documents (writing-style sync). */
  readonly personalData: PersonalDataClient;
  private registry: Registry = frozenRegistry({ version: 1, files: {} });
  private sessions = new Map<string, Session>();
  /**
   * 登録済みで、まだ journal を開いていない共有教材 (送信待ちが無いと起動時に確かめたもの)。
   * 値は journal の素性。開くのは `session()` だけで、開いたら取り除く。
   */
  private dormant = new Map<string, SharedBinding>();
  /** 同じ教材の journal を開く・読む処理を1つずつにする (journal の書き手は常に1つ)。 */
  private journalTails = new Map<string, Promise<unknown>>();
  /** 最後に受け取った共有一覧の権限。後から開くセッションにも同じ制限をかける。 */
  private catalogRoles: { actorId: string | null; allowed: Map<string, MemberRole> } | null = null;
  private registryTail: Promise<void> = Promise.resolve();
  private retry?: ReturnType<typeof setInterval>;
  private readonly versionCaches = new Map<string, SharedVersionCache>();
  private versionCacheInvalidations: Promise<void> = Promise.resolve();
  private readonly deniedVersionHistory = new Set<string>();
  private readonly lifetime = new AbortController();
  private viewedFileId: string | null = null;
  private visibleFileIds = new Set<string>();
  private readonly approverWindow = new AsyncLocalStorage<number>();
  private readonly approvalWindows = new Map<string, number>();
  /** Where a title this device gave a material goes next: the catalog names the material too. */
  onTitleChange: (fileId: string, change: TitleChange) => Promise<void> = async () => {};
  /**
   * Where the time a material's content changed goes: an edit of this device, or one this device received while it
   * had the material open. The catalog lists it (`DesktopSharedCatalog`); the server's catalog does not move for edits.
   */
  onContentChange: (fileId: string, actorId: string, at: number) => void = () => {};
  /** The moves of the sync, for checking them against the protocol model (`formal/shared-sync`). Tests set it. */
  protocolTrace?: (move: DeviceProtocolMove) => void;
  private serverRevisionRead?: { value: string | null; at: number };
  /** Windows that may write to the shared sessions (`addWriter`). */
  private readonly writers = new Set<number>();
  constructor(
    userData: string,
    private readonly local: LocalSigmaDocStore,
    private readonly emit: (event: CollaborationEvent, approvalWindow?: number) => void,
    /** This app's version: edits the server refused are tried again once after an update. */
    private readonly appVersion: string | null = null,
  ) {
    this.directory = path.join(userData, "collaboration-v1");
    const config = collaborationConfig();
    this.auth = config ? new CollaborationAuth(this.directory, config) : null;
    this.profiles = new CollaborationProfiles(
      (route, init) => this.requestRaw(route, init),
      () => this.auth?.user()?.id ?? null,
    );
    this.personalData = new PersonalDataClient((route, init) => this.requestRaw(route, init), () => this.auth?.user()?.id ?? null);
  }
  async initialize(): Promise<void> {
    this.traced("restart");
    await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
    await this.auth?.initialize();
    try {
      const value: unknown = JSON.parse(
        await fs.readFile(path.join(this.directory, "registry.json"), "utf8"),
      );
      if (!isObject(value) || value.version !== 1 || !isObject(value.files))
        throw new Error("INVALID_REGISTRY");
      this.registry = frozenRegistry(value as unknown as RegistryDraft);
    } catch (error) {
      if (
        !(
          error &&
          typeof error === "object" &&
          "code" in error &&
          error.code === "ENOENT"
        )
      ) {
        // Preserve the invalid index; the independently checksummed journals remain authoritative.
        await fs
          .copyFile(
            path.join(this.directory, "registry.json"),
            path.join(this.directory, `registry-invalid-${Date.now()}.json`),
          )
          .catch(() => {});
        console.error(
          "[collaboration] rebuilding shared index from durable journals",
        );
      }
    }
    const folders = await fs
      .readdir(path.join(this.directory, "documents"), { withFileTypes: true })
      .catch(() => []);
    const recoveredEpochs = new Map<string, number>();
    // 起動時は Yjs 文書を復号せず、各 journal の素性と送信待ちの数だけを読む (`inspect`)。
    // 索引に無い journal を登録し直すときだけ、従来どおり復号して壊れていないことを確かめ、
    // 開いたものはそのままセッションに使う。
    const summaries = new Map<string, JournalSummary>();
    const scanned = new Map<string, SharedDocumentJournal>();
    // The registry as the journals on disk say it is; written below when it differs.
    const files: Record<string, RegistryEntry> = { ...this.registry.files };
    let repaired = false;
    for (const folder of folders) {
      if (!folder.isDirectory()) continue;
      const retired = this.registry.retiredJournals?.includes(folder.name)
        || await fs.access(path.join(this.directory, "documents", folder.name, "retired.json")).then(() => true, () => false);
      if (retired) {
        for (const [fileId, entry] of Object.entries(files)) {
          if ((entry.journalDirectory ?? entry.sharedDocumentId) === folder.name) {
            delete files[fileId];
            repaired = true;
          }
        }
        continue;
      }
      try {
        const folderPath = path.join(this.directory, "documents", folder.name);
        const summary = await SharedDocumentJournal.inspect(folderPath);
        summaries.set(folder.name, summary);
        const previous = files[summary.binding.localFileId];
        const previousEpoch = recoveredEpochs.get(summary.binding.localFileId);
        if (!previous || (previousEpoch !== undefined && summary.binding.epoch > previousEpoch)) {
          const recovered = await SharedDocumentJournal.open(folderPath);
          const { binding } = recovered;
          const intent = binding.epoch === 1
            ? await fs.readFile(path.join(this.directory, `initialize-${binding.localFileId}.json`), "utf8").then((raw) => JSON.parse(raw) as { operationId: string }).catch(() => null)
            : null;
          files[binding.localFileId] = {
            sharedDocumentId: binding.sharedDocumentId,
            actorId: this.auth?.user()?.id ?? "recovery",
            role: "viewer",
            initialized: !intent,
            operationId: intent?.operationId ?? randomUUID(),
            journalDirectory: folder.name,
          };
          recoveredEpochs.set(binding.localFileId, binding.epoch);
          repaired = true;
          scanned.set(folder.name, recovered);
        }
      } catch {
        /* The normal session open below reports corrupt registered journals. */
      }
    }
    if (repaired) await this.commitRegistry((draft) => { draft.files = files; });
    for (const [fileId, entry] of Object.entries(this.registry.files)) {
      try {
        const directory = entry.journalDirectory ?? entry.sharedDocumentId;
        if (!/^[A-Za-z0-9_-]+$/.test(directory))
          throw new Error("INVALID_BINDING");
        // 同じ journal を指す登録が2つあっても、文書の実体は共有しない (2つ目は開き直す)。
        const scannedJournal = scanned.get(directory);
        scanned.delete(directory);
        const summary = summaries.get(directory);
        // 送信待ちの無い教材は、初めて使うときに開く (`session`)。送信待ちがあるかもしれない
        // 教材 (未送信の編集・未初期化・段階共有中・未アップロードの画像・読めなかった journal) は
        // 従来どおりここで開き、再送の対象にする。
        if (!scannedJournal && summary?.binding.localFileId === fileId && !(await this.mayHavePendingWork(entry, summary))) {
          this.dormant.set(fileId, summary.binding);
          continue;
        }
        await this.attach(fileId, scannedJournal ?? await SharedDocumentJournal.open(
          path.join(this.directory, "documents", directory),
        ));
      } catch {
        console.error(
          "[collaboration] local shared session unavailable; original data retained",
        );
      }
    }
    // 登録に無い・退役した版など、セッションに使わなかったものだけを閉じる。
    for (const journal of scanned.values()) journal.document.destroy();
    if (this.auth) {
      this.retry = setInterval(() => {
        if (this.auth?.user())
          for (const [fileId, session] of this.sessions)
            if (session.outdated) this.followEpoch(fileId, session);
            else if (this.needsRetry(fileId, session))
              void this.backgroundFlush(fileId);
      }, 5000);
      this.retry.unref();
    }
  }
  private needsRetry(fileId: string, session: Session): boolean {
    const entry = this.registry.files[fileId];
    if (Date.now() < (session.retryAt ?? 0)) return false;
    if (session.stopped || session.failed || session.outdated || entry.staged || entry.actorId !== this.auth?.user()?.id) return false;
    if (!entry.initialized || session.journal.outbox().length || session.ink?.pending().length || session.repair ||
      (session.pendingAssetRevision ?? 0) !== (session.uploadedAssetRevision ?? 0)) return true;
    // Closed, clean documents catch up when viewed again. Only mounted views
    // need periodic reconciliation; durable pending work is retried above.
    return Boolean(session.viewing && (
      session.socket?.readyState !== WebSocket.OPEN ||
      Date.now() - (session.lastSynchronizedAt ?? 0) >= 60_000
    ));
  }
  private async recoverPendingAssets(fileId: string): Promise<void> {
    const session = this.require(fileId);
    const folder = path.join(this.directory, "assets", session.journal.binding.sharedDocumentId);
    const files = await fs.readdir(folder).catch(() => []);
    for (const file of files.filter((name) => name.endsWith(".json"))) {
      const cached = JSON.parse(await fs.readFile(path.join(folder, file), "utf8")) as { uploaded: boolean };
      if (!cached.uploaded) {
        session.pendingAssetRevision = 1;
        (session.unsentAssets ??= new Set()).add(file.slice(0, -5));
      }
    }
  }
  private async mayHavePendingWork(entry: Registry["files"][string], summary: JournalSummary): Promise<boolean> {
    if (!entry.initialized || entry.staged || summary.pending > 0) return true;
    if (await hasUnsentInk(path.join(this.directory, "documents", entry.journalDirectory ?? entry.sharedDocumentId, "ink")).catch(() => true)) return true;
    const folder = path.join(this.directory, "assets", summary.binding.sharedDocumentId);
    const files = await fs.readdir(folder).catch(() => []);
    for (const file of files.filter((name) => name.endsWith(".json"))) {
      try {
        const cached = JSON.parse(await fs.readFile(path.join(folder, file), "utf8")) as { uploaded: boolean };
        if (!cached.uploaded) return true;
      } catch {
        return true;
      }
    }
    return false;
  }
  /** Registers an opened journal as the file's session (the former startup path). */
  private async attach(fileId: string, journal: SharedDocumentJournal): Promise<Session> {
    const entry = this.registry.files[fileId];
    const session: Session = {
      journal,
      role: entry.role,
      status: this.auth?.user()?.id === entry.actorId ? "offline" : "permission-error",
      assets: {},
      tail: Promise.resolve(),
      viewing: (this.viewedFileId === fileId || this.visibleFileIds.has(fileId)) && entry.actorId === this.auth?.user()?.id,
    };
    if (!entry.initialized) session.startingNotebook = await this.readStartingNotebook(journal);
    const restriction = this.catalogRoles;
    if (restriction && entry.actorId === this.actorId() && restriction.actorId === this.actorId()) {
      const role = restriction.allowed.get(entry.sharedDocumentId);
      if (!role) session.status = "permission-error";
      else session.role = role;
    }
    const kept = await fs.readFile(path.join(journal.directory, REFUSAL_FILE), "utf8").catch(() => undefined);
    session.refusal = kept === undefined ? undefined : (() => { try { return parseRefusal(kept); } catch { return undefined; } })();
    // A file another build wrote keeps only what this app would have kept.
    if (session.refusal && kept !== JSON.stringify(session.refusal))
      await durableWrite(path.join(journal.directory, REFUSAL_FILE), JSON.stringify(session.refusal)).catch(() => {});
    this.sessions.set(fileId, session);
    if (session.status === "permission-error") this.invalidateCachedVersions(fileId);
    else if (entry.initialized && entry.actorId === this.actorId() && isSharedNotebook(journal.document)) {
      const cached = await this.cachedInk(journal);
      if (cached) await this.openInk(fileId, session, cached);
    }
    this.dormant.delete(fileId);
    try {
      await this.loadAssets(fileId, false);
      await this.recoverPendingAssets(fileId);
    } catch {
      console.error(
        "[collaboration] local shared session unavailable; original data retained",
      );
    }
    return session;
  }
  private withJournal<T>(fileId: string, run: () => Promise<T>): Promise<T> {
    const result = (this.journalTails.get(fileId) ?? Promise.resolve()).then(run);
    const tail = result.catch(() => {});
    this.journalTails.set(fileId, tail);
    void tail.then(() => {
      if (this.journalTails.get(fileId) === tail) this.journalTails.delete(fileId);
    });
    return result;
  }
  /**
   * The file's session, opening its journal on first use. A file left closed at startup had
   * nothing to send, and only an open session can queue more, so nothing waits on it.
   * The renderer learns about the new session from `reset`, as for any other registration.
   */
  private session(fileId: string): Promise<Session> {
    const open = this.sessions.get(fileId);
    if (open) return Promise.resolve(open);
    if (!this.has(fileId)) return Promise.reject(new Error("SHARED_SESSION_REQUIRED"));
    return this.withJournal(fileId, async () => {
      const existing = this.sessions.get(fileId);
      if (existing) return existing;
      const entry = this.registry.files[fileId];
      if (!entry) throw new Error("SHARED_SESSION_REQUIRED");
      const directory = entry.journalDirectory ?? entry.sharedDocumentId;
      let journal: SharedDocumentJournal;
      try {
        if (!/^[A-Za-z0-9_-]+$/.test(directory)) throw new Error("INVALID_BINDING");
        journal = await SharedDocumentJournal.open(path.join(this.directory, "documents", directory));
      } catch {
        console.error(
          "[collaboration] local shared session unavailable; original data retained",
        );
        throw new Error("SHARED_SESSION_UNAVAILABLE");
      }
      if (!sameRecord(this.registry.files[fileId], entry)) {
        journal.document.destroy();
        throw new Error("SHARED_SESSION_REQUIRED");
      }
      // A file opened because it is viewed is synchronized by `view` / `visibleFiles` itself.
      const session = await this.attach(fileId, journal);
      this.emit({ type: "reset", fileId });
      return session;
    });
  }
  /** Opens a not-yet-opened file that this account is looking at; other files stay closed. */
  private async openViewed(fileId: string): Promise<Session | undefined> {
    const open = this.sessions.get(fileId);
    if (open || !this.dormant.has(fileId)) return open;
    if (this.registry.files[fileId]?.actorId !== this.auth?.user()?.id) return undefined;
    return this.session(fileId).catch(() => undefined);
  }
  /**
   * Reads a not-yet-opened journal for a read-only preview without registering a session
   * (registering would make every renderer reread its sessions). It holds the same per-file
   * turn as `session()`, so no writer can open the journal while it is read.
   */
  private readDormant(fileId: string): Promise<SigmaDocument> {
    return this.withJournal(fileId, async () => {
      const open = this.sessions.get(fileId);
      if (open) return parseSigmaDocument(open.journal.document.project());
      const entry = this.registry.files[fileId];
      const directory = entry?.journalDirectory ?? entry?.sharedDocumentId;
      if (!directory || !/^[A-Za-z0-9_-]+$/.test(directory)) throw new Error("SHARED_SESSION_UNAVAILABLE");
      const journal = await SharedDocumentJournal.open(path.join(this.directory, "documents", directory));
      try {
        return parseSigmaDocument(journal.document.project());
      } finally {
        journal.document.destroy();
      }
    });
  }
  /** The shared document as stored locally, opening its session on first use. */
  async read(fileId: string): Promise<SigmaDocument | undefined> {
    if (!this.has(fileId)) return undefined;
    await this.session(fileId);
    return this.project(fileId);
  }
  has(fileId: string): boolean {
    return Boolean(this.registry.files[fileId]);
  }
  withApproverInWindow<T>(windowId: number, run: () => Promise<T>): Promise<T> {
    return this.approverWindow.run(windowId, run);
  }
  isShared(fileId: string): boolean {
    return this.has(fileId);
  }
  project(fileId: string): SigmaDocument | undefined {
    const session = this.sessions.get(fileId);
    if (!session && this.has(fileId))
      throw new Error("SHARED_SESSION_UNAVAILABLE");
    return session && this.deviceDocument(session);
  }
  /** What this device has of a record: the body and, of a 2.1 material, its strokes. What is not sent yet is in both. */
  private deviceDocument(session: Session): SigmaDocument {
    return session.startingNotebook ?? session.ink?.project(session.journal.document) ?? parseSigmaDocument(session.journal.document.project());
  }
  async boundarySave(
    fileId: string,
    document: SigmaDocument,
  ): Promise<{ ok: boolean; revision?: number; error?: string }> {
    const session = await this.session(fileId);
    await session.tail;
    await session.journal.flush();
    // A legacy JSON save is never promoted into a CRDT mutation.
    if (!areWholeDocumentsEquivalent(document, this.project(fileId)!))
      return { ok: false, error: "SHARED_SESSION_WRITE_REQUIRED" };
    return { ok: true, revision: 1 };
  }
  async info(): Promise<CollaborationInfo> {
    const user = this.auth?.user() ?? null;
    // 本人が決めた名前とアイコン。初回だけ取りに行くが、画面の起動を待たせないよう短く切り上げる
    // (間に合わなければ Google の名前とアイコンで出し、取れたぶんは次の info から使う)。
    const profile = user
      ? (this.profiles.cached() ?? await Promise.race([
          this.profiles.current(),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), PROFILE_INFO_WAIT_MS)),
        ]))
      : null;
    const displayName = profile?.displayName ?? user?.displayName;
    return {
      configured: Boolean(this.auth),
      user: user ? {
        actorId: user.id,
        ...(user.email ? { email: user.email } : {}),
        ...(displayName ? { displayName } : {}),
        ...(user.displayName && displayName !== user.displayName ? { providerDisplayName: user.displayName } : {}),
        ...(user.avatarUrl ? { avatarUrl: user.avatarUrl } : {}),
        ...(profile && profile.avatarVersion > 0 ? { avatarVersion: profile.avatarVersion } : {}),
      } : null,
      sessions: user
        ? [...this.sessions.keys()]
            .filter((id) => this.registry.files[id].actorId === user.id)
            .map((id) => this.describe(id))
        : [],
      // 開く前の教材も共有されている。セッションが届くまで画面は書き込ませない。
      restrictedFileIds: Object.keys(this.registry.files),
    };
  }
  describe(fileId: string): SessionInfo {
    const session = this.require(fileId);
    return {
      binding: session.journal.binding,
      state: toBase64(session.journal.document.snapshot()),
      role: session.role,
      status: session.status,
      actorId: this.registry.files[fileId].actorId,
      assets: { ...session.assets },
      detail: this.syncDetail(session),
      journal: path.basename(session.journal.directory),
      ...(session.inputPause ? { inputPaused: true } : {}),
    };
  }
  async start(fileId: string, document: SigmaDocument): Promise<SessionInfo> {
    if (!this.auth?.user()) throw new Error("AUTH_REQUIRED");
    if (this.has(fileId)) {
      await this.flush(fileId, true);
      return this.describe(fileId);
    }
    await this.checkNotebookStart(document);
    await assertShareable(document);
    const local = await this.local.loadDocumentForSharing(fileId);
    if (!local || local.docId !== document.docId || local.version !== document.version)
      throw new Error("INVALID_DOCUMENT");
    const intentPath = path.join(this.directory, `initialize-${fileId}.json`);
    let operationId: string;
    try {
      operationId = (
        JSON.parse(await fs.readFile(intentPath, "utf8")) as {
          operationId: string;
        }
      ).operationId;
    } catch (error) {
      if (
        !(
          error &&
          typeof error === "object" &&
          "code" in error &&
          error.code === "ENOENT"
        )
      )
        throw error;
      operationId = randomUUID();
      await durableWrite(intentPath, JSON.stringify({ operationId }));
    }
    const created = await this.request<{ id: string; epoch: number }>(
      "/documents",
      { operationId },
    );
    validateDocumentIdentity(created);
    const directory = path.join(this.directory, "documents", created.id);
    let journal: SharedDocumentJournal;
    try {
      journal = await SharedDocumentJournal.open(directory);
    } catch (error) {
      if (
        !(
          error &&
          typeof error === "object" &&
          "code" in error &&
          error.code === "ENOENT"
        )
      )
        throw error;
      const shared = new SharedDocument();
      const normalized = await this.prepareInitialAssets(created.id, document);
      shared.initialize(await this.initialValue(directory, normalized), {
        sharedDocumentId: created.id,
        epoch: created.epoch,
      });
      const binding = {
        localFileId: fileId,
        docId: document.docId,
        sharedDocumentId: created.id,
        epoch: created.epoch,
        protocol: 1 as const,
      };
      journal = await SharedDocumentJournal.create(directory, binding, shared);
    }
    if (
      journal.binding.localFileId !== fileId ||
      journal.binding.docId !== document.docId
    )
      throw new Error("SESSION_IDENTITY_MISMATCH");
    await durableWrite(
      path.join(directory, "initial-state.txt"),
      toBase64(journal.document.snapshot()),
    );
    const owner = this.auth.user()!.id;
    await this.commitRegistry((draft) => {
      draft.files[fileId] = { sharedDocumentId: created.id, actorId: owner, role: "owner", operationId, initialized: false };
    });
    this.sessions.set(fileId, {
      journal,
      role: "owner",
      startingNotebook: await this.readStartingNotebook(journal),
      status: "syncing",
      tail: Promise.resolve(),
      assets: {},
      viewing: (this.viewedFileId === fileId || this.visibleFileIds.has(fileId)),
    });
    await this.loadAssets(fileId, false);
    void this.backgroundFlush(fileId);
    return this.describe(fileId);
  }
  private recoveryTail: Promise<unknown> = Promise.resolve();
  recoverLocked(): Promise<{ saved: number; failed: number }> {
    const actor = this.actorId();
    if (!actor) return Promise.reject(new Error("AUTH_REQUIRED"));
    const run = this.recoveryTail.then(() => this.moveLockedToLocal(actor));
    this.recoveryTail = run.catch(() => {});
    return run;
  }
  private async moveLockedToLocal(actor: string): Promise<{ saved: number; failed: number }> {
    if (actor !== this.actorId()) throw new Error("ACCOUNT_CHANGED");
    const documents = await this.request<{ id: string; title: string }[]>("/billing/locked");
    let savedCount = 0, failedCount = 0;
    for (const item of documents) {
      try {
      const snapshot = await this.request<RecoverySnapshot>(`/documents/${item.id}/recovery`);
      const shared = new SharedDocument(fromBase64(snapshot.state, MAX_DOCUMENT_BYTES));
      try {
        // 2.1 の手書きは本文の外 (まとまりの状態) にある。組が揃わなければ、本文だけで移したことにしない。
        const chunks = await this.recoveryChunks(item.id, snapshot);
        const value = withRecoveredInk(item.id, shared, snapshot, chunks);
        const replace = async (value: unknown): Promise<unknown> => {
          if (typeof value === "string" && value.startsWith("sigma-doc-storage://")) {
            const id = value.slice(20);
            if (!/^[A-Za-z0-9_-]{1,180}$/.test(id)) throw new Error("INVALID_ASSET");
            const response = await this.requestRaw(`/documents/${item.id}/recovery/assets/${id}`);
            return sharedImageSource(response.headers.get("Content-Type"), await readResponseBytes(response, MAX_ASSET_BYTES));
          }
          if (Array.isArray(value)) return Promise.all(value.map(replace));
          if (!isObject(value)) return value;
          return Object.fromEntries(await Promise.all(Object.entries(value).map(async ([key, child]) => [key, await replace(child)])));
        };
        const document = parseSigmaDocument(await replace(value));
        if (actor !== this.actorId()) throw new Error("ACCOUNT_CHANGED");
        // Stable identity makes a failed online deletion retryable after restart
        // without repeatedly creating the same local copy.
        const docId = `doc_recovered_${createHash("sha256").update(JSON.stringify([actor, item.id, snapshot.state, ...(chunks.length ? [chunks] : [])])).digest("hex")}`;
        // Not into a workspace I share, where the catalog would upload it again.
        const place = await this.local.privateFilePlace();
        await this.local.withLocalLibrary(async () => {
          const candidates = (await this.local.listFiles()).filter(file => file.docId === docId);
          let verified = false;
          for (const file of candidates) {
            const saved = await this.local.loadDocument(file.fileId).catch(() => null);
            if (saved && matchesInkSet(saved, snapshot.ink?.set) && areSigmaDocumentsEquivalent(saved, { ...document, docId, metadata: { ...document.metadata, title: saved.metadata.title } })) { verified = true; break; }
          }
          if (!verified) {
            const created = await this.local.createFileFromDocument({ ...place, document: { ...document, docId } });
            const saved = await this.local.loadDocument(created.file.fileId);
            // 線は組と ID・本数・hash まで揃っていること (手書きが欠けたまま削除へ進まない)。
            if (!saved || !areSigmaDocumentsEquivalent(saved, created.document) || !matchesInkSet(saved, snapshot.ink?.set)) throw new Error("LOCAL_RECOVERY_VERIFY_FAILED");
          }
        });
        if (actor !== this.actorId()) throw new Error("ACCOUNT_CHANGED");
        // Only retire the server document after its complete local body/assets
        // were saved and read back successfully. Server deletion is owner-only.
        await this.request(`/documents/${item.id}/delete`, {});
      } finally { shared.destroy(); }
      savedCount++;
      } catch {
        if (actor !== this.actorId()) throw new Error("ACCOUNT_CHANGED");
        failedCount++;
      }
    }
    return { saved: savedCount, failed: failedCount };
  }
  /** ロックされた 2.1 の教材の、組に並ぶまとまりの状態 (`GET recovery/chunks` をページごとに)。組が無ければ空。 */
  private async recoveryChunks(id: string, snapshot: RecoverySnapshot): Promise<RecoveryChunk[]> {
    const set = snapshot.ink?.set;
    if (!set?.chunks.length) return [];
    const chunks: RecoveryChunk[] = [];
    let after: string | undefined;
    for (let page = 0; page <= set.chunks.length; page++) {
      const query = `set=${encodeURIComponent(String(set.revision))}${after ? `&after=${encodeURIComponent(after)}` : ""}`;
      const response = await this.request<{ chunks: RecoveryChunk[]; next?: string }>(`/documents/${id}/recovery/chunks?${query}`);
      chunks.push(...response.chunks);
      if (!response.next) return chunks;
      after = response.next;
    }
    throw new Error("PROTOCOL_ERROR");
  }
  async retainLocal(fileId: string): Promise<void> {
    const entry = this.registry.files[fileId];
    if (!entry || entry.actorId !== this.actorId()) throw new Error("ACCOUNT_CHANGED");
    const session = await this.session(fileId);
    await session.tail;
    await session.journal.compact();
    await this.loadAssets(fileId, false);
    const replace = (value: unknown): unknown => {
      if (typeof value === "string" && value.startsWith("sigma-doc-storage://")) {
        const source = session.assets[value.slice(20)];
        if (!source) throw new Error("MISSING_ASSET");
        return source;
      }
      if (Array.isArray(value)) return value.map(replace);
      if (!isObject(value)) return value;
      return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, replace(child)]));
    };
    const document = parseSigmaDocument(replace(this.project(fileId)!));
    const listed = await this.local.withLocalLibrary(() => this.local.listFiles());
    // Only a material without a row needs a place (asking for one may create a personal workspace).
    const place = listed.some(file => file.fileId === fileId) ? {} : await this.local.privateFilePlace();
    await this.local.withLocalLibrary(async () => {
      const file = (await this.local.listFiles()).find(file => file.fileId === fileId);
      if (!file) {
        // A material made inside a shared place has no row in this PC's library. Give it one under the
        // same id, outside the places I share, or it disappears together with its share (MISS R28).
        await this.local.createFileFromDocument({ ...place, document }, { fileId });
        return;
      }
      const saved = await this.local.saveDocument(fileId, document, { expectedRevision: file.revision });
      if (!saved.ok) throw new Error(saved.error ?? "LOCAL_SAVE_FAILED");
    });
    // Keep the receipt with its retired journal, but never reuse it for a new share.
    const intentPath = path.join(this.directory, `initialize-${fileId}.json`);
    const intent = await fs.readFile(intentPath, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (intent !== null) {
      await durableWrite(path.join(this.directory, "documents", entry.journalDirectory ?? entry.sharedDocumentId, "retired-initialize.json"), intent);
      await fs.rm(intentPath);
    }
    // The registry first: until it names the record retired, the record stays in use (and is read at
    // startup), so a failed write leaves nothing only in a retired record.
    const retiredJournal = entry.journalDirectory ?? entry.sharedDocumentId;
    await this.commitRegistry((draft) => {
      draft.retiredJournals = [...(draft.retiredJournals ?? []), retiredJournal];
      delete draft.files[fileId];
    });
    await durableWrite(path.join(this.directory, "documents", retiredJournal, "retired.json"), JSON.stringify({ localFileId: fileId }))
      .catch(() => console.error("[collaboration] the retired journal is named in the registry only"));
    session.stopped = true;
    session.socket?.close();
    this.sessions.delete(fileId);
    // An open editor still holds the ended session and would stay read-only: let it drop the session.
    this.emit({ type: "reset", fileId });
  }
  actorId(): string | null { return this.auth?.user()?.id ?? null; }
  bindings(): { fileId: string; sharedDocumentId: string; actorId: string; docId?: string }[] {
    return Object.entries(this.registry.files).map(([fileId, entry]) => ({ fileId, sharedDocumentId: entry.sharedDocumentId, actorId: entry.actorId, docId: (this.sessions.get(fileId)?.journal.binding ?? this.dormant.get(fileId))?.docId }));
  }
  restrictCatalog(allowed: Map<string, MemberRole>): void {
    this.catalogRoles = { actorId: this.actorId(), allowed };
    for (const [fileId, entry] of Object.entries(this.registry.files)) {
      if (entry.actorId === this.actorId() && allowed.has(entry.sharedDocumentId)) this.deniedVersionHistory.delete(fileId);
      if (!this.sessions.has(fileId) && entry.actorId === this.actorId() && !allowed.has(entry.sharedDocumentId)) {
        this.invalidateCachedVersions(fileId);
      }
    }
    for (const [fileId, session] of this.sessions) {
      const entry = this.registry.files[fileId];
      if (entry.actorId !== this.actorId()) { session.socket?.close(); this.status(fileId, "permission-error"); continue; }
      const role = allowed.get(entry.sharedDocumentId);
      if (!role) { session.socket?.close(); this.status(fileId, "permission-error"); }
      else { session.role = role; if (session.status === "permission-error") this.status(fileId, "offline"); }
    }
  }
  async initializeCatalogDocument(fileId: string, sharedDocumentId: string, operationId: string, document: SigmaDocument, staged = false): Promise<void> {
    const actorId = this.actorId();
    if (!actorId) throw new Error("AUTH_REQUIRED");
    if (this.has(fileId)) {
      if (this.registry.files[fileId].actorId !== actorId || this.registry.files[fileId].sharedDocumentId !== sharedDocumentId) throw new Error("SESSION_IDENTITY_MISMATCH");
      return;
    }
    await this.checkNotebookStart(document);
    await assertShareable(document);
    const directory = path.join(this.directory, "documents", sharedDocumentId);
    let journal: SharedDocumentJournal;
    try { journal = await SharedDocumentJournal.open(directory); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      const normalized = await this.prepareInitialAssets(sharedDocumentId, document);
      const shared = new SharedDocument();
      shared.initialize(await this.initialValue(directory, normalized), { sharedDocumentId, epoch: 1 });
      journal = await SharedDocumentJournal.create(directory, { localFileId: fileId, docId: document.docId, sharedDocumentId, epoch: 1, protocol: 1 }, shared);
    }
    if (journal.binding.localFileId !== fileId || journal.binding.docId !== document.docId) throw new Error("SESSION_IDENTITY_MISMATCH");
    const initialPath = path.join(directory, "initial-state.txt");
    try { await fs.access(initialPath); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      await durableWrite(initialPath, toBase64(journal.document.snapshot()));
    }
    if (actorId !== this.actorId()) throw new Error("ACCOUNT_CHANGED");
    await this.commitRegistry((draft) => {
      draft.files[fileId] = { sharedDocumentId, actorId, role: "editor", operationId, initialized: false, staged };
    });
    this.sessions.set(fileId, { journal, startingNotebook: await this.readStartingNotebook(journal), role: "editor", status: "syncing", tail: Promise.resolve(), assets: {}, viewing: (this.viewedFileId === fileId || this.visibleFileIds.has(fileId)) });
    await this.loadAssets(fileId, false);
  }
  async activateCatalogDocuments(fileIds: string[]): Promise<void> {
    for (const fileId of fileIds) {
      const entry = this.registry.files[fileId];
      if (!entry || entry.actorId !== this.actorId()) throw new Error("ACCOUNT_CHANGED");
    }
    await this.commitRegistry((draft) => {
      for (const fileId of fileIds) {
        const entry = draft.files[fileId];
        if (entry) draft.files[fileId] = { ...entry, staged: false };
      }
    });
    // Each file syncs independently (flush dedupes per file); overlap a few at a time
    // instead of paying one upload round trip per document in sequence.
    for (let offset = 0; offset < fileIds.length; offset += 4)
      await Promise.all(fileIds.slice(offset, offset + 4).map(fileId => this.flush(fileId, true)));
  }
  /** Read-only projection (no journal, socket, presence or catalog mutation): lets the workspace read shared bodies, e.g. to list comments. */
  async previewCatalogDocument(fileId: string, sharedDocumentId: string, options?: { assets?: boolean }): Promise<SigmaDocument> {
    const actor = this.actorId();
    if (!actor) throw new Error("AUTH_REQUIRED");
    let session: Session | undefined;
    let dormant: SharedBinding | undefined;
    let canUseLocal = false;
    const refreshLocal = () => {
      session = this.sessions.get(fileId);
      const binding = this.registry.files[fileId];
      // A thumbnail request may overlap the first open, a permission change or logout.
      dormant = session ? undefined : this.dormant.get(fileId);
      const restriction = this.catalogRoles;
      const dormantAllowed = Boolean(dormant && (!restriction || restriction.actorId !== actor || restriction.allowed.has(sharedDocumentId)));
      canUseLocal = Boolean(actor === this.actorId() && binding?.actorId === actor && binding.sharedDocumentId === sharedDocumentId && (session
        ? !session.stopped && !session.failed && session.status !== "permission-error"
        : dormantAllowed));
    };
    refreshLocal();
    let useLocal = false;
    let document: SigmaDocument;
    try {
      const snapshot = await this.request<{ state: string; epoch: number }>(`/documents/${sharedDocumentId}/snapshot`);
      validateSnapshot(snapshot, sharedDocumentId, false);
      refreshLocal();
      const shared = new SharedDocument(fromBase64(snapshot.state, MAX_DOCUMENT_BYTES));
      useLocal = canUseLocal && (session?.journal.binding ?? dormant)!.epoch === snapshot.epoch;
      try {
        // Combine the fresh remote state with pending local edits in an isolated
        // CRDT. Never let an idle local journal hide newer remote content.
        if (useLocal && session) for (const pending of session.journal.outbox()) {
          shared.applyUpdate(fromBase64(pending.update, MAX_UPDATE_BYTES));
        }
        ({ document } = readMerged(shared));
      } finally { shared.destroy(); }
    } catch (error) {
      // Offline access keeps the same account's already-opened document available.
      // Authorization failures must never use this fallback.
      const offline = (error instanceof CollaborationHttpError && error.status >= 500) || error instanceof TypeError || (error instanceof Error && (error.name === "TimeoutError" || /^(NETWORK_UNAVAILABLE|HTTP_5\d\d|fetch failed)$/.test(error.message)));
      refreshLocal();
      if (!canUseLocal || !offline) throw error;
      useLocal = true;
      document = session ? this.project(fileId)! : await this.readDormant(fileId);
    }
    // Text-only readers (comment scans) skip the image download; sources stay as storage references.
    if (options?.assets === false) {
      if (actor !== this.actorId()) throw new Error("ACCOUNT_CHANGED");
      return document;
    }
    const images = new Map<string, string>();
    let totalAssetBytes = 0;
    // Keep text visible even when a large document exceeds the thumbnail budget.
    const previewAssetBudget = MAX_ASSET_BYTES * 3;
    const omittedImage = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    const embed = async (value: unknown): Promise<unknown> => {
      if (Array.isArray(value)) { const result = []; for (const child of value) result.push(await embed(child)); return result; }
      if (!isObject(value)) return value;
      const result: Record<string, unknown> = {};
      for (const [key, child] of Object.entries(value)) {
        const match = key === "src" && typeof child === "string" ? STORAGE_SOURCE.exec(child) : null;
        if (!match) { result[key] = await embed(child); continue; }
        const id = match[1];
        if (!images.has(id) && totalAssetBytes >= previewAssetBudget) images.set(id, omittedImage);
        if (!images.has(id) && useLocal) {
          try {
            const source = session
              ? await this.asset(fileId, id, undefined, false)
              : await this.cachedAsset(sharedDocumentId, id);
            totalAssetBytes += parseSharedImage(source).bytes.byteLength;
            images.set(id, totalAssetBytes > previewAssetBudget ? omittedImage : source);
          } catch (error) {
            if (!(error instanceof Error && (error.message === "MISSING_ASSET" || (error as NodeJS.ErrnoException).code === "ENOENT"))) throw error;
          }
        }
        if (!images.has(id)) {
          const response = await this.requestRaw(`/documents/${sharedDocumentId}/assets/${id}`);
          const reader = response.body?.getReader();
          if (!reader) throw new Error("MISSING_ASSET");
          const chunks: Uint8Array[] = [];
          let assetBytes = 0;
          let omitted = false;
          try {
            for (;;) {
              const { done, value } = await reader.read();
              if (done) break;
              totalAssetBytes += value.byteLength;
              assetBytes += value.byteLength;
              if (totalAssetBytes > previewAssetBudget || assetBytes > MAX_ASSET_BYTES) {
                await reader.cancel(); omitted = true; break;
              }
              chunks.push(value);
            }
          } finally { reader.releaseLock(); }
          images.set(id, omitted ? omittedImage : sharedImageSource(response.headers.get("Content-Type"), Buffer.concat(chunks)));
        }
        result[key] = images.get(id);
      }
      return result;
    };
    const result = parseSigmaDocument(await embed(document));
    if (actor !== this.actorId()) throw new Error("ACCOUNT_CHANGED");
    return result;
  }
  async openCatalogDocument(fileId: string, sharedDocumentId: string): Promise<SigmaDocument> {
    const actorId = this.actorId();
    if (!actorId) throw new Error("AUTH_REQUIRED");
    if (this.has(fileId)) {
      if (this.registry.files[fileId].actorId !== actorId) throw new Error("ACCOUNT_CHANGED");
      if (this.registry.files[fileId].sharedDocumentId !== sharedDocumentId) throw new Error("SESSION_IDENTITY_MISMATCH");
      const session = await this.session(fileId);
      if (session.status === "permission-error") throw new Error("READ_ONLY");
      return this.project(fileId)!;
    }
    const snapshot = await this.request<{ state: string; role: MemberRole; epoch: number }>(`/documents/${sharedDocumentId}/snapshot`);
    validateSnapshot(snapshot, sharedDocumentId);
    if (actorId !== this.actorId()) throw new Error("ACCOUNT_CHANGED");
    const journalDirectory = `${sharedDocumentId}-${actorId}-epoch-${snapshot.epoch}`;
    const directory = path.join(this.directory, "documents", journalDirectory);
    let journal: SharedDocumentJournal;
    try { journal = await SharedDocumentJournal.open(directory); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      const shared = new SharedDocument(fromBase64(snapshot.state, MAX_DOCUMENT_BYTES));
      const document = parseSigmaDocument(shared.project());
      journal = await SharedDocumentJournal.create(directory, { localFileId: fileId, docId: document.docId, sharedDocumentId, epoch: snapshot.epoch, protocol: 1 }, shared);
    }
    if (journal.binding.localFileId !== fileId) throw new Error("SESSION_IDENTITY_MISMATCH");
    const operationId = randomUUID();
    await this.commitRegistry((draft) => {
      draft.files[fileId] = { sharedDocumentId, actorId, role: snapshot.role, operationId, initialized: true, journalDirectory };
    });
    this.sessions.set(fileId, { journal, role: snapshot.role, status: "syncing", tail: Promise.resolve(), assets: {}, viewing: (this.viewedFileId === fileId || this.visibleFileIds.has(fileId)) });
    // From here on every write to this file goes through the session, so hand it to the
    // renderers now (a later open returns early above and announces nothing). The snapshot
    // is current; edits are journaled locally and sent once the first sync gets through.
    // That sync also downloads images, which `assetResponse` fetches on demand meanwhile.
    this.emit({ type: "reset", fileId });
    void this.backgroundFlush(fileId);
    return this.project(fileId)!;
  }
  async join(token: string): Promise<{ fileId: string }> {
    const { sharedDocumentId } = await this.request<{
      sharedDocumentId: string;
    }>("/invitations/accept", { token });
    if (!isRemoteId(sharedDocumentId)) throw new Error("INVALID_DOCUMENT_RESPONSE");
    const existing = Object.entries(this.registry.files).find(
      ([, value]) => value.sharedDocumentId === sharedDocumentId,
    );
    if (existing) return { fileId: existing[0] };
    const snapshot = await this.request<{
      state: string;
      role: MemberRole;
      epoch: number;
    }>(`/documents/${sharedDocumentId}/snapshot`);
    validateSnapshot(snapshot, sharedDocumentId);
    const journalDirectory = snapshot.epoch === 1 ? sharedDocumentId : `${sharedDocumentId}-epoch-${snapshot.epoch}`;
    const directory = path.join(this.directory, "documents", journalDirectory);
    let journal: SharedDocumentJournal;
    try {
      // A previous attempt may have saved the journal before the index write failed.
      journal = await SharedDocumentJournal.open(directory);
      if (journal.binding.sharedDocumentId !== sharedDocumentId || journal.binding.epoch !== snapshot.epoch)
        throw new Error("SESSION_IDENTITY_MISMATCH");
    } catch (error) {
      if (!(error && typeof error === "object" && "code" in error && error.code === "ENOENT")) throw error;
      const document = new SharedDocument(fromBase64(snapshot.state, MAX_DOCUMENT_BYTES));
      const projected = parseSigmaDocument(document.project());
      // The joined material's own file stays on this PC; the shared workspace lists it through the catalog.
      const place = await this.local.privateFilePlace();
      const created = await this.local.withLocalLibrary(() => this.local.createFileFromDocument({ ...place, document: projected }));
      if (!created.file) throw new Error("LOCAL_SAVE_FAILED");
      journal = await SharedDocumentJournal.create(directory, {
        localFileId: created.file.fileId,
        docId: projected.docId,
        sharedDocumentId,
        epoch: snapshot.epoch,
        protocol: 1,
      }, document);
    }
    const fileId = journal.binding.localFileId;
    const entry: RegistryEntry = {
      sharedDocumentId,
      actorId: this.auth!.user()!.id,
      role: snapshot.role,
      operationId: randomUUID(),
      initialized: true,
      journalDirectory,
    };
    await this.commitRegistry((draft) => { draft.files[fileId] = entry; });
    this.sessions.set(fileId, {
      journal,
      role: snapshot.role,
      status: "syncing",
      tail: Promise.resolve(),
      assets: {},
      viewing: (this.viewedFileId === fileId || this.visibleFileIds.has(fileId)),
    });
    await this.loadAssets(fileId, true);
    await this.flush(fileId, true);
    return { fileId };
  }
  update(
    fileId: string,
    encoded: string,
    operationId: string,
    kind: "manual" | "undo" | "redo",
    epoch: number,
    journal?: string,
    pairedInk?: InkIntent,
    /** False for a title that comes from the catalog's side (`retitle`). */
    reportTitle = true,
  ): Promise<void> {
    const session = this.sessions.get(fileId);
    if (!session) return this.session(fileId).then(() => this.update(fileId, encoded, operationId, kind, epoch, journal, pairedInk, reportTitle));
    // An edit of the record this one replaced by following the server's version: its window had not
    // taken the new record yet. It is kept in that record and its copy, in that record's order.
    const from = session.followedFrom;
    if (from && journal !== undefined && journal !== path.basename(session.journal.directory) && journal === path.basename(from.journal.directory))
      return this.serial(from, () => this.keepFollowedEdit(fileId, from, encoded, operationId, kind, epoch));
    return this.serial(session, async () => {
      if (session.followed && this.sessions.get(fileId) !== session
        && (journal === undefined || journal === path.basename(session.journal.directory)))
        return this.keepFollowedEdit(fileId, session, encoded, operationId, kind, epoch);
      // An edit made on a previous record (before a restored version) builds on content this one does not have.
      if (epoch !== session.journal.binding.epoch || this.sessions.get(fileId) !== session
        || (journal !== undefined && journal !== path.basename(session.journal.directory)))
        throw new Error("EPOCH_CHANGED");
      if (
        session.role === "viewer" ||
        session.stopped ||
        session.failed ||
        session.status === "permission-error"
      )
        throw new Error("READ_ONLY");
      this.status(fileId, "local-saving");
      try {
        const { update, marks } = this.checkWritten(fileId, session, encoded);
        await this.adoptForeignAssets(fileId, updateAssetReferences([update]));
        const identity: OperationIdentity = {
          operationId,
          actorId: this.registry.files[fileId].actorId,
          kind,
        };
        const title = session.journal.document.title();
        // queue-ink follows update over IPC. An in-flight sync can see the journal before that
        // second call. Persist its other half first so even a restart cannot send the page alone.
        if (pairedInk) {
          if (!session.ink || !pairedInk.unplace.length) throw new Error("INVALID_INK_INTENT");
          session.stagingInk = operationId;
          await durableWrite(path.join(session.journal.directory, "paired-ink.json"), JSON.stringify({ operationId, intent: pairedInk, kind }));
        }
        await session.journal.append(update, identity, true);
        if (pairedInk) await this.finishInkPair(session);
        this.contentChanged(fileId, "edit", operationId);
        if (reportTitle) await this.titleChanged(fileId, title, kind !== "manual");
        this.emit({ type: "update", fileId, epoch: session.journal.binding.epoch, update: encoded, ...(marks ? { marks: toBase64(marks) } : {}), identity });
        // Refused edits keep saying so (and where to look) until they are tried again.
        this.status(fileId, session.refusal ? "sync-rejected" : "local-saved");
        void this.backgroundFlush(fileId);
      } catch (error) {
        session.failed = true;
        this.status(fileId, "save-error");
        this.logSaveFailure("shared-document-save-failed", fileId, error, { operationId });
        throw error;
      }
    });
  }
  /** An edit of a window as the journal takes it: with the `marks` that it needs beside edits which that window had not received. */
  private checkWritten(fileId: string, { journal }: Session, encoded: string): { update: Uint8Array; marks?: Uint8Array } {
    const check = (update: Uint8Array) => journal.document.prepareUpdate(update, (document) => { parseSigmaDocument(document); }).destroy();
    const written = fromBase64(encoded);
    try {
      check(written);
      return { update: written };
    } catch (error) {
      const candidate = new SharedDocument(journal.document.snapshot());
      try {
        const { settled, update } = readWithEdit(candidate, written);
        if (!settled) throw error;
        check(update);
        this.logSettled(fileId, settled, "write");
        return { update, marks: settled.update };
      } finally {
        candidate.destroy();
      }
    }
  }
  /** Reports a move of the sync to `protocolTrace`. */
  private traced(action: DeviceProtocolAction, fileId?: string, operationId?: string): void {
    this.protocolTrace?.({ action, ...(fileId ? { fileId } : {}), ...(operationId ? { operationId } : {}), at: Date.now() });
  }
  /**
   * Records that the material's content changed now (`onContentChange`): this device's edit (`edit`), one the server
   * sent while the material was open (`push`), or the server's own (none).
   */
  private contentChanged(fileId: string, action?: "edit" | "push", operationId?: string): void {
    const at = Date.now();
    if (action) this.protocolTrace?.({ action, fileId, ...(operationId ? { operationId } : {}), at });
    const actorId = this.registry.files[fileId]?.actorId;
    if (actorId) this.onContentChange(fileId, actorId, at);
  }
  /** Reports the title the journal has now, if it is not the one from before this device's edit. */
  private async titleChanged(fileId: string, from: string, exact: boolean): Promise<void> {
    const to = this.require(fileId).journal.document.title();
    if (to === from) return;
    // The edit itself is saved, whatever becomes of the report.
    await this.onTitleChange(fileId, { from, to, exact }).catch(error => console.error("[collaboration] title not reported", error));
  }
  async title(fileId: string): Promise<{ title: string; name: string }> {
    const title = (await this.session(fileId)).journal.document.title();
    return { title, name: normalizeDocumentTitleText(title, { preserveSpaces: true }) ?? resolveDocumentTitle(this.project(fileId)!) };
  }
  /**
   * Writes `to` over the title `from`, as an edit of this device that open editors take like a peer's. False, and
   * nothing written, when the title is another by now. `check` throws when it is not to be written any more.
   */
  async retitle(fileId: string, from: string, to: string, check: () => void): Promise<boolean> {
    const session = await this.session(fileId);
    await session.tail;
    check();
    if (session.journal.document.title() !== from) return false;
    if (to === from) return true;
    if (session.outdated) throw new Error("READ_ONLY");
    const writer = new SharedDocument(session.journal.document.snapshot());
    let update: Uint8Array;
    try {
      const before = writer.project();
      const vector = writer.vector();
      writer.change(before, { ...before, metadata: { ...(before.metadata as ObjectValue), title: to } });
      update = writer.difference(vector);
    } finally {
      writer.destroy();
    }
    await this.update(fileId, toBase64(update), randomUUID(), "manual", session.journal.binding.epoch, undefined, undefined, false);
    return true;
  }
  /**
   * Keeps a window's repair of entities lost with their container (`CollaborationBridge.repair`,
   * MISS.md R34) until the edits before it are taken. One the session cannot send is dropped.
   */
  repair(fileId: string, encoded: string, operationId: string, epoch: number, journal?: string): Promise<void> {
    const session = this.sessions.get(fileId);
    if (
      !session || session.followed || epoch !== session.journal.binding.epoch ||
      (journal !== undefined && journal !== path.basename(session.journal.directory)) ||
      session.role === "viewer" || session.stopped || session.failed
    )
      return Promise.resolve();
    session.repair = { update: encoded, operationId };
    void this.backgroundFlush(fileId);
    return Promise.resolve();
  }
  private async backgroundFlush(fileId: string): Promise<void> {
    const session = this.sessions.get(fileId);
    if (!session || Date.now() < (session.retryAt ?? 0)) return;
    await this.flush(fileId, true).catch(() => {});
  }
  /**
   * `manual`: the user asked to sync (the retry button). Edits refused for images that could not be
   * repaired are sent again only then, or once they change (#251).
   */
  async flush(fileId: string, online = false, manual = false): Promise<void> {
    const session = await this.session(fileId);
    if (session.failed) throw new Error("LOCAL_SAVE_FAILED");
    if (!online) {
      await session.tail;
      await session.journal.flush();
      return;
    }
    if (session.stopped) throw new Error("DOCUMENT_UNAVAILABLE");
    if (session.outdated) throw new Error("EPOCH_CHANGED");
    if (session.syncing && !manual) return session.syncing;
    if (manual) {
      await session.syncing?.catch(() => {});
      if (session.syncing) return session.syncing;
      session.recovery = undefined;
      session.unresolvedAssets = undefined;
      session.retryRefused = Boolean(session.refusal);
    }
    session.syncing = this.synchronize(fileId)
      .then(() => { session.retryFailures = 0; session.retryAt = 0; })
      .catch((error) => {
        // A refusal is logged once; the edits are not resent while they wait for the user.
        if (!(error instanceof HeldRefusal) && !(error instanceof Error && error.message === ASSET_RECOVERY_REQUIRED))
          this.logSaveFailure("shared-document-sync-failed", fileId, error, error instanceof CollaborationHttpError && isAssetRefusal(error)
            ? { missingAssets: error.details.missingAssetIds?.length ?? null, invalidReferences: error.details.invalidAssetReferences?.length ?? null, recovery: session.recovery?.images.length ?? 0 }
            : {});
        session.retryFailures = (session.retryFailures ?? 0) + 1;
        session.retryAt = Date.now() + retryDelay(session.retryFailures, error);
        const refusedInk = session.role === "viewer" && session.refusal?.code === "READ_ONLY" && session.ink?.pending().length;
        const status = syncFailureStatus(error);
        if (status === "epoch-error") this.leaveEpoch(fileId, session);
        else this.status(fileId, refusedInk ? "sync-rejected" : session.recovery && isAssetRefusal(error) ? "needs-recovery" : status);
        throw error;
      })
      .finally(() => {
        session.syncing = undefined;
      });
    return session.syncing;
  }
  private async synchronize(fileId: string): Promise<void> {
    const session = this.require(fileId);
    const entry = this.registry.files[fileId];
    if (!this.auth?.user() || this.auth.user()!.id !== entry.actorId)
      throw new Error("AUTH_REQUIRED");
    const prefix = `/documents/${entry.sharedDocumentId}`;
    session.refusedSettled = 0;
    // Edits waiting for the user's repair keep saying so while remote changes are pulled (#251). After 4409, input stays stopped.
    if ((session.status !== "saved" || session.journal.pendingCount()) && !session.recovery && !session.refusal && session.status !== "epoch-error")
      this.status(fileId, "syncing");
    await session.tail;
    await this.uploadCachedAssets(fileId);
    if (!entry.initialized) {
      const initialFile = path.join(
        session.journal.directory,
        "initial-state.txt",
      );
      let state: string;
      try {
        state = await fs.readFile(initialFile, "utf8");
      } catch (error) {
        if (
          !(
            error &&
            typeof error === "object" &&
            "code" in error &&
            error.code === "ENOENT"
          )
        )
          throw error;
        state = toBase64(session.journal.document.snapshot());
        await durableWrite(initialFile, state);
      }
      const target = session.startingNotebook;
      if (target) await this.checkNotebookStart(target);
      await this.initializeRemote(fileId, prefix, initialFile, state);
      if (target) await this.finishNotebookStart(fileId, prefix, target);
      await this.changeEntry(fileId, entry, { initialized: true });
    }
    if (session.viewing && !entry.staged) await this.connect(fileId);
    const result = await this.ownRequest<{ update: string; role: MemberRole }>(
      fileId,
      `${prefix}/sync`,
      {
        protocol: 1,
        epoch: session.journal.binding.epoch,
        vector: toBase64(session.journal.document.vector()),
      },
    );
    validateSync(result, session.journal.binding.epoch);
    session.role = result.role;
    if (this.registry.files[fileId]?.role !== result.role) await this.changeEntry(fileId, entry, { role: result.role });
    await this.receive(fileId, result.update, {
      operationId: randomUUID(),
      actorId: "remote",
      kind: "manual",
    });
    // The server's edits are all here now. When they were made is not said: the catalog's time stands for them.
    this.traced("sync", fileId);
    // A viewer sends nothing: a repair kept from before is dropped like one the server refuses.
    if (session.role === "viewer") session.repair = undefined;
    if (session.role === "viewer" && session.journal.outbox().length && !isSharedNotebook(session.journal.document))
      throw new Error("READ_ONLY");
    // A shared 2.1 material: the ink's accepted state is read now, and its unsent writes go with the body edits.
    if (isSharedNotebook(session.journal.document)) {
      if (session.ink) await session.ink.refresh();
      else await this.openInk(fileId, session);
      await this.cacheInk(session);
      if (session.startingNotebook) {
        session.startingNotebook = undefined;
        await fs.rm(path.join(session.journal.directory, "starting-notebook.json"), { force: true });
      }
      // What fails here is tried again at the next exchange. It must not keep the user's edits from being sent.
      if (session.role !== "viewer")
        await session.ink!.settlePages().catch((error) => this.logSaveFailure("shared-document-sync-failed", fileId, error, { step: "ink-pages" }));
      this.emitInk(fileId);
    }
    if (session.role === "viewer" && session.ink) {
      const pending = session.ink.list()[0];
      if (pending) {
        const error = new CollaborationHttpError("READ_ONLY", 403, 0, { action: "ink", operationId: pending.request.operationId });
        if (session.refusal?.operationId !== pending.request.operationId || session.refusal.code !== "READ_ONLY" || session.refusal.status !== error.status) {
          await this.holdRefusal(fileId, error, [error], false);
        }
        throw error;
      }
      if (session.journal.pendingCount()) throw new Error("READ_ONLY");
    }
    await this.sendOutbox(fileId, prefix);
    // A repair goes only after every edit before it: it may build on them. Edits taken meanwhile go first.
    while (session.repair) {
      if (session.journal.outbox().length) await this.sendOutbox(fileId, prefix);
      else await this.sendRepair(fileId, prefix);
    }
    await this.loadAssets(fileId, true);
    session.lastSynchronizedAt = Date.now();
    this.status(
      fileId,
      session.journal.outbox().length ? "local-saved" : "saved",
    );
  }
  /** Sends the unsent edits in order, in batches. One the server refuses beside another writer's goes with what the two need together. */
  private async sendBatches(fileId: string, prefix: string): Promise<void> {
    const session = this.require(fileId);
    // An edit sent so leaves at most one behind it, for what its marks wrote over; more than that has no end.
    let settled = 2 * session.journal.pendingCount();
    for (;;) {
      // Ink and body edits go in the order they were made: the ink waits for the body edits before it, and the
      // body edits after the first unsent ink write wait for it (`InkSession.bodyLimit`).
      if (session.ink) await this.sendInk(fileId);
      const sendable = this.sendableBody(session);
      if (!sendable.length) {
        if (session.journal.pendingCount() && !session.stagingInk) throw new Error("INK_PENDING");
        break;
      }
      let size = 0;
      const pending = sendable
        .slice(0, 32)
        .filter((item) => {
          size += item.update.length + 256;
          return size < MAX_UPDATE_BYTES * 1.4;
        });
      if (!pending.length) throw new Error("PAYLOAD_LIMIT");
      // Freeze the batch before the upload: edits can arrive while /sync or a
      // previous batch is in flight, after the initial cache scan has finished.
      if ((session.pendingAssetRevision ?? 0) !== (session.uploadedAssetRevision ?? 0))
        await this.uploadCachedAssets(fileId);
      let result: { acks: { operationId: string; seq: number }[] };
      try {
        result = await this.ownRequest(fileId, `${prefix}/updates`, {
          protocol: 1,
          epoch: session.journal.binding.epoch,
          operations: pending.map((item) => ({
            ...item.identity,
            update: item.update,
          })),
        });
      } catch (error) {
        const refused = isMergeRefusal(error) && pending.find((item) => item.identity.operationId === error.details.operationId);
        if (!refused || settled-- === 0) throw error;
        await this.sendSettled(fileId, prefix, error, refused.identity, fromBase64(refused.update), [refused.identity.operationId]);
        continue;
      }
      validateAcknowledgements(result, pending.map(item => item.identity.operationId));
      for (let index = 0; index < pending.length; index++) {
        const ack = result.acks[index];
        await session.journal.acknowledge(ack.operationId);
        if (session.ink) {
          session.ink.applyBody(fromBase64(pending[index].update, MAX_DOCUMENT_BYTES));
          await session.ink.bodyAccepted(ack.operationId);
        }
        this.traced("ack", fileId, ack.operationId);
      }
    }
  }
  private async checkNotebookStart(document: SigmaDocument) {
    if (!isSigmaDocVersion(document.version)) throw new Error("NEWER_FORMAT_NOT_SHAREABLE");
    const version = requiredSigmaDocVersion(document);
    if (version === "2.0" || notebookSharingEnabled(await this.request("/contract"), version)) return;
    throw new Error("NEWER_FORMAT_NOT_SHAREABLE");
  }
  private async initialValue(directory: string, document: SigmaDocument): Promise<ObjectValue> {
    const value = shareableValue(document);
    if (document.version === "2.0") return value;
    const target = parseSigmaDocument(value);
    await fs.mkdir(directory, { recursive: true });
    await durableWrite(path.join(directory, "starting-notebook.json"), JSON.stringify(target));
    return shareableValue(initialNotebookBody(target));
  }
  private async readStartingNotebook(journal: SharedDocumentJournal) {
    if (!isSharedNotebook(journal.document)) return;
    const value = await fs.readFile(path.join(journal.directory, "starting-notebook.json"), "utf8");
    const target = parseSigmaDocument(JSON.parse(value));
    if (target.docId !== journal.binding.docId) throw new Error("SESSION_IDENTITY_MISMATCH");
    return target;
  }
  /** On restart read the accepted set first, including any batch whose response was lost. */
  private async finishNotebookStart(fileId: string, prefix: string, target: SigmaDocument) {
    const { sharedDocumentId, epoch } = this.require(fileId).journal.binding;
    let accepted = await readLatestNotebook(sharedDocumentId, epoch, body => this.ownRequest<InkChunksPage>(fileId, `${prefix}/chunks`, body));
    try {
      for (;;) {
        const made = nextStartInkCommit(accepted, target);
        if (!made) break;
        try {
          const ack = await this.ownRequest<InkCommitAccepted>(fileId, `${prefix}/ink/commit`, made.request);
          accepted = acceptInkCommit(accepted, made, ack);
        } catch (error) {
          made.body.destroy();
          for (const unit of made.units.values()) unit.destroy();
          throw error;
        }
      }
    } finally {
      accepted.body.destroy();
      for (const unit of accepted.units.values()) unit.destroy();
    }
  }
  /**
   * Opens the ink of a shared 2.1 material: the accepted state read from the server (`POST chunks`) and the unsent
   * combined writes kept beside the journal (`ink/`).
   */
  private async openInk(fileId: string, session: Session, cached?: SharedNotebook): Promise<InkSession> {
    if (session.ink) return session.ink;
    const { sharedDocumentId, epoch } = session.journal.binding;
    const prefix = `/documents/${sharedDocumentId}`;
    const latest = () => readLatestNotebook(sharedDocumentId, epoch, (body) => this.ownRequest<InkChunksPage>(fileId, `${prefix}/chunks`, body));
    const ink = await InkSession.open(path.join(session.journal.directory, "ink"), cached ?? await latest(), {
      post: async (request) => {
        try {
          return { status: "ok", accepted: await this.ownRequest<InkCommitAccepted>(fileId, `${prefix}/ink/commit`, request) };
        } catch (error) {
          if (!isServerRejection(error)) throw error;
          return { status: "refused", error: error.message, ...(error.details.chunkIds ? { chunkIds: error.details.chunkIds } : {}) };
        }
      },
      latest,
      choice: inkChoiceOf,
      // An exchange that is under way then may have begun too early.
      wake: (after) => void setTimeout(() => void Promise.resolve(session.syncing).catch(() => {}).then(() => {
        if (!this.lifetime.signal.aborted) return this.backgroundFlush(fileId);
      }), after).unref(),
    });
    session.ink = ink;
    await this.finishInkPair(session);
    return ink;
  }
  private async finishInkPair(session: Session) {
    const file = path.join(session.journal.directory, "paired-ink.json");
    const raw = await fs.readFile(file, "utf8").catch(error => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    });
    if (!raw) return;
    const { operationId, intent, kind } = JSON.parse(raw) as { operationId: string; intent: InkIntent; kind: "manual" | "undo" | "redo" };
    const outbox = session.journal.outbox();
    const index = outbox.findIndex(item => item.identity.operationId === operationId);
    if (index >= 0 && !session.ink!.paired(operationId)) {
      await session.ink!.queue(intent, outbox[index - 1]?.identity.operationId ?? null, { pairedBody: operationId, kind });
    }
    await fs.rm(file, { force: true });
    session.stagingInk = undefined;
  }
  /** Sends the combined ink writes whose body edits before them are taken. A stopped one waits like a refused edit. */
  private async sendInk(fileId: string): Promise<void> {
    const session = this.require(fileId);
    const previous = session.ink!.accepted;
    const result = await session.ink!.flush(
      operationId => session.journal.outbox().some(item => item.identity.operationId === operationId),
      request => this.receive(fileId, request.body!, { operationId: request.operationId, actorId: "remote", kind: request.kind }),
    );
    if (session.ink!.accepted !== previous) await this.cacheInk(session);
    if (result.status === "lost") throw new Error("INK_COMMIT_LOST");
    if (result.status === "reload") throw new Error("EPOCH_CHANGED");
    if (result.status === "stopped") {
      const error = new CollaborationHttpError(result.error, 400, 0, { action: "ink", operationId: result.operationId });
      await this.holdRefusal(fileId, error, [error], false);
      throw error;
    }
    this.emitInk(fileId);
  }
  /** Keep a complete accepted base for offline reopen, separate from the unsent body in the journal. */
  private cacheInk(session: Session) {
    return this.serial(session, async () => {
      const { body, units, revisions, epoch } = session.ink!.accepted;
      const page: InkChunksPage = {
        epoch, body: toBase64(body.snapshot()),
        chunks: [...units].map(([id, unit]) => ({
          id, state: toBase64(unit.snapshot()), revision: revisions.get(id) ?? 0,
          strokes: (unit.project() as unknown as SharedInkChunk).strokes.length,
        })),
      };
      await durableWrite(path.join(session.journal.directory, "ink", "accepted.json"), JSON.stringify(page));
    });
  }
  /** The ink as it was last read. `whole`: only when it has every layer that the body places. A missing one is empty. */
  private async cachedInk(journal: SharedDocumentJournal, whole = true) {
    const { sharedDocumentId, epoch } = journal.binding;
    try {
      const page = JSON.parse(await fs.readFile(path.join(journal.directory, "ink", "accepted.json"), "utf8")) as InkChunksPage;
      if (page.next) return;
      const known = new Set(page.chunks.map(chunk => chunk.id));
      if (whole && placedChunkIds(journal.document.project() as unknown as SigmaDocument).some(id => !known.has(id))) return;
      const read = await readLatestNotebook(sharedDocumentId, epoch, async () => page);
      return { ...read, units: withMissingChunks({ body: journal.document, units: read.units }).units };
    } catch {
      // A missing or incomplete cache must be fetched again. The outbox remains intact.
      return;
    }
  }
  private emitInk(fileId: string): void {
    const ink = this.sessions.get(fileId)?.ink;
    if (ink) this.emit({ type: "ink", fileId, pending: ink.pending().length, stash: ink.stash().length });
  }
  /** The ink a window shows: accepted chunk states, unsent intents and kept strokes. Null for a material without it. */
  async inkState(fileId: string): Promise<SharedInkState | null> {
    const ink = this.require(fileId).ink;
    if (!ink) return null;
    return {
      chunks: [...ink.accepted.units].map(([id, unit]) => ({ id, state: toBase64(unit.snapshot()), revision: ink.accepted.revisions.get(id) ?? 0 })),
      pending: ink.pending(),
      stash: ink.stash(),
    };
  }
  async takeInkStash(fileId: string): Promise<InkStroke[]> {
    const ink = this.require(fileId).ink;
    if (!ink) return [];
    const strokes = await ink.takeStash();
    this.emitInk(fileId);
    return strokes;
  }
  /**
   * Takes an ink edit of a shared 2.1 material from a window: the intent goes after the body edits made before it.
   * `pairedBody`: the body edit that goes with it (a page removal), which waits for it and takes it back if refused.
   */
  async queueInk(fileId: string, intent: InkIntent, options: { kind?: "manual" | "undo" | "redo"; pairedBody?: string } = {}): Promise<void> {
    const session = this.require(fileId);
    if (!session.ink) throw new Error("INK_UNAVAILABLE");
    if (session.role === "viewer" || session.stopped || session.failed) throw new Error("READ_ONLY");
    const outbox = session.journal.outbox();
    if (options.pairedBody && (session.ink.paired(options.pairedBody) || !outbox.some(item => item.identity.operationId === options.pairedBody))) return;
    const after = outbox.filter((item) => item.identity.operationId !== options.pairedBody).at(-1)?.identity.operationId ?? null;
    await session.ink.queue(intent, after, options);
    this.status(fileId, session.refusal ? "sync-rejected" : "local-saved");
    this.emitInk(fileId);
    void this.backgroundFlush(fileId);
  }
  /**
   * Sends `update`, which the server refused with `refusal` for what it makes together with another writer's edit, as one
   * update with what the two need (`settleMerge`): marks that tell a repeated reference apart, or the first page. What `receive`
   * wrote for this waits after every other unsent edit, so a server that checks edit by edit meets the refused one first, and
   * all of them may be too large for one update. `covers`: the unsent edits `update` holds. Throws the refusal when `update`
   * cannot be sent so.
   *
   * It is made on the server's document with `update` alone, so it needs no later edit. Another writer can change the
   * same place again before it arrives: it is then made anew, each time on a document that has moved on, until the sync has
   * had `SETTLE_ATTEMPTS` of them refused.
   * Both go under an id of their own: `identity` keeps naming `update` alone. If the answer is lost, the edits are
   * sent again under their own ids, which the server, having them, accepts as nothing.
   */
  private async sendSettled(fileId: string, prefix: string, refusal: CollaborationHttpError, identity: OperationIdentity, update: Uint8Array, covers: string[]): Promise<void> {
    const session = this.require(fileId);
    let cause = refusal;
    let refusedOn: string | undefined;
    for (let attempt = 1; ; attempt++) {
      // Read before the server's document, which then has all of it: whatever arrives later calls for another try.
      const document = documentVersion(session.journal.document);
      const made = await this.settleOnServer(fileId, update);
      // Refused on this very document, or still not to be read: the server means something else.
      if (!made || made.version === refusedOn) throw cause;
      refusedOn = made.version;
      if (made.update.byteLength > MAX_UPDATE_BYTES) throw new MergeRefusal(cause, document);
      const sent: OperationIdentity = { ...identity, operationId: randomUUID() };
      let result: { acks: { operationId: string; seq: number }[] };
      try {
        result = await this.ownRequest(fileId, `${prefix}/updates`, {
          protocol: 1,
          epoch: session.journal.binding.epoch,
          operations: [{ ...sent, update: toBase64(made.update) }],
        });
      } catch (error) {
        if (!(error instanceof CollaborationHttpError) || error.details.operationId !== sent.operationId) throw error;
        // The user is told which of the unsent edits it is.
        cause = new CollaborationHttpError(error.message, error.status, error.retryAfterMs, { ...error.details, operationId: identity.operationId });
        if (!isMergeRefusal(cause)) throw cause;
        session.refusedSettled = (session.refusedSettled ?? 0) + 1;
        if (session.refusedSettled >= SETTLE_ATTEMPTS) throw new MergeRefusal(cause, document);
        continue;
      }
      validateAcknowledgements(result, [sent.operationId]);
      this.logRefusal("shared-document-edit-separated", fileId, refusalCause(refusal), { pending: session.journal.pendingCount(), attempt });
      // Kept before the edits are taken as sent: what the marks wrote over is put back by an edit of its own.
      if (made.marks) await this.receive(fileId, toBase64(made.theirs), sent, made.marks);
      session.ink?.applyBody(made.update);
      for (const operationId of covers) {
        await session.ink?.bodyAccepted(operationId);
        await session.journal.acknowledge(operationId);
        this.traced("ack", fileId, operationId);
      }
      return;
    }
  }
  /**
   * `update` on the document the server has now: that document's version, the marks it needs there, if any, and both
   * as one update. `theirs`: what this device lacks of that document; the marks build on it. Undefined when the two
   * cannot be read together with marks either.
   */
  private async settleOnServer(fileId: string, update: Uint8Array): Promise<{ version: string; theirs: Uint8Array; marks?: Uint8Array; update: Uint8Array } | undefined> {
    const snapshot = await this.action<{ state: string; role: MemberRole; epoch: number }>(fileId, "snapshot");
    const { journal } = this.require(fileId);
    validateSnapshot(snapshot, journal.binding.sharedDocumentId);
    const document = new SharedDocument(fromBase64(snapshot.state, MAX_DOCUMENT_BYTES));
    try {
      const version = documentVersion(document);
      const theirs = document.difference(journal.document.vector());
      const { settled, update: together } = readWithEdit(document, update);
      return { version, theirs, marks: settled?.update, update: together };
    } catch {
      return undefined;
    } finally {
      document.destroy();
    }
  }
  /**
   * Sends the window's repair (`Session.repair`) alone. Once the server takes it, it is kept and given
   * to the windows like the server's update (`receive`). Refused, it is dropped: the edits never built
   * on it, and the entities stay lost until a window tries again. Put off the same way when the material
   * would keep less than `REPAIR_RESERVE_BYTES` of room after it. Unsent for any other reason, it is
   * kept for the next sync, unless a newer one came meanwhile.
   */
  private async sendRepair(fileId: string, prefix: string): Promise<void> {
    const session = this.require(fileId);
    const repair = session.repair;
    if (!repair) return;
    session.repair = undefined;
    // Sent only while the material keeps room to spare after it, as the server measures it: the edits typed
    // while it is on its way reach the server after it, and must not be refused for the room it took. This
    // copy has the server's latest update (`synchronize` read it) and every edit of this device.
    try {
      session.journal.document.prepareUpdate(fromBase64(repair.update, MAX_UPDATE_BYTES), (document) => { parseSigmaDocument(document); }, REPAIR_RESERVE_BYTES).destroy();
    } catch (error) {
      logLedgerEvent(path.join(path.dirname(this.directory), "data"), "shared-document-repair-deferred", { fileId, cause: error instanceof Error ? error.message : "UNKNOWN" });
      return;
    }
    const identity: OperationIdentity = { operationId: repair.operationId, actorId: this.registry.files[fileId].actorId, kind: "manual" };
    try {
      const result = await this.ownRequest<{ acks: { operationId: string; seq: number }[] }>(fileId, `${prefix}/updates`, {
        protocol: 1,
        epoch: session.journal.binding.epoch,
        operations: [{ ...identity, update: repair.update }],
      });
      validateAcknowledgements(result, [repair.operationId]);
    } catch (error) {
      if (isEditRefusal(error) || isAssetRefusal(error)) {
        logLedgerEvent(path.join(path.dirname(this.directory), "data"), "shared-document-repair-dropped", { fileId, ...refusalCause(error) });
        return;
      }
      session.repair ??= repair;
      throw error;
    }
    await this.receive(fileId, repair.update, identity);
  }
  /** `marks`: what `settleOnServer` made on the state `encoded` brings, for an edit that others here may follow. */
  private async receive(
    fileId: string,
    encoded: string,
    identity: OperationIdentity,
    marks?: Uint8Array,
  ): Promise<void> {
    const session = this.require(fileId);
    await this.serial(session, async () => {
      const received = fromBase64(encoded, MAX_DOCUMENT_BYTES);
      const update = marks ? mergeOperationUpdates([received, marks]) : received;
      // Snapshots/differences may be larger than a single outbound edit.
      const candidate = new SharedDocument(session.journal.document.snapshot());
      let own: Uint8Array | undefined;
      try {
        candidate.applyUpdate(received);
        if (marks) own = applyMarks(candidate, marks);
        // The server's own document can always be read: what cannot is an edit waiting on this device beside it.
        const { settled } = readMerged(candidate, isWrittenAfter(session.journal.document.vector()));
        if (settled) {
          this.logSettled(fileId, settled, "receive");
          own = own ? mergeOperationUpdates([own, settled.update]) : settled.update;
        }
      } finally {
        candidate.destroy();
      }
      if (update.length <= 2) return;
      // This device's own edit, sent after the ones it follows from. Kept first: without `update` the material can
      // still be read, while `update` without it could not be read back after a stop between the two.
      if (own) {
        const operationId = randomUUID();
        await session.journal.append(own, { operationId, actorId: this.registry.files[fileId].actorId, kind: "manual" }, true);
        this.contentChanged(fileId, "edit", operationId);
      }
      await session.journal.append(update, identity, false);
      // The server's edit is accepted state: the ink's copy takes it too (never this device's unsent edits).
      session.ink?.applyBody(received);
      let approvalIds: string[] | undefined;
      if (identity.kind === "ai" && identity.actorId === this.registry.files[fileId].actorId && /^[0-9a-f-]{36}$/i.test(identity.operationId)) {
        try { approvalIds = JSON.parse(await fs.readFile(path.join(session.journal.directory, `approval-${identity.operationId}.json`), "utf8")) as string[]; } catch { /* A different local window may not own this private proposal. */ }
      }
      const written = [marks, own].filter((part) => part !== undefined);
      this.emit({ type: "update", fileId, epoch: session.journal.binding.epoch, update: encoded, ...(written.length ? { marks: toBase64(mergeOperationUpdates(written)) } : {}), identity, approvalIds }, this.approvalWindows.get(identity.operationId));
      if (own) void this.backgroundFlush(fileId);
    });
  }
  private async connect(fileId: string): Promise<void> {
    const session = this.require(fileId);
    if (
      session.socket?.readyState === WebSocket.OPEN ||
      session.socket?.readyState === WebSocket.CONNECTING
    )
      return;
    if (!session.viewing || session.outdated) return;
    const generation = (session.connectionGeneration ?? 0) + 1;
    session.connectionGeneration = generation;
    const url = new URL(
      `/documents/${session.journal.binding.sharedDocumentId}/socket`,
      this.auth!.config.apiUrl,
    );
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const authorization = await this.auth!.authorization();
    if (
      this.sessions.get(fileId) !== session ||
      !session.viewing ||
      session.connectionGeneration !== generation
    ) return;
    const socket = new WebSocket(url, {
      headers: { Authorization: authorization },
      maxPayload: MAX_DOCUMENT_BYTES * 1.4,
      handshakeTimeout: 10_000,
    });
    session.socket = socket;
    /** The server's first word on a connection (`ready`) says which epoch the connection is of. */
    let greeted = false;
    socket.on("message", (data) => {
      if (this.sessions.get(fileId) !== session || session.stopped || session.socket !== socket) return;
      try {
        const event = JSON.parse(data.toString()) as {
          type: string;
          update?: string;
          identity?: OperationIdentity;
          role?: MemberRole;
          epoch?: number;
          clientId?: string;
          ownClientId?: string;
          participants?: PresenceParticipant[];
          state?: unknown;
        };
        if (event.type === "ready" && Number.isInteger(event.epoch)) {
          if (event.epoch !== session.journal.binding.epoch) return this.leaveEpoch(fileId, session);
          greeted = true;
        }
        if (event.type === "update" && event.update && event.identity) {
          // The server took this edit just now: the material changed now, whether or not it can be read here.
          this.contentChanged(fileId, "push", event.identity.operationId);
          if (greeted) {
            void this.receive(fileId, event.update, event.identity).catch(() => {
              // Taken at the next retry (`needsRetry`) with the rest of the server's edits, not a minute later.
              session.lastSynchronizedAt = 0;
              this.status(fileId, "save-error");
            });
          } else {
            // So is what comes before `ready`. It can be of the next epoch, and fits this one too: where it removes text, what was
            // written there and not sent yet would go from the record, and so from the copy.
            session.lastSynchronizedAt = 0;
          }
        }
        if (event.type === "inkUpdate" && session.ink) {
          const message = event as unknown as { chunkId?: unknown; update?: unknown; seq?: unknown };
          if (typeof message.chunkId === "string" && typeof message.update === "string" && Number.isInteger(message.seq)) {
            // A chunk this device has not read yet is read with the rest at the next sync. So is what comes before `ready`: a
            // stroke of the next epoch takes the mark of this one away from its chunk, which then could not be read any more.
            const applied = greeted && session.ink.applyChunk({ chunkId: message.chunkId, update: message.update, seq: message.seq as number });
            void (applied ? Promise.resolve() : session.ink.refresh()).then(() => this.cacheInk(session))
              .then(() => this.emitInk(fileId), () => { session.lastSynchronizedAt = 0; });
          }
        }
        if (event.type === "inkSet") this.emitInk(fileId);
        if (event.type === "role" && event.role) {
          session.role = event.role;
          if (this.registry.files[fileId].role !== event.role) {
            void this.changeEntry(fileId, this.registry.files[fileId], { role: event.role }).catch(() =>
              this.status(fileId, "save-error"),
            );
          }
          this.status(fileId, session.status);
        }
        if (
          event.type === "roster" &&
          session.viewing &&
          typeof event.ownClientId === "string" && /^[0-9a-f-]{36}$/i.test(event.ownClientId) &&
          Array.isArray(event.participants)
        ) {
          session.clientId = event.ownClientId;
          this.emit({
            type: "roster",
            fileId,
            ownClientId: event.ownClientId,
            participants: event.participants.filter(isPresenceParticipant),
          });
        }
      } catch {
        socket.close(1002);
      }
    });
    socket.on("error", () => {
      if (this.sessions.get(fileId) === session && !session.stopped && session.socket === socket) this.status(fileId, "offline");
    });
    // The material's connection, for the protocol model: a record replaced by another (`reload`) has its own.
    const current = () => this.sessions.get(fileId) === session && session.socket === socket;
    socket.on("open", () => {
      if (current()) this.traced("connect", fileId);
    });
    socket.on("close", (code) => {
      if (current()) this.traced("disconnect", fileId);
      if (this.sessions.get(fileId) === session && !session.stopped && session.socket === socket) {
        session.socket = undefined;
        if (session.clientId) this.emit({ type: "roster", fileId, ownClientId: session.clientId, participants: [] });
        // 4409 only stops the input, and the next request tells whether the epoch is over (`leaveEpoch`). The server can close
        // a connection of the present epoch like this, for a request that it let in before the switch and comes to after it.
        this.status(
          fileId,
          code === 4409
            ? "epoch-error"
            : code === 4403
              ? "permission-error"
              : "offline",
        );
        if (code === 4409) void this.askEpoch(fileId, session);
      }
    });
    await new Promise<void>((resolve, reject) => {
      socket.once("open", resolve);
      socket.once("error", reject);
    });
  }
  /** Asks at once whether the epoch is over (4409), also while a failed request waits for its next try: input is stopped until the answer. */
  private async askEpoch(fileId: string, session: Session): Promise<void> {
    // A server that closes every connection like this is asked at the usual pace. Whoever has stopped input opens the server's version next.
    if (session.inputPause || Date.now() - (session.askedAt ?? 0) < 5000) return;
    session.askedAt = Date.now();
    await session.syncing?.catch(() => {});
    if (this.sessions.get(fileId) === session) await this.flush(fileId, true).catch(() => {});
  }
  /**
   * The server has said that it is in another epoch than this record (`EPOCH_CHANGED` to a request, or `ready` on a new
   * connection): the material was restored to an earlier version, or moved to a later format. The server takes nothing of the
   * record any more, and what it sends is not for it. So nothing more is asked of it, and it takes no input. A window can still
   * write for the moment until it hears of this: that is kept with the unsent edits. The material as it is now takes its place
   * at once when nothing is unsent (`followEpoch`), and otherwise when the person wants it (`reload`, `keepCopyAndFollowServer`).
   */
  private leaveEpoch(fileId: string, session: Session): void {
    if (this.sessions.get(fileId) !== session) return;
    // The server hears nothing more of this record. Since when it waits, and with what, is known here only.
    if (!session.outdated) {
      this.logEpoch("shared-document-epoch-ended", fileId, session);
      // What was refused is the record, not the way on from it.
      session.retryFailures = 0;
      session.retryAt = 0;
    }
    session.outdated = true;
    session.connectionGeneration = (session.connectionGeneration ?? 0) + 1;
    const { socket } = session;
    if (socket) {
      this.traced("disconnect", fileId);
      session.socket = undefined;
      socket.close(1000, "EPOCH_CHANGED");
      if (session.clientId) this.emit({ type: "roster", fileId, ownClientId: session.clientId, participants: [] });
    }
    this.status(fileId, "epoch-error");
    this.followEpoch(fileId, session);
  }
  /**
   * Opens the material as it is now in place of a record whose epoch is over, without asking the person: only when it is
   * certain that this device has nothing which the material lacks (`openEpoch`). Tried again later when the server cannot be reached.
   */
  private followEpoch(fileId: string, session: Session): void {
    if (
      this.sessions.get(fileId) !== session || !session.outdated || session.held || session.opening || session.inputPause ||
      session.stopped || session.failed || Date.now() < (session.retryAt ?? 0) || this.registry.files[fileId]?.actorId !== this.actorId()
    )
      return;
    void this.openEpoch(fileId, session, true).catch((error: unknown) => {
      // Once the material is open, only its first exchange has failed: that is tried again as always.
      if (this.sessions.get(fileId) !== session || this.lifetime.signal.aborted) return;
      this.logSaveFailure("shared-document-sync-failed", fileId, error, { step: "next-epoch" });
      session.retryFailures = (session.retryFailures ?? 0) + 1;
      // A newer app reads it. Until then the person can still ask, and is told so.
      session.retryAt = String(error).includes(NEWER_FORMAT) ? Infinity : Date.now() + retryDelay(session.retryFailures, error);
      if (syncFailureStatus(error) === "permission-error") this.status(fileId, "permission-error");
    });
  }
  /** The record stays until the person has chosen: `unsent`, this device has what the material lacks; `unsure`, that could not be found out. */
  private holdEpoch(fileId: string, session: Session, cause: "unsent" | "unsure"): void {
    session.held = true;
    this.logEpoch("shared-document-epoch-held", fileId, session, { cause });
    this.status(fileId, "epoch-error");
    this.emitInk(fileId);
  }
  /** Whether a record whose epoch is over has edits, strokes or images that the server does not. */
  private async hasUnsent(fileId: string, session: Session): Promise<boolean> {
    const entry = this.registry.files[fileId];
    if (!entry.initialized || entry.staged) return true;
    // The app was closed before all strokes of others had come. The server does not give them for this epoch any more, so the
    // record is shown, and copied, with the ones that are here.
    if (!session.ink && isSharedNotebook(session.journal.document)) {
      const cached = await this.cachedInk(session.journal, false);
      if (cached) await this.openInk(fileId, session, cached);
    }
    const { pendingOperations, pendingAssets } = this.syncDetail(session);
    return pendingOperations + pendingAssets > 0 || (!session.ink && await hasUnsentInk(path.join(session.journal.directory, "ink")));
  }
  private logEpoch(event: "shared-document-epoch-ended" | "shared-document-epoch-held" | "shared-document-epoch-followed", fileId: string, session: Session, fields: Record<string, unknown> = {}): void {
    logLedgerEvent(path.join(path.dirname(this.directory), "data"), event, {
      fileId, epoch: session.journal.binding.epoch, pending: this.syncDetail(session).pendingOperations, ...fields,
    });
  }
  async approve(fileId: string, approval: SharedApproval, approvalIds?: string[]): Promise<{ seq: number }> {
    const session = await this.session(fileId);
    await this.flush(fileId, true);
    if (approvalIds) {
      const windowId = this.approverWindow.getStore();
      if (windowId !== undefined) this.approvalWindows.set(approval.operationId, windowId);
      await durableWrite(path.join(session.journal.directory, `approval-${approval.operationId}.json`), JSON.stringify(approvalIds));
    }
    // AI images follow the same immutable asset path. Stable hashes make retries identical.
    const prepared = await this.prepareInitialAssets(
      session.journal.binding.sharedDocumentId,
      approval,
    );
    const result = await this.request<{ update: string; operationId: string; seq: number }>(
      `/documents/${session.journal.binding.sharedDocumentId}/approve`,
      { ...prepared, protocol: 1, epoch: session.journal.binding.epoch },
    );
    validateApproval(result, approval.operationId);
    await this.receive(fileId, result.update, {
      operationId: result.operationId,
      actorId: this.registry.files[fileId].actorId,
      kind: "ai",
    });
    // The server made this edit itself: it never waits to be sent, so it is no move of the protocol model.
    this.contentChanged(fileId);
    return { seq: result.seq };
  }
  async action<T>(fileId: string, action: string, body?: unknown): Promise<T> {
    if (this.registry.files[fileId]?.actorId !== this.actorId()) throw new Error("ACCOUNT_CHANGED");
    return this.request<T>(
      `/documents/${(await this.session(fileId)).journal.binding.sharedDocumentId}/${action}`,
      body,
    );
  }
  private versionCacheFor(fileId: string): SharedVersionCache {
    const entry = this.registry.files[fileId];
    const key = JSON.stringify([this.auth?.config?.apiUrl, entry.actorId, entry.sharedDocumentId]);
    let cache = this.versionCaches.get(key);
    if (!cache) { cache = new SharedVersionCache(this.directory, key); this.versionCaches.set(key, cache); }
    return cache;
  }
  /** Every known denial invalidates disk copies, including unopened/dormant documents. */
  private invalidateCachedVersions(fileId: string): void {
    if (!this.registry.files[fileId]) return;
    this.deniedVersionHistory.add(fileId);
    const cache = this.versionCacheFor(fileId);
    this.versionCacheInvalidations = this.versionCacheInvalidations.then(() => cache.clear()).catch(error => {
      console.error("[collaboration] unable to invalidate version cache", error);
    });
  }
  private async versionCache(fileId: string): Promise<SharedVersionCache> {
    const actor = this.actorId();
    const entry = this.registry.files[fileId];
    if (!actor || entry?.actorId !== actor) throw new Error("ACCOUNT_CHANGED");
    const session = await this.session(fileId);
    if (session.status === "permission-error" || this.deniedVersionHistory.has(fileId)) {
      this.invalidateCachedVersions(fileId);
      await this.versionCacheInvalidations;
      throw new Error("FORBIDDEN");
    }
    return this.versionCacheFor(fileId);
  }
  async cachedBackups(fileId: string): Promise<SharedBackup[]> {
    const actor = this.actorId();
    const result = await (await this.versionCache(fileId)).list();
    await this.versionCache(fileId);
    if (actor !== this.actorId()) throw new Error("ACCOUNT_CHANGED");
    return result ?? [];
  }
  async backups(fileId: string): Promise<SharedBackup[]> {
    const actor = this.actorId();
    const cache = await this.versionCache(fileId);
    try {
      const versions = await this.action<SharedBackup[]>(fileId, "backups");
      if (!Array.isArray(versions) || !versions.every(validBackup)) throw new Error("INVALID_VERSION_LIST");
      if (actor !== this.actorId()) throw new Error("ACCOUNT_CHANGED");
      await this.versionCache(fileId);
      await cache.saveList(versions).catch(() => {});
      await this.versionCache(fileId);
      if (actor !== this.actorId()) throw new Error("ACCOUNT_CHANGED");
      return versions;
    } catch (error) {
      if (isNetworkUnavailable(error) || (error instanceof CollaborationHttpError && error.status >= 500)) {
        const cached = await cache.list();
        await this.versionCache(fileId);
        if (actor !== this.actorId()) throw new Error("ACCOUNT_CHANGED");
        if (cached) return cached;
      } else {
        await this.invalidateVersionCache(fileId, cache, error);
      }
      throw error;
    }
  }
  private async invalidateVersionCache(fileId: string, cache: SharedVersionCache, error: unknown): Promise<void> {
    if (error instanceof CollaborationHttpError && [401, 403].includes(error.status)) this.status(fileId, "permission-error");
    await cache.clear();
  }
  async signOut(): Promise<void> {
    await this.auth?.signOut();
    await Promise.all([...this.versionCaches.values()].map(cache => cache.clear()));
    this.versionCaches.clear();
    await fs.rm(path.join(this.directory, "version-cache"), { recursive: true, force: true });
    this.profiles.clear();
    this.catalogRoles = null;
    for (const [fileId, session] of this.sessions) {
      session.socket?.close();
      session.viewing = false;
      this.status(fileId, "permission-error");
    }
  }
  async backup(fileId: string): Promise<void> {
    await this.flush(fileId, true);
    await this.action(fileId, "backups", {});
  }
  /** One past version's content. The server returns it only to participants of the document. */
  async version(fileId: string, backupId: string): Promise<unknown> {
    const actor = this.actorId();
    const cache = await this.versionCache(fileId);
    let version = await cache.get(backupId);
    if (!version) {
      try {
        version = await this.action<SharedVersion>(fileId, `backups/${backupId}`);
        if (!validBackup(version) || version.id !== backupId) throw new Error("INVALID_VERSION_RESPONSE");
        version = { ...version, document: parseSigmaDocument(version.document) };
        if (actor !== this.actorId()) throw new Error("ACCOUNT_CHANGED");
        await this.versionCache(fileId);
        await cache.saveBody(version).catch(() => {});
      } catch (error) {
        if (!isNetworkUnavailable(error) && !(error instanceof CollaborationHttpError && error.status >= 500)) {
          await this.invalidateVersionCache(fileId, cache, error);
        }
        throw error;
      }
    }
    await this.versionCache(fileId);
    if (actor !== this.actorId()) throw new Error("ACCOUNT_CHANGED");
    const session = await this.session(fileId);
    const assets = session.versionAssets ?? new Set<string>();
    for (const assetId of storageAssetIds(version?.document)) {
      assets.delete(assetId);
      assets.add(assetId);
    }
    // Most recently viewed first to stay; a long browsing session must not grow this without bound.
    for (const assetId of assets) {
      if (assets.size <= MAX_VERSION_ASSETS) break;
      assets.delete(assetId);
    }
    session.versionAssets = assets;
    return version;
  }
  /** 移行だけを行う。用紙は移行後に新しい epoch で選び直す。 */
  async upgradePaper(fileId: string): Promise<void> {
    const session = await this.session(fileId);
    if (session.role === "viewer") throw new Error("READ_ONLY");
    if (session.ink?.stash().length) throw new Error("DOCUMENT_BUSY");
    const versions = serverVersions(await this.request("/contract"));
    if (!versions.includes("2.2")) throw new Error("NEWER_FORMAT_NOT_SHAREABLE");
    const resume = await this.pauseInput(fileId, session);
    try {
      const { journal } = session;
      const { epoch, sharedDocumentId } = journal.binding;
      const intent = path.join(journal.directory, "upgrade-2.2.json");
      // 応答が届かなかった要求は同じ ID と同じ状態で再送。受理済みなら再移行しない。
      let request: UpgradeRequest | undefined;
      try {
        request = JSON.parse(await fs.readFile(intent, "utf8")) as UpgradeRequest;
        if (request.epoch !== epoch + 1) throw new Error("EPOCH_CHANGED");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      if (request && (journal.pendingCount() || session.ink?.pending().length)) await this.flush(fileId, true);
      // Only a refused revision gets a fresh operation. A lost reply must replay the durable request.
      for (let attempt = 0; ; attempt++) {
        if (!request) {
          await this.flush(fileId, true);
          const snapshot = await this.action<{ state: string; revision: number; epoch: number; role: MemberRole }>(fileId, "snapshot");
          validateSnapshot(snapshot, sharedDocumentId);
          if (snapshot.epoch !== epoch) return await this.reload(fileId);
          if (snapshot.role === "viewer") throw new Error("READ_ONLY");
          if (!Number.isSafeInteger(snapshot.revision) || snapshot.revision < 0) throw new Error("INVALID_SNAPSHOT_RESPONSE");
          const body = new SharedDocument(fromBase64(snapshot.state, MAX_DOCUMENT_BYTES));
          try {
            const value = body.project();
            if (value.docId !== journal.binding.docId || value.version !== journal.document.project().version || !isSigmaDocVersion(value.version))
              throw new Error("DOCUMENT_IDENTITY_CHANGED");
            request = prepareUpgrade({
              document: value as unknown as SigmaDocument, sharedDocumentId, epoch, revision: snapshot.revision,
              targetVersion: "2.2", sigmaDocVersions: versions,
              pending: journal.pendingCount() + (session.ink?.pending().length ?? 0),
            });
          } finally { body.destroy(); }
          await durableWrite(intent, JSON.stringify(request));
        }
        if (this.require(fileId) !== session || session.stopped || session.failed || journal.pendingCount()
          || session.ink?.pending().length || session.ink?.stash().length) throw new Error("DOCUMENT_BUSY");
        try {
          const answer = await this.action<{ epoch: number; revision: number }>(fileId, "upgrade", request);
          if (answer.epoch !== request.epoch || answer.revision !== 0) throw new Error("INVALID_UPGRADE_RESPONSE");
        } catch (error) {
          if (!isServerRejection(error)) throw error;
          const next = afterUpgrade(request, { status: "refused", error: error.message });
          if (next !== "reload") {
            await fs.unlink(intent);
            if (next !== "retry" || attempt > 0) throw error;
            request = undefined;
            continue;
          }
        }
        // 同時移行と再送でも、サーバーが採用した Yjs の状態だけを開く。旧 journal は残る。
        await this.reload(fileId);
        return;
      }
    } finally { resume(); }
  }
  async restore(fileId: string, backupId: string): Promise<void> {
    const session = await this.session(fileId);
    const intent = path.join(
      session.journal.directory,
      `restore-${backupId}.json`,
    );
    let operationId: string;
    try {
      operationId = (
        JSON.parse(await fs.readFile(intent, "utf8")) as { operationId: string }
      ).operationId;
    } catch (error) {
      if (
        !(
          error &&
          typeof error === "object" &&
          "code" in error &&
          error.code === "ENOENT"
        )
      )
        throw error;
      await this.flush(fileId, true);
      operationId = randomUUID();
      await durableWrite(intent, JSON.stringify({ operationId }));
    }
    await this.action(fileId, "restore", { backupId, operationId });
    const title = session.journal.document.title();
    try {
      await this.reload(fileId);
    } finally {
      await this.titleChanged(fileId, title, true);
    }
  }
  async reload(fileId: string): Promise<void> {
    await this.openEpoch(fileId, await this.session(fileId));
  }
  /**
   * Opens the material as it is now in place of `previous`. `unattended`: by the app itself, and only when this device has
   * nothing that the material lacks (`followEpoch`). One at a time, as two would open the same new record: the second one
   * finds the material open.
   */
  private openEpoch(fileId: string, previous: Session, unattended = false): Promise<void> {
    const opening = (previous.opening ?? Promise.resolve()).catch(() => {}).then(async () => {
      if (this.sessions.get(fileId) === previous) await this.openServerEpoch(fileId, previous, unattended);
    }).finally(() => { if (previous.opening === opening) previous.opening = undefined; });
    return previous.opening = opening;
  }
  private async openServerEpoch(fileId: string, previous: Session, unattended: boolean): Promise<void> {
    const stays = async () => {
      if (!unattended) return false;
      const cause = await this.hasUnsent(fileId, previous).then((unsent) => unsent && "unsent" as const, () => "unsure" as const);
      if (cause) this.holdEpoch(fileId, previous, cause);
      return Boolean(cause);
    };
    await previous.syncing?.catch(() => {});
    await previous.tail;
    if (await stays()) return;
    const snapshot = await this.action<{
      state: string;
      role: MemberRole;
      epoch: number;
    }>(fileId, "snapshot");
    validateSnapshot(snapshot, previous.journal.binding.sharedDocumentId);
    if (snapshot.epoch === previous.journal.binding.epoch) {
      previous.outdated = previous.held = false;
      previous.retryAt = 0;
      await this.flush(fileId, true);
      return;
    }
    const { journal, journalDirectory } = await this.snapshotJournal(previous, snapshot, `${previous.journal.binding.sharedDocumentId}-epoch-${snapshot.epoch}`);
    const next = nextSession(previous, journal, snapshot.role);
    let resume = () => {};
    let opened = false;
    try {
      await carryInkStash(path.join(previous.journal.directory, "ink"), path.join(journal.directory, "ink"));
      // With its strokes, so that the windows can draw them as soon as they have the material.
      if (isSharedNotebook(journal.document)) {
        await this.openInk(fileId, next);
        await this.cacheInk(next);
      }
      // The old epoch, including unsent edits, remains on disk for explicit local recovery.
      await previous.journal.compact();
      if (unattended) {
        const paused = await this.pauseInput(fileId, previous).catch((error: Error) => {
          // The person is on the way there already.
          if (error.message !== "DOCUMENT_BUSY" && !this.lifetime.signal.aborted) this.holdEpoch(fileId, previous, "unsure");
        });
        if (!paused) return;
        resume = paused;
      }
      // One step in the record's queue: nothing is written into it between the last look at it and the switch.
      opened = await this.serial(previous, async () => {
        if (this.sessions.get(fileId) !== previous || await stays()) return false;
        await this.commitRegistry((draft) => {
          const entry = draft.files[fileId];
          if (!entry) throw new Error("SHARED_SESSION_REQUIRED");
          draft.files[fileId] = { ...entry, journalDirectory, role: snapshot.role, initialized: true };
        });
        this.logEpoch("shared-document-epoch-followed", fileId, previous, { to: snapshot.epoch, unattended });
        this.replaceSession(fileId, previous, next);
        return true;
      });
    } finally {
      resume();
      if (!opened) journal.document.destroy();
    }
    if (opened) await this.flush(fileId, true);
  }
  /**
   * A journal of the server's `snapshot`, in `journalDirectory`. A journal an earlier attempt prepared there
   * (one that stopped before the switch) is used only while it is this very version: the same epoch and
   * content, and nothing written into it. Otherwise (the server's version changed since, as when another
   * device restored the document) a new one is made beside it, and the prepared one is marked retired so
   * that nothing opens it. Nothing is removed. Returns the folder the journal is in.
   */
  private async snapshotJournal(previous: Session, snapshot: { state: string; epoch: number }, journalDirectory: string): Promise<{ journal: SharedDocumentJournal; journalDirectory: string }> {
    const shared = new SharedDocument(
      fromBase64(snapshot.state, MAX_DOCUMENT_BYTES),
    );
    const binding = { ...previous.journal.binding, epoch: snapshot.epoch };
    try {
      if (
        shared.identity().sharedDocumentId !== binding.sharedDocumentId ||
        shared.identity().epoch !== binding.epoch
      )
        throw new Error("SESSION_IDENTITY_MISMATCH");
      // A later format is for a newer app. This one keeps the record that it can show.
      const value = shared.project();
      if (isNewerSigmaDocVersion(value.version)) throw new Error(NEWER_FORMAT);
      parseSigmaDocument(value);
    } catch (error) {
      shared.destroy();
      throw error;
    }
    for (let name = journalDirectory; ; name = `${journalDirectory}-${randomUUID().slice(0, 8)}`) {
      const directory = path.join(this.directory, "documents", name);
      try {
        return { journal: await SharedDocumentJournal.create(directory, binding, shared), journalDirectory: name };
      } catch (error) {
        if (!String(error).includes("SESSION_EXISTS")) throw error;
      }
      // A retired journal is never opened (and its mark, which may name a copy, is kept).
      const retired = this.registry.retiredJournals?.includes(name)
        || await fs.access(path.join(directory, "retired.json")).then(() => true, () => false);
      const prepared = retired ? undefined : await SharedDocumentJournal.open(directory).catch(() => undefined);
      if (prepared && sameValue(prepared.binding, binding) && !prepared.outbox().length
        && Buffer.from(prepared.document.vector()).equals(Buffer.from(shared.vector()))
        && sameValue(prepared.document.project(), shared.project())) {
        shared.destroy();
        return { journal: prepared, journalDirectory: name };
      }
      prepared?.document.destroy();
      // Never a journal in use: the record names it, or its device's edits are in it.
      const inUse = Object.values(this.registry.files).some((entry) => (entry.journalDirectory ?? entry.sharedDocumentId) === name);
      if (prepared && !inUse && !prepared.outbox().length)
        await durableWrite(path.join(directory, "retired.json"), JSON.stringify({ localFileId: binding.localFileId, superseded: true }))
          .catch(() => console.error("[collaboration] a superseded prepared journal is left unmarked"));
    }
  }
  /** The file's session continues with `next`; open editors take it from `reset`. */
  private replaceSession(fileId: string, previous: Session, next: Session): void {
    previous.stopped = true;
    previous.socket?.close();
    next.viewing = previous.viewing;
    this.sessions.set(fileId, next);
    this.emit({ type: "reset", fileId });
  }
  /** A window that can reach the shared sessions, and so may write to them: `pauseInput` waits for it. */
  addWriter(window: number): void {
    this.writers.add(window);
  }
  /** A closed window: it takes no more input, and sends nothing more. */
  removeWriter(window: number): void {
    this.writers.delete(window);
    for (const session of this.sessions.values())
      if (session.inputPause) this.answerPause(session.inputPause, window, true);
  }
  /**
   * Stops input for the file in every window that may write to it, and waits until each says every edit
   * it took reached main (`inputPaused`). A record is switched only then, so no edit is made on a record
   * being retired. Edits that reach main meanwhile are taken as usual. Returns what gives input back.
   * Fails, and gives input back, when a window could not save an edit or does not answer.
   */
  private async pauseInput(fileId: string, session: Session): Promise<() => void> {
    if (session.inputPause) throw new Error("DOCUMENT_BUSY");
    let settle!: (error?: Error) => void;
    const answered = new Promise<void>((resolve, reject) => {
      settle = (error) => (error ? reject(error) : resolve());
    });
    const pause: InputPause = { id: randomUUID(), waiting: new Set(this.writers), settle };
    session.inputPause = pause;
    const resume = () => {
      if (session.inputPause !== pause) return;
      session.inputPause = undefined;
      this.emit({ type: "input", fileId, pauseId: pause.id, paused: false });
    };
    this.emit({ type: "input", fileId, pauseId: pause.id, paused: true });
    if (!pause.waiting.size) settle();
    const timer = setTimeout(() => settle(new Error("INPUT_PAUSE_TIMEOUT")), INPUT_PAUSE_TIMEOUT_MS);
    try {
      await answered;
    } catch (error) {
      resume();
      throw error;
    } finally {
      clearTimeout(timer);
    }
    return resume;
  }
  /** A window's answer to `pauseInput`: `saved` when every edit it took for the file reached main. */
  inputPaused(window: number, fileId: string, pauseId: string, saved: boolean): void {
    const pause = this.sessions.get(fileId)?.inputPause;
    if (pause?.id === pauseId) this.answerPause(pause, window, saved);
  }
  private answerPause(pause: InputPause, window: number, saved: boolean): void {
    if (!pause.waiting.delete(window)) return;
    if (!saved) pause.settle(new Error("LOCAL_SAVE_FAILED"));
    else if (!pause.waiting.size) pause.settle();
  }
  /**
   * For unsent edits the server refuses (`refusal`): keeps this device's version — every unsent edit
   * included — as a private local copy titled `copyTitle`, then follows the server's version of the
   * shared document in a new journal. The previous journal, unsent edits included, stays on disk, retired:
   * it is neither opened nor sent again. Nothing is discarded, so an interrupted call is finished by
   * calling again: `follow-server-<file>.json` names the copy before it is made, and the unsent edits it
   * holds, so it is made once — or once more when edits were made since. The switch waits for a copy that
   * holds this device's version as it is: one changed since it was made (an unsent paragraph removed from
   * it) is left as it is, and a new copy is made.
   *
   * The switch (review of #574): input stops in every window and what they took is saved (`pauseInput`);
   * the last check of the copy and the switch of the record are one step, in the record's queue of edits
   * and in the copy's queue of local saves; the registry names the new record in memory only once it does
   * on disk (`commitRegistry`); then input comes back. An edit that still reaches main for the old record
   * is kept in it and in the copy (`keepFollowedEdit`).
   */
  async keepCopyAndFollowServer(fileId: string, copyTitle?: string): Promise<{ fileId: string; title: string }> {
    const entry = this.registry.files[fileId];
    if (!entry || entry.actorId !== this.actorId()) throw new Error("ACCOUNT_CHANGED");
    const previous = await this.session(fileId);
    if (previous.stopped || previous.failed) throw new Error("DOCUMENT_UNAVAILABLE");
    const resume = await this.pauseInput(fileId, previous);
    try {
      return await this.followServer(fileId, previous, entry, copyTitle);
    } finally {
      resume();
    }
  }
  private async followServer(fileId: string, previous: Session, entry: RegistryEntry, copyTitle?: string): Promise<{ fileId: string; title: string }> {
    await previous.syncing?.catch(() => {});
    await previous.tail;
    await previous.journal.flush();
    if (previous.failed) throw new Error("DOCUMENT_UNAVAILABLE");
    const from = entry.journalDirectory ?? entry.sharedDocumentId;
    const key = this.outboxKey(previous);
    const intentPath = path.join(this.directory, `follow-server-${fileId}.json`);
    const recorded: unknown = await fs.readFile(intentPath, "utf8").then((raw) => JSON.parse(raw), () => null);
    // An intent of another journal (a call that finished switching) is not this call's.
    const resumed = isObject(recorded) && recorded.from === from && typeof recorded.journalDirectory === "string"
      && /^[A-Za-z0-9_-]+$/.test(recorded.journalDirectory) && recorded.journalDirectory !== from
      && typeof recorded.copyFileId === "string" && /^[A-Za-z0-9_-]+$/.test(recorded.copyFileId);
    let intent = resumed
      ? { from, journalDirectory: recorded.journalDirectory as string, copyFileId: recorded.copyFileId as string, copied: recorded.copied }
      : { from, journalDirectory: `${entry.sharedDocumentId}-followed-${randomUUID().slice(0, 8)}`, copyFileId: createId("file"), copied: key };
    // This device's version, every unsent edit included: what the copy must hold.
    const device = await this.exportDocument(fileId);
    const holdsDevice = async (copyFileId: string): Promise<boolean> =>
      holdsVersion(await this.local.withLocalLibrary(() => this.local.loadDocument(copyFileId)).catch(() => null), device);
    const files = await this.local.withLocalLibrary(() => this.local.listFiles());
    let copy = intent.copied === key ? files.find((file) => file.fileId === intent.copyFileId) : undefined;
    // A copy an interrupted call made is used only while it is still this device's version.
    const changed = copy !== undefined && !(await holdsDevice(copy.fileId));
    if (changed) copy = undefined;
    if (!copy) {
      if (intent.copied !== key || changed || !resumed) {
        if (intent.copied !== key || changed) intent = { ...intent, copyFileId: createId("file"), copied: key };
        await durableWrite(intentPath, JSON.stringify(intent));
      }
      const document = structuredClone(device);
      document.docId = `doc_${randomUUID()}`;
      if (copyTitle) document.metadata = { ...document.metadata, title: copyTitle };
      // Like "ローカルコピーを保存": never into a place I share.
      const place = await this.local.privateFilePlace();
      const created = await this.local.withLocalLibrary(() => this.local.createFileFromDocument({ ...place, document }, { fileId: intent.copyFileId }));
      if (!created.file || !(await holdsDevice(created.file.fileId))) throw new Error("LOCAL_SAVE_FAILED");
      copy = created.file;
    }
    const { fileId: copyFileId, title } = copy;
    const snapshot = await this.action<{ state: string; role: MemberRole; epoch: number }>(fileId, "snapshot");
    validateSnapshot(snapshot, entry.sharedDocumentId);
    const prepared = await this.snapshotJournal(previous, snapshot, intent.journalDirectory);
    const { journal } = prepared;
    if (prepared.journalDirectory !== intent.journalDirectory) {
      // The server's version changed since an earlier attempt prepared its journal: a call after this one
      // resumes with the new journal.
      intent = { ...intent, journalDirectory: prepared.journalDirectory };
      try {
        await durableWrite(intentPath, JSON.stringify(intent));
      } catch (error) {
        journal.document.destroy();
        throw error;
      }
    }
    let switched: boolean;
    try {
      await carryInkStash(path.join(previous.journal.directory, "ink"), path.join(journal.directory, "ink"));
      // One step, in the record's queue (no edit lands between the check and the switch: one that came
      // after the copy was made changed the unsent edits, so the next call makes a copy that has it) and
      // in the copy's queue of local saves (no save of the copy lands between them either).
      switched = await this.serial(previous, () => this.local.runExclusive(copyFileId, async () => {
        if (this.sessions.get(fileId) !== previous || !sameRecord(this.registry.files[fileId], entry) || this.outboxKey(previous) !== key) return false;
        // Read once more right before the old record is retired: the copy may have been edited meanwhile.
        if (!(await holdsDevice(copyFileId))) return false;
        const pending = previous.journal.pendingCount();
        await this.commitRegistry((draft) => {
          const current = draft.files[fileId];
          if (!current || !sameRecord(current, entry)) throw new Error("SHARED_DOCUMENT_CHANGED");
          draft.files[fileId] = { ...current, journalDirectory: intent.journalDirectory, role: snapshot.role, initialized: true };
          draft.retiredJournals = [...new Set([...draft.retiredJournals ?? [], from])];
        });
        await durableWrite(path.join(previous.journal.directory, "retired.json"), JSON.stringify({ localFileId: fileId, followedServer: intent.journalDirectory, copyFileId }))
          .catch(() => console.error("[collaboration] the retired journal is named in the registry only"));
        logLedgerEvent(path.join(path.dirname(this.directory), "data"), "shared-document-followed-server", {
          fileId, copyFileId, pending, retiredJournal: from, journal: intent.journalDirectory,
        });
        previous.followed = { copyFileId, device, title };
        this.replaceSession(fileId, previous, { ...nextSession(previous, journal, snapshot.role), followedFrom: previous });
        return true;
      }));
    } catch (error) {
      journal.document.destroy();
      throw error;
    }
    if (!switched) {
      journal.document.destroy();
      throw new Error("SHARED_DOCUMENT_CHANGED");
    }
    await this.titleChanged(fileId, previous.journal.document.title(), true);
    await fs.rm(intentPath, { force: true });
    // Done only once the record syncs with the server. A failure (the version changed again meanwhile, or
    // the server cannot be reached) is the caller's to show; the copy and the switch stay as they are.
    await this.flush(fileId, true);
    return { fileId: copyFileId, title };
  }
  /**
   * An edit of a record that followed the server's version, which reached main after the switch (its
   * window had not stopped). It is not dropped: the retired record keeps it with the rest, and the copy
   * takes it — or, when the copy was changed or removed since, a new copy keeps this version. Runs in the
   * record's queue.
   */
  private async keepFollowedEdit(fileId: string, session: Session, encoded: string, operationId: string, kind: "manual" | "undo" | "redo", epoch: number): Promise<void> {
    const followed = session.followed!;
    if (epoch !== session.journal.binding.epoch) throw new Error("EPOCH_CHANGED");
    const { update } = this.checkWritten(fileId, session, encoded);
    const actorId = this.registry.files[fileId]?.actorId ?? this.actorId();
    if (!actorId) throw new Error("ACCOUNT_CHANGED");
    await session.journal.append(update, { operationId, actorId, kind }, true);
    const device = this.exportRecord(session);
    await this.local.runExclusive(followed.copyFileId, async () => {
      const file = (await this.local.withLocalLibrary(() => this.local.listFiles())).find((item) => item.fileId === followed.copyFileId);
      const saved = file ? await this.local.withLocalLibrary(() => this.local.loadDocument(file.fileId)).catch(() => null) : null;
      if (file && saved && holdsVersion(saved, followed.device)) {
        const result = await this.local.withLocalLibrary(() => this.local.saveDocument(file.fileId, {
          ...device, docId: saved.docId, metadata: { ...device.metadata, title: saved.metadata.title },
        }, { expectedRevision: file.revision }));
        if (!result.ok) throw new Error(result.error ?? "LOCAL_SAVE_FAILED");
      } else {
        const document = { ...structuredClone(device), docId: `doc_${randomUUID()}` };
        document.metadata = { ...document.metadata, title: followed.title };
        const place = await this.local.privateFilePlace();
        const created = await this.local.withLocalLibrary(() => this.local.createFileFromDocument({ ...place, document }));
        if (!created.file) throw new Error("LOCAL_SAVE_FAILED");
        followed.copyFileId = created.file.fileId;
      }
      followed.device = device;
    });
    logLedgerEvent(path.join(path.dirname(this.directory), "data"), "shared-document-followed-edit-kept", {
      fileId, copyFileId: followed.copyFileId, operationId, retiredJournal: path.basename(session.journal.directory),
    });
  }
  async presence(fileId: string, state: PresenceState | null): Promise<void> {
    const session = await this.session(fileId);
    if (!session.viewing) return;
    if (session.socket?.readyState !== WebSocket.OPEN)
      await this.connect(fileId).catch(() => this.status(fileId, "offline"));
    const socket = session.socket;
    if (socket?.readyState === WebSocket.OPEN) {
      const payload = JSON.stringify({ type: "awareness", state });
      if (session.presenceSocket === socket && session.presencePayload === payload) {
        // Protocol control frames keep transport alive without waking a
        // hibernating Durable Object or rebroadcasting unchanged awareness.
        socket.ping();
      } else {
        socket.send(payload);
        session.presenceSocket = socket;
        session.presencePayload = payload;
      }
    }
  }
  async visibleFiles(fileIds: string[]): Promise<void> {
    const added = fileIds.filter((id) => !this.visibleFileIds.has(id));
    this.visibleFileIds = new Set(fileIds);
    // 並べたペインに出た共有教材は、まだ開いていなければここで開く (表示中として同期する)。
    await Promise.all(added.map((id) => this.openViewed(id)));
    await this.view(this.viewedFileId);
    await Promise.all(added.filter((id) => id !== this.viewedFileId && this.sessions.get(id)?.viewing)
      .map((id) => this.flush(id, true).catch(() => {})));
  }
  async view(fileId: string | null): Promise<void> {
    this.viewedFileId = fileId;
    for (const [id, session] of this.sessions) {
      const active = (id === fileId || this.visibleFileIds.has(id)) && this.registry.files[id].actorId === this.auth?.user()?.id;
      if (session.viewing === active) continue;
      session.viewing = active;
      if (!active) {
        session.connectionGeneration = (session.connectionGeneration ?? 0) + 1;
        if (session.socket) this.traced("disconnect", id);
        session.socket?.close(1000, "VIEW_CHANGED");
        session.socket = undefined;
      }
    }
    if (fileId) {
      const session = this.sessions.get(fileId) ?? await this.openViewed(fileId);
      if (session?.viewing) {
        await session.syncing?.catch(() => {});
        await this.flush(fileId, true).catch(() => {});
      }
    }
  }
  async end(
    fileId: string,
    action: "stop" | "delete" | "leave",
  ): Promise<void> {
    await this.action(fileId, action, {});
    const session = await this.session(fileId);
    session.stopped = true;
    session.socket?.close();
    this.status(fileId, "permission-error");
  }
  async copy(fileId: string): Promise<{ fileId: string }> {
    const result = await this.duplicate(fileId);
    if (!result.file) throw new Error("LOCAL_SAVE_FAILED");
    return { fileId: result.file.fileId };
  }
  async duplicate(
    fileId: string,
  ): ReturnType<LocalSigmaDocStore["createFileFromDocument"]> {
    const local = await this.exportDocument(fileId);
    local.docId = `doc_${randomUUID()}`;
    // "ローカルコピーを保存" never shares the copy: not even into a workspace I share.
    const place = await this.local.privateFilePlace();
    return this.local.withLocalLibrary(() => this.local.createFileFromDocument({ ...place, document: local }));
  }
  /**
   * The shared document with its images inlined as data URLs (downloading the ones not cached yet).
   * Its `sigma-doc-storage://` ids name images of this shared document only: a local file cannot
   * read them once this session is closed, and another shared document's server refuses them
   * (`MISSING_ASSET`). A copy made from this carries its own images (#250), and its strokes
   * (MISS.md R41): the first sync reads the ones of a material not opened on this device before.
   */
  async exportDocument(fileId: string): Promise<SigmaDocument> {
    const session = await this.session(fileId);
    await session.tail;
    await this.loadAssets(fileId, true);
    if (this.lacksInk(session)) await this.flush(fileId, true).catch((error) => { if (this.lacksInk(session)) throw error; });
    return this.exportRecord(session);
  }
  /** The body of a 2.1 material places strokes that this device has not read yet. */
  private lacksInk(session: Session): boolean {
    return !session.startingNotebook && !session.ink && placedChunkIds(session.journal.document.project() as unknown as SigmaDocument).length > 0;
  }
  /** A record's document with its images inside (`exportDocument`, for a record no longer the file's). */
  private exportRecord(session: Session): SigmaDocument {
    if (this.lacksInk(session)) throw new Error("INK_UNAVAILABLE");
    const replace = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(replace);
      if (!isObject(value)) return value;
      return Object.fromEntries(
        Object.entries(value).map(([key, child]) => [
          key,
          key === "src" &&
          typeof child === "string" &&
          child.startsWith("sigma-doc-storage://")
            ? (session.assets[child.slice(20)] ??
              (() => {
                throw new Error("MISSING_ASSET");
              })())
            : replace(child),
        ]),
      );
    };
    return parseSigmaDocument(replace(this.deviceDocument(session)));
  }
  async asset(
    fileId: string,
    assetId: string,
    source?: string,
    download = true,
  ): Promise<string> {
    try {
      return await this.accessAsset(fileId, assetId, source, download);
    } catch (error) {
      if (source !== undefined)
        this.logSaveFailure("shared-asset-save-failed", fileId, error, { assetId, sourceLength: source.length });
      throw error;
    }
  }
  /**
   * Puts a placeholder in place of each image the unsent edits are refused for — keeping its place,
   * size and name — and sends the edits again (#251). An image written inline (a `data:` URL) becomes an
   * uploaded image instead. Only the user starts this: the images were found nowhere.
   */
  async replaceMissingImages(fileId: string): Promise<void> {
    const session = await this.session(fileId);
    if (this.registry.files[fileId]?.actorId !== this.actorId()) throw new Error("ACCOUNT_CHANGED");
    const targets = new Map((session.recovery?.images ?? []).map((image) => [image.assetId, image.reason]));
    if (targets.size) {
      await session.tail;
      const candidate = new SharedDocument(session.journal.document.snapshot());
      const added = new Map<string, string>();
      let update: Uint8Array | undefined;
      try {
        const before = candidate.project();
        const after = structuredClone(before);
        const replace = (value: unknown, owner: string): void => {
          if (Array.isArray(value)) return value.forEach((child) => replace(child, owner));
          if (!isObject(value)) return;
          const id = typeof value.id === "string" ? value.id : owner;
          if (typeof value.src === "string") {
            const assetId = STORAGE_SOURCE.exec(value.src)?.[1];
            const reason = assetId ? targets.get(assetId) : targets.get(id);
            if (assetId ? reason === "missing" || reason === "refused" : reason === "invalid-reference") {
              let source = MISSING_IMAGE_PLACEHOLDER;
              let image = parseSharedImage(source);
              if (!assetId) {
                try { image = parseSharedImage(value.src); source = value.src; } catch { /* no image inline: a placeholder */ }
              }
              const replacement = contentAssetId(image.bytes);
              added.set(replacement, source);
              value.src = `sigma-doc-storage://${replacement}`;
              if (typeof value.mimeType === "string" || value.mimeType === null) value.mimeType = image.type;
              if (typeof value.fileSize === "number") value.fileSize = image.bytes.byteLength;
            }
          }
          Object.values(value).forEach((child) => replace(child, id));
        };
        replace(after, "");
        if (added.size) {
          const vector = candidate.vector();
          candidate.change(before, after);
          update = candidate.difference(vector);
        }
      } finally {
        candidate.destroy();
      }
      if (update) {
        for (const [assetId, source] of added) await this.accessAsset(fileId, assetId, source);
        await this.update(fileId, toBase64(update), randomUUID(), "manual", session.journal.binding.epoch);
      }
    }
    await this.flush(fileId, true, true);
  }
  private logSaveFailure(
    event: "shared-document-save-failed" | "shared-asset-save-failed" | "shared-document-sync-failed",
    fileId: string,
    error: unknown,
    fields: Record<string, unknown> = {},
  ): void {
    // A refusal's code only as this app knows it: the server could put any text there (MISS.md R21).
    const refusalCode = error instanceof CollaborationHttpError ? readRefusalCode(error.message, error.status) : undefined;
    logLedgerEvent(path.join(path.dirname(this.directory), "data"), event, {
      fileId,
      ...fields,
      error: refusalCode ?? (error instanceof Error ? error.message.slice(0, 500) : String(error).slice(0, 500)),
      ...(error && typeof error === "object" && "code" in error ? { code: error.code } : {}),
      // Which request was refused and the check the server names: most refusals are INVALID_REQUEST (MISS.md R21).
      ...(error instanceof CollaborationHttpError
        ? {
            status: error.status, ...(error.details.action ? { action: error.details.action } : {}), reason: readRefusalReason(error.details.reason) ?? refusalCode,
            ...(error.details.operationId ? { refusedOperationId: error.details.operationId } : {}),
          }
        : {}),
    });
  }
  private async accessAsset(
    fileId: string,
    assetId: string,
    source?: string,
    download = true,
  ): Promise<string> {
    const session = await this.session(fileId);
    if (download && this.registry.files[fileId]?.actorId !== this.actorId()) throw new Error("ACCOUNT_CHANGED");
    if (!/^[A-Za-z0-9_-]{1,180}$/.test(assetId))
      throw new Error("INVALID_ASSET");
    const folder = path.join(
      this.directory,
      "assets",
      session.journal.binding.sharedDocumentId,
    );
    await fs.mkdir(folder, { recursive: true, mode: 0o700 });
    if (source !== undefined) {
      if (session.role === "viewer") throw new Error("READ_ONLY");
      parseSharedImage(source);
      try {
        const existing = JSON.parse(
          await fs.readFile(path.join(folder, `${assetId}.json`), "utf8"),
        ) as { source: string };
        if (existing.source !== source) throw new Error("IMMUTABLE_ASSET");
        return existing.source;
      } catch (error) {
        if (
          !(
            error &&
            typeof error === "object" &&
            "code" in error &&
            error.code === "ENOENT"
          )
        )
          throw error;
      }
      await durableWrite(
        path.join(folder, `${assetId}.json`),
        JSON.stringify({ source, uploaded: false }),
      );
      session.pendingAssetRevision = (session.pendingAssetRevision ?? 0) + 1;
      (session.unsentAssets ??= new Set()).add(assetId);
      session.assets[assetId] = source;
      return source;
    }
    if (session.assets[assetId]) return session.assets[assetId];
    try {
      const cached = JSON.parse(
        await fs.readFile(path.join(folder, `${assetId}.json`), "utf8"),
      ) as { source: string };
      session.assets[assetId] = cached.source;
      return cached.source;
    } catch (error) {
      if (
        !(
          error &&
          typeof error === "object" &&
          "code" in error &&
          error.code === "ENOENT"
        )
      )
        throw error;
    }
    if (!download) throw new Error("MISSING_ASSET");
    const response = await this.requestRaw(
      `/documents/${session.journal.binding.sharedDocumentId}/assets/${assetId}`,
    );
    const value = sharedImageSource(response.headers.get("Content-Type"), await readResponseBytes(response, MAX_ASSET_BYTES));
    await durableWrite(
      path.join(folder, `${assetId}.json`),
      JSON.stringify({ source: value, uploaded: true }),
    );
    session.assets[assetId] = value;
    (session.confirmedAssets ??= new Set()).add(assetId);
    this.emit({ type: "asset-ready", fileId, assetId });
    return value;
  }
  /** A downloaded or pasted image of a not-yet-opened file, read without opening its session. */
  private async cachedAsset(sharedDocumentId: string, assetId: string): Promise<string> {
    if (!/^[A-Za-z0-9_-]{1,180}$/.test(assetId)) throw new Error("INVALID_ASSET");
    const cached = JSON.parse(
      await fs.readFile(path.join(this.directory, "assets", sharedDocumentId, `${assetId}.json`), "utf8"),
    ) as { source: string };
    return cached.source;
  }
  async assetResponse(source: string): Promise<Response> {
    const match = /^sigma-doc-storage:\/\/([A-Za-z0-9_-]{1,180})\/?(?:\?ready=\d+)?$/.exec(
      source,
    );
    if (!match) return new Response(null, { status: 404 });
    for (const [fileId, session] of this.sessions) {
      if (this.registry.files[fileId]?.actorId !== this.actorId() || session.status === "permission-error") continue;
      if (
        !session.versionAssets?.has(match[1]) &&
        !JSON.stringify(session.journal.document.project()).includes(
          `sigma-doc-storage://${match[1]}`,
        )
      )
        continue;
      try {
        const image = parseSharedImage(await this.asset(fileId, match[1]));
        return new Response(image.bytes, {
          headers: {
            "Content-Type": image.type,
            "Cache-Control": "private, max-age=3600",
            "X-Content-Type-Options": "nosniff",
          },
        });
      } catch {
        return new Response(null, { status: 404 });
      }
    }
    return new Response(null, { status: 404 });
  }
  private prepareInitialAssets<T>(sharedId: string, document: T): Promise<T> {
    return prepareSharedAssets(document, async (assetId, image, source) => {
      await this.requestRaw(`/documents/${sharedId}/assets/${assetId}`, {
        method: "PUT",
        headers: { "Content-Type": image.type },
        body: image.bytes,
      });
      const folder = path.join(this.directory, "assets", sharedId);
      await fs.mkdir(folder, { recursive: true });
      await durableWrite(path.join(folder, `${assetId}.json`), JSON.stringify({ source, uploaded: true }));
    });
  }
  private async loadAssets(fileId: string, download: boolean): Promise<void> {
    const sources = JSON.stringify(
      this.require(fileId).journal.document.project(),
    ).matchAll(/sigma-doc-storage:\/\/([A-Za-z0-9_-]+)/g);
    for (const match of sources) {
      try {
        await this.asset(fileId, match[1], undefined, download);
      } catch (error) {
        if (download) throw error;
      }
    }
  }
  private async uploadCachedAssets(fileId: string): Promise<void> {
    const session = this.require(fileId);
    const revision = session.pendingAssetRevision ?? 0;
    const folder = path.join(
      this.directory,
      "assets",
      session.journal.binding.sharedDocumentId,
    );
    let files: string[];
    try {
      files = await fs.readdir(folder);
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return;
      throw error;
    }
    for (const file of files.filter((name) => name.endsWith(".json"))) {
      const item = JSON.parse(
        await fs.readFile(path.join(folder, file), "utf8"),
      ) as { source: string; uploaded: boolean };
      if (item.uploaded) continue;
      const assetId = file.slice(0, -5);
      // An image the server will not store no longer holds back every other image and edit. An edit
      // that still needs it is refused and shown for repair (#251).
      if (session.refusedAssets?.has(assetId)) continue;
      try {
        const image = parseSharedImage(item.source);
        await this.requestRaw(
          `/documents/${session.journal.binding.sharedDocumentId}/assets/${assetId}`,
          {
            method: "PUT",
            headers: { "Content-Type": image.type },
            body: image.bytes,
          },
        );
      } catch (error) {
        if (!isAssetUploadRefusal(error) && !(error instanceof Error && error.message === "INVALID_ASSET")) throw error;
        (session.refusedAssets ??= new Set()).add(assetId);
        continue;
      }
      await durableWrite(
        path.join(folder, file),
        JSON.stringify({ ...item, uploaded: true }),
      );
      session.unsentAssets?.delete(assetId);
      (session.confirmedAssets ??= new Set()).add(assetId);
    }
    session.uploadedAssetRevision = revision;
  }
  /** Stops before sending again edits that wait for the user to repair their images (#251). */
  private assertNotAwaitingRecovery(session: Session): void {
    if (!session.recovery) return;
    if (session.recovery.key === this.recoveryKey(session))
      throw new CollaborationHttpError(ASSET_RECOVERY_REQUIRED, 400);
    session.recovery = undefined;
  }
  /** Any new edit or image changes the key, and the edits are tried again. */
  private recoveryKey(session: Session): string {
    return createHash("sha256").update(JSON.stringify([
      session.journal.outbox().map((item) => item.identity.operationId),
      session.pendingAssetRevision ?? 0,
    ])).digest("hex");
  }
  private syncDetail(session: Session): SyncDetail {
    return {
      pendingOperations: session.journal.pendingCount() + (session.ink?.pending().length ?? 0),
      pendingAssets: [...session.unsentAssets ?? []].filter((id) => !session.refusedAssets?.has(id)).length,
      ...(session.held ? { held: true } : {}),
      ...(session.recovery ? { recovery: { images: session.recovery.images.map((image) => ({ ...image })) } } : {}),
      ...(session.refusal ? { refusal: {
        code: session.refusal.code,
        ...(session.refusal.reason ? { reason: session.refusal.reason } : {}),
        ...(session.refusal.position ? { position: session.refusal.position } : {}),
      } } : {}),
    };
  }
  /**
   * Sends the unsent edits. Refused for their images (#251), sends the images this device has —
   * whatever its "uploaded" mark says — and tries again. When an image nobody has was written only by
   * edits that later removed or replaced it, sends the edits as one merged update, which the server
   * validates as the resulting document. Edits that still cannot be sent stay in the journal and wait
   * for the user (`recovery`); the server's latest content is merged in by `/sync` as always.
   *
   * Refused for anything else (`isEditRefusal`, MISS.md R21), the edits are sent once as one merged
   * update too: a later edit may have undone what the server refuses. Refused again, they stay in the
   * journal and are not sent again (`refusal`) until they change, the app or the server is updated, or
   * the user retries; the user can keep them as a copy and follow the server's version instead
   * (`keepCopyAndFollowServer`).
   */
  private async sendOutbox(fileId: string, prefix: string): Promise<void> {
    const session = this.require(fileId);
    if (!session.journal.pendingCount() && !session.ink?.pending().length) {
      session.recovery = undefined;
      await this.clearRefusal(session);
      return;
    }
    this.assertNotAwaitingRecovery(session);
    const held = session.refusal;
    if (held && !(await this.retriesRefusal(session, held)))
      throw new HeldRefusal(held.code, held.status, 0, { action: "updates", ...(held.reason ? { reason: held.reason } : {}), ...(held.operationId ? { operationId: held.operationId } : {}) });
    if (held) this.traced("release", fileId);
    let repaired = false;
    // Edits refused before go straight to one merged update: their oldest would be refused alone again.
    let merged: "asset" | "refusal" | undefined = held && session.journal.pendingCount() > 1 && this.mergedOutbox(session) ? "refusal" : undefined;
    let refused: CollaborationHttpError | undefined;
    for (;;) {
      try {
        if (merged) {
          const count = await this.sendMerged(fileId, prefix);
          if (merged === "asset") this.logAssetRepair(fileId, { merged: count });
          else this.logRefusal("shared-document-edits-merged", fileId, refused ? refusalCause(refused) : held, { merged: count, held: Boolean(held) });
          if (session.ink) {
            merged = undefined;
            continue;
          }
        } else await this.sendBatches(fileId, prefix);
        session.recovery = undefined;
        session.unresolvedAssets = undefined;
        await this.clearRefusal(session);
        return;
      } catch (error) {
        if (isAssetRefusal(error)) {
          if (!repaired) {
            repaired = true;
            const updates = session.journal.outbox().map((item) => fromBase64(item.update));
            if (await this.repairAssets(fileId, error, updates)) continue;
          }
          if (!merged && session.journal.pendingCount() > 1 && this.mergedOutbox(session)) {
            merged = "asset";
            continue;
          }
          session.recovery = { key: this.recoveryKey(session), images: this.recoveryImages(session, error) };
          throw error;
        }
        if (!isEditRefusal(error)) throw error;
        refused ??= error;
        // A refused page removal whose layer already came off: the layer and its strokes go back (`InkSession.bodyRefused`).
        const refusedId = error.details.operationId;
        if (session.ink && refusedId && await session.ink.bodyRefused(refusedId, null)) {
          await this.sendInk(fileId).catch(() => undefined);
          this.emitInk(fileId);
        }
        // Out of tries, they wait for what the other writers did.
        const mayTry = (session.refusedSettled ?? 0) < SETTLE_ATTEMPTS;
        if (!merged && mayTry && session.journal.pendingCount() > 1 && this.mergedOutbox(session)) {
          merged = "refusal";
          continue;
        }
        await this.holdRefusal(fileId, error, [refused, ...held ? [held.operationId] : []], Boolean(merged));
        throw error;
      }
    }
  }
  /** Keep the existing refusal key encoding so a persisted refusal still holds after an upgrade. */
  private outboxKey(session: Session): string {
    return createHash("sha256").update(JSON.stringify(this.pendingIds(session))).digest("hex");
  }
  private pendingIds(session: Session) {
    return [...session.journal.outbox().map(item => item.identity.operationId), ...(session.ink?.list().map(item => item.request.operationId) ?? [])];
  }
  /** The display position follows the same body/ink ordering as sendableBody and InkSession.flush. */
  private pendingIdsInSendOrder(session: Session): string[] {
    const bodyIds = session.journal.outbox().map(item => item.identity.operationId);
    const bodyPositions = new Map(bodyIds.map((id, index) => [id, index + 1]));
    const ordered: string[] = [];
    let bodyIndex = 0;
    for (const ink of session.ink?.list() ?? []) {
      const limit = ink.after === null ? 0 : bodyPositions.get(ink.after) ?? 0;
      while (bodyIndex < limit) ordered.push(bodyIds[bodyIndex++]);
      ordered.push(ink.request.operationId);
    }
    return ordered.concat(bodyIds.slice(bodyIndex));
  }
  /**
   * Whether refused edits are sent again now: they changed, the app or the server was updated, the user asked, or,
   * for a `MergeRefusal`, another writer's edit arrived, which may have cleared their way.
   */
  private async retriesRefusal(session: Session, held: EditRefusal): Promise<boolean> {
    if (session.retryRefused) {
      session.retryRefused = false;
      return true;
    }
    // A viewer-only ink refusal was recorded from /sync, not from the ink commit itself.
    // Once /sync confirms write access again, let the server decide the pending write.
    if (session.role !== "viewer" && held.code === "READ_ONLY" && held.status === 403 && held.operationId &&
      session.ink?.list()[0]?.request.operationId === held.operationId) return true;
    if (held.key !== this.outboxKey(session) || held.appVersion !== this.appVersion) return true;
    if (held.document && held.document !== documentVersion(session.journal.document)) return true;
    const revision = await this.serverRevisionHash();
    return revision !== null && revision !== held.serverRevisionHash;
  }
  /**
   * Keeps the refusal beside the journal so the edits are not sent again, even after a restart.
   * `named`: the refusals of this attempt (a merged update names itself, so the refusal of the edits one by
   * one names the edit) and the edit named before, to find the refused edit among the unsent ones.
   */
  private async holdRefusal(fileId: string, error: CollaborationHttpError, named: (CollaborationHttpError | string | undefined)[], merged: boolean): Promise<void> {
    const session = this.require(fileId);
    const ids = this.pendingIdsInSendOrder(session);
    const operationId = named.map((item) => item instanceof CollaborationHttpError ? item.details.operationId : item)
      .find((id): id is string => Boolean(id && ids.includes(id)));
    const refusal: EditRefusal = {
      version: 1,
      key: this.outboxKey(session),
      ...(error instanceof MergeRefusal ? { document: error.document } : {}),
      appVersion: this.appVersion,
      serverRevisionHash: await this.serverRevisionHash(),
      ...refusalCause(error),
      ...(operationId ? { operationId, position: ids.indexOf(operationId) + 1 } : {}),
      at: new Date().toISOString(),
    };
    session.refusal = refusal;
    session.retryRefused = false;
    this.traced("refuse", fileId);
    await durableWrite(path.join(session.journal.directory, REFUSAL_FILE), JSON.stringify(refusal)).catch(() => {
      console.error("[collaboration] unable to keep a refusal; the edits are held for this run only");
    });
    this.logRefusal("shared-document-edits-held", fileId, refusal, {
      pending: ids.length, merged, ...(refusal.position ? { position: refusal.position, refusedOperationId: operationId } : {}),
    });
  }
  private async clearRefusal(session: Session): Promise<void> {
    if (!session.refusal) return;
    const fileId = [...this.sessions].find(([, item]) => item === session)?.[0];
    if (fileId) this.traced("release", fileId);
    session.refusal = undefined;
    session.retryRefused = false;
    await fs.rm(path.join(session.journal.directory, REFUSAL_FILE), { force: true });
  }
  /**
   * The hash of the deployment the server names in `/health`, read at most every `SERVER_REVISION_TTL_MS`.
   * Null when it names none or cannot be read: an update is then not noticed, and the edits wait for the
   * other signals.
   */
  private async serverRevisionHash(): Promise<string | null> {
    const read = this.serverRevisionRead;
    if (read && Date.now() - read.at < SERVER_REVISION_TTL_MS) return read.value;
    const value = await this.request<{ revision?: unknown }>("/health").then(
      (health) => isObject(health) && typeof health.revision === "string" && health.revision.length > 0 && health.revision.length <= 200
        ? revisionHash(health.revision) : null,
      () => null,
    );
    this.serverRevisionRead = { value, at: Date.now() };
    return value;
  }
  /** Counts what this device had to write so that edits made at once can be read together (`settleMerge`, MISS.md R3). */
  private logSettled(fileId: string, { reason }: Settled, during: "write" | "receive"): void {
    logLedgerEvent(path.join(path.dirname(this.directory), "data"), "shared-document-merge-settled", { fileId, during, reason });
  }
  /** Codes and identifiers only (never the material), like every refusal (MISS.md R3, R21). */
  private logRefusal(event: "shared-document-edit-separated" | "shared-document-edits-merged" | "shared-document-edits-held", fileId: string, cause: Pick<EditRefusal, "code" | "status" | "reason"> | undefined, fields: Record<string, unknown>): void {
    logLedgerEvent(path.join(path.dirname(this.directory), "data"), event, {
      fileId,
      ...fields,
      ...(cause ? { code: cause.code, status: cause.status, reason: readRefusalReason(cause.reason) ?? cause.code } : {}),
    });
  }
  /** Neither batching nor retrying a refusal may move a body edit ahead of an ink write. */
  private sendableBody(session: Session) {
    const limit = session.ink?.bodyLimit();
    const outbox = session.journal.outbox();
    const staging = session.stagingInk && outbox.findIndex(item => item.identity.operationId === session.stagingInk);
    const ready = typeof staging === "number" && staging >= 0 ? outbox.slice(0, staging) : outbox;
    return limit === undefined ? ready : ready.slice(0, limit === null ? 0 : ready.findIndex((item) => item.identity.operationId === limit) + 1);
  }
  /** The sendable edits as one update, when that fits in one operation. */
  private mergedOutbox(session: Session): { operationIds: string[]; update: Uint8Array } | undefined {
    const pending = this.sendableBody(session);
    if (pending.length < 2) return undefined;
    const update = mergeOperationUpdates(pending.map((item) => fromBase64(item.update)));
    return update.byteLength > MAX_UPDATE_BYTES ? undefined : { operationIds: pending.map((item) => item.identity.operationId), update };
  }
  /** Sends the unsent edits as one update; returns how many it carried. */
  private async sendMerged(fileId: string, prefix: string): Promise<number> {
    const session = this.require(fileId);
    const merged = this.mergedOutbox(session);
    if (!merged) throw new CollaborationHttpError("PAYLOAD_LIMIT", 413);
    const identity: OperationIdentity = { operationId: mergedOperationId(merged.operationIds), actorId: this.registry.files[fileId].actorId, kind: "manual" };
    let result: { acks: { operationId: string; seq: number }[] };
    try {
      result = await this.ownRequest(fileId, `${prefix}/updates`, {
        protocol: 1,
        epoch: session.journal.binding.epoch,
        operations: [{ ...identity, update: toBase64(merged.update) }],
      });
    } catch (error) {
      if (!isMergeRefusal(error)) throw error;
      await this.sendSettled(fileId, prefix, error, identity, merged.update, merged.operationIds);
      return merged.operationIds.length;
    }
    validateAcknowledgements(result, [identity.operationId]);
    // The server holds every merged edit now; a crash before the last acknowledgement resends the
    // rest, which the server accepts again as nothing.
    session.ink?.applyBody(merged.update);
    for (const id of merged.operationIds) {
      await session.ink?.bodyAccepted(id);
      await session.journal.acknowledge(id);
      this.traced("ack", fileId, id);
    }
    return merged.operationIds.length;
  }
  /**
   * Creates the document on the server from its initial state, repairing a refusal for its images as
   * `sendOutbox` does. When edits made since fix the refused images, the document starts from the
   * current state instead (those edits are then contained, and the server accepts them again as
   * nothing). A refused initialization leaves no receipt, so the same operation id can carry it.
   */
  private async initializeRemote(fileId: string, prefix: string, initialFile: string, initialState: string): Promise<void> {
    const session = this.require(fileId);
    const entry = this.registry.files[fileId];
    this.assertNotAwaitingRecovery(session);
    let state = initialState;
    let repaired = false;
    let merged = false;
    for (;;) {
      try {
        await this.ownRequest(fileId, `${prefix}/initialize`, { operationId: entry.operationId, state });
        session.recovery = undefined;
        session.unresolvedAssets = undefined;
        return;
      } catch (error) {
        if (!isAssetRefusal(error)) throw error;
        if (!repaired) {
          repaired = true;
          const updates = [fromBase64(state, MAX_DOCUMENT_BYTES), ...session.journal.outbox().map((item) => fromBase64(item.update))];
          if (await this.repairAssets(fileId, error, updates)) continue;
        }
        if (!merged && session.journal.pendingCount()) {
          merged = true;
          state = toBase64(session.journal.document.snapshot());
          await durableWrite(initialFile, state);
          this.logAssetRepair(fileId, { mergedInitialization: 1 });
          continue;
        }
        session.recovery = { key: this.recoveryKey(session), images: this.recoveryImages(session, error) };
        throw error;
      }
    }
  }
  /**
   * Sends the images the refused content needs, whatever this device's "uploaded" mark says: the ones
   * the server names (newer servers) and every image the content writes (all servers). An image the
   * content writes but this document never had is taken from where this device keeps it for another
   * shared document of this account (pasted from there). Returns whether anything was sent.
   */
  private async repairAssets(fileId: string, refusal: CollaborationHttpError, content: Uint8Array[]): Promise<boolean> {
    const session = this.require(fileId);
    const sharedId = session.journal.binding.sharedDocumentId;
    const written = updateAssetReferences(content);
    const named = new Set(refusal.details.missingAssetIds ?? []);
    const counts = { resent: 0, adopted: 0, downloaded: 0, unresolved: 0 };
    // Older servers return no ids. Include images already in the current document too:
    // an acknowledged image may have disappeared remotely since its upload (#255).
    const current = named.size === 0
      ? documentImageReferences(session.journal.document.project()).flatMap((image) => image.assetId ? [image.assetId] : [])
      : [];
    for (const assetId of new Set([...named, ...written, ...current])) {
      if (session.refusedAssets?.has(assetId) || session.unresolvedAssets?.has(assetId)) continue;
      const own: string | undefined = session.assets[assetId] ?? await this.cachedAsset(sharedId, assetId).catch(() => undefined);
      let source: string | undefined = own ?? (written.has(assetId) ? await this.foreignAssetSource(sharedId, assetId) : undefined);
      if (source !== undefined) {
        if (await this.resendAsset(fileId, assetId, source)) counts[own === undefined ? "adopted" : "resent"]++;
        continue;
      }
      // Not on this device. An older server does not name what is missing, so ask for the image.
      if (!named.has(assetId)) {
        try {
          await this.asset(fileId, assetId);
          counts.downloaded++;
          continue;
        } catch (error) {
          if (!(error instanceof CollaborationHttpError && error.status === 404)) throw error;
        }
      }
      // A copy made from another shared document before #250 kept that document's references.
      source = written.has(assetId) ? await this.downloadForeignAsset(sharedId, assetId) : undefined;
      if (source !== undefined) {
        if (await this.resendAsset(fileId, assetId, source)) counts.adopted++;
        continue;
      }
      (session.unresolvedAssets ??= new Set()).add(assetId);
      counts.unresolved++;
    }
    this.logAssetRepair(fileId, counts);
    return counts.resent + counts.adopted > 0;
  }
  /** Sends one image again and keeps it as uploaded. False when the server will not store it. */
  private async resendAsset(fileId: string, assetId: string, source: string): Promise<boolean> {
    const session = this.require(fileId);
    const sharedId = session.journal.binding.sharedDocumentId;
    try {
      const image = parseSharedImage(source);
      await this.requestRaw(`/documents/${sharedId}/assets/${assetId}`, {
        method: "PUT",
        headers: { "Content-Type": image.type },
        body: image.bytes,
      });
    } catch (error) {
      if (!isAssetUploadRefusal(error) && !(error instanceof Error && error.message === "INVALID_ASSET")) throw error;
      (session.refusedAssets ??= new Set()).add(assetId);
      return false;
    }
    const folder = path.join(this.directory, "assets", sharedId);
    await fs.mkdir(folder, { recursive: true, mode: 0o700 });
    await durableWrite(path.join(folder, `${assetId}.json`), JSON.stringify({ source, uploaded: true }));
    session.assets[assetId] = source;
    session.unsentAssets?.delete(assetId);
    (session.confirmedAssets ??= new Set()).add(assetId);
    this.emit({ type: "asset-ready", fileId, assetId });
    return true;
  }
  /** The image as this device keeps it for another shared document of this account. */
  private async foreignAssetSource(sharedId: string, assetId: string): Promise<string | undefined> {
    if (!STORAGE_SOURCE.test(`sigma-doc-storage://${assetId}`)) return undefined;
    const actor = this.actorId();
    const others = new Set(Object.values(this.registry.files)
      .filter((entry) => entry.actorId === actor && entry.sharedDocumentId !== sharedId)
      .map((entry) => entry.sharedDocumentId));
    for (const session of this.sessions.values())
      if (others.has(session.journal.binding.sharedDocumentId) && session.assets[assetId]) return session.assets[assetId];
    for (const other of others) {
      const source = await this.cachedAsset(other, assetId).catch(() => undefined);
      if (source !== undefined) return source;
    }
    return undefined;
  }
  /**
   * The image downloaded from the account's other shared document that refers to it — the document it
   * was copied or pasted from, whose image this device never downloaded. Only the repair of refused
   * content asks, once per image until the user retries.
   */
  private async downloadForeignAsset(sharedId: string, assetId: string): Promise<string | undefined> {
    if (!STORAGE_SOURCE.test(`sigma-doc-storage://${assetId}`)) return undefined;
    const actor = this.actorId();
    const reference = `sigma-doc-storage://${assetId}`;
    for (const [otherFileId, entry] of Object.entries(this.registry.files)) {
      if (entry.actorId !== actor || entry.sharedDocumentId === sharedId) continue;
      const open = this.sessions.get(otherFileId);
      const document = open ? open.journal.document.project()
        : this.dormant.has(otherFileId) ? await this.readDormant(otherFileId).catch(() => undefined) : undefined;
      if (!document || !JSON.stringify(document).includes(reference)) continue;
      try {
        const response = await this.requestRaw(`/documents/${entry.sharedDocumentId}/assets/${assetId}`);
        return sharedImageSource(response.headers.get("Content-Type"), await readResponseBytes(response, MAX_ASSET_BYTES));
      } catch (error) {
        if (!(error instanceof CollaborationHttpError && [403, 404, 410].includes(error.status)) && !(error instanceof Error && error.message === "INVALID_ASSET")) throw error;
      }
    }
    return undefined;
  }
  /**
   * Images an edit writes that this document has never had, copied from another shared document of
   * this account where this device keeps them (an image pasted from there). They are sent before the
   * edit like any new image; otherwise the server refuses the edit (#251).
   */
  private async adoptForeignAssets(fileId: string, assetIds: Set<string>): Promise<void> {
    const session = this.require(fileId);
    const sharedId = session.journal.binding.sharedDocumentId;
    for (const assetId of assetIds) {
      if (session.assets[assetId] || await fs.access(path.join(this.directory, "assets", sharedId, `${assetId}.json`)).then(() => true, () => false)) continue;
      // Usually an image of this document that is not downloaded yet.
      const source = await this.foreignAssetSource(sharedId, assetId);
      if (source === undefined) continue;
      await this.accessAsset(fileId, assetId, source).catch(() => {
        /* The refusal of the edit repairs or reports it instead. */
      });
    }
  }
  /** The images in the document that keep the unsent edits from being sent, with their names. */
  private recoveryImages(session: Session, refusal: CollaborationHttpError): SyncRecoveryImage[] {
    const images = new Map<string, SyncRecoveryImage>();
    for (const reference of documentImageReferences(session.journal.document.project())) {
      if (!reference.assetId) {
        // The server's document holds no such reference: it comes from these edits.
        if (!images.has(reference.ownerId))
          images.set(reference.ownerId, { assetId: reference.ownerId, name: reference.name, reason: "invalid-reference" });
        continue;
      }
      const reason = session.refusedAssets?.has(reference.assetId) ? "refused"
        : session.unresolvedAssets?.has(reference.assetId) ? "missing" : undefined;
      if (reason && !images.has(reference.assetId))
        images.set(reference.assetId, { assetId: reference.assetId, name: reference.name, reason });
    }
    if (!images.size)
      for (const assetId of refusal.details.missingAssetIds ?? [])
        images.set(assetId, { assetId, name: null, reason: session.refusedAssets?.has(assetId) ? "refused" : "missing" });
    return [...images.values()].slice(0, 100);
  }
  /** Repairs are counted (MISS.md R3): in a normal sync every count is 0 and nothing is logged. */
  private logAssetRepair(fileId: string, counts: Record<string, number>): void {
    if (Object.values(counts).some((count) => count > 0))
      logLedgerEvent(path.join(path.dirname(this.directory), "data"), "shared-asset-repair", { fileId, ...counts });
  }
  private require(fileId: string): Session {
    const session = this.sessions.get(fileId);
    if (!session) throw new Error("SHARED_SESSION_REQUIRED");
    return session;
  }
  private serial<T>(session: Session, run: () => Promise<T>): Promise<T> {
    const result = session.tail.then(run);
    session.tail = result.catch(() => {});
    return result;
  }
  private status(fileId: string, status: SaveState): void {
    const session = this.require(fileId);
    session.status = session.failed ? "save-error" : session.outdated && status !== "permission-error" ? "epoch-error" : status;
    if (status === "permission-error") this.invalidateCachedVersions(fileId);
    this.emit({
      type: "status",
      fileId,
      status: session.status,
      role: session.role,
      detail: this.syncDetail(session),
    });
  }
  /**
   * Changes the registry: `change` edits a copy, the copy is written to disk, and memory takes it only
   * once it is there. Memory never names a record the disk does not: a later write would put it there
   * (review of #574: after a failed write, the next one retired a record still in use). When writing
   * fails, nothing changes and the caller gets the error. Changes are made one at a time, each on what
   * the previous one left, so `change` reads the draft, not what it saw before.
   */
  private commitRegistry(change: (draft: RegistryDraft) => void): Promise<void> {
    const next = this.registryTail.then(async () => {
      const draft: RegistryDraft = { ...this.registry, files: { ...this.registry.files } };
      change(draft);
      const file = path.join(this.directory, "registry.json");
      let renamed = false;
      try {
        await durableWrite(file, JSON.stringify(draft), () => { renamed = true; });
      } catch (error) {
        // Writing can fail once the new registry is in place (the folder's sync after the rename). Put
        // back the one memory holds, so the disk names the records memory does.
        if (renamed) await durableWrite(file, JSON.stringify(this.registry)).catch(() => this.stopWritesOnUnsureRecords(draft));
        throw error;
      }
      this.registry = frozenRegistry(draft);
    });
    this.registryTail = next.catch(() => {});
    return next;
  }
  /**
   * The disk may name `draft` while memory does not, and it could not be put back. A record that either one
   * retires or leaves takes no more edits, so none is made only into a record the next start does not
   * open: they wait in the window, which says the material could not be saved.
   */
  private stopWritesOnUnsureRecords(draft: RegistryDraft): void {
    const retired = new Set(this.registry.retiredJournals ?? []);
    const retiring = new Set((draft.retiredJournals ?? []).filter((journal) => !retired.has(journal)));
    for (const [fileId, session] of this.sessions) {
      const entry = this.registry.files[fileId];
      const next = draft.files[fileId];
      const kept = entry === next || (entry !== undefined && next !== undefined && sameRecord(next, entry));
      if (kept && !retiring.has(path.basename(session.journal.directory))) continue;
      session.failed = true;
      this.status(fileId, "save-error");
    }
  }
  /** Changes a file's entry while it still names the record `entry` names (otherwise there is nothing to change). */
  private changeEntry(fileId: string, entry: RegistryEntry, change: Partial<Pick<RegistryEntry, "role" | "initialized">>): Promise<void> {
    return this.commitRegistry((draft) => {
      const current = draft.files[fileId];
      if (current && sameRecord(current, entry)) draft.files[fileId] = { ...current, ...change };
    });
  }
  /**
   * For work with waits in it. What this returns throws once the account signed out or another one signed in, also when
   * the first is back by then: asked after a wait, it keeps the work from going on with other credentials.
   */
  accountCheck(actorId: string | null = this.actorId()): () => void {
    const signedIn = this.auth?.accountSignal();
    return () => { if (signedIn?.aborted || actorId !== this.actorId()) throw new Error("ACCOUNT_CHANGED"); };
  }
  /** `check` throws when the request is not to go out any more. It is asked last, after every wait. */
  private async requestRaw(
    route: string,
    options: RequestInit = {},
    check: () => void = () => {},
  ): Promise<Response> {
    if (!this.auth) throw new Error("COLLABORATION_NOT_CONFIGURED");
    const actor = this.auth.user()?.id;
    const accountSignal = this.auth.accountSignal();
    const authorization = await this.auth.authorization();
    if (accountSignal.aborted || actor !== this.auth.user()?.id) throw new Error("ACCOUNT_CHANGED");
    check();
    const headers = new Headers(options.headers);
    headers.set("Authorization", authorization);
    const response = await fetch(new URL(route, this.auth.config.apiUrl), {
      ...options, headers,
      signal: AbortSignal.any([AbortSignal.timeout(20_000), accountSignal, this.lifetime.signal, ...(options.signal ? [options.signal] : [])]),
      redirect: "error",
    }).catch(error => {
      if (accountSignal.aborted) throw new Error("ACCOUNT_CHANGED");
      if (this.lifetime.signal.aborted || options.signal?.aborted) throw error;
      return transportFailure(error);
    });
    if (accountSignal.aborted || actor !== this.auth.user()?.id) {
      await response.body?.cancel();
      throw new Error("ACCOUNT_CHANGED");
    }
    if (!response.ok) throw await responseError(response, route);
    return response;
  }
  async listAgentTokens() {
    return readAgentTokenList(await this.request("/agent-tokens"));
  }
  async createAgentToken(input: CreateAgentToken) {
    const value = await this.request("/agent-tokens", input).catch((error: unknown) => {
      // JSON.parse may include part of a malformed response (and its secret) in the message.
      if (error instanceof SyntaxError) throw new Error("INVALID_AGENT_TOKEN_RESPONSE");
      throw error;
    });
    return readAgentTokenCreation(value);
  }
  async revokeAgentToken(id: string) {
    return readAgentTokenRevocation(await this.request(`/agent-tokens/${encodeURIComponent(id)}/revoke`, {}), id);
  }
  async revokeAllAgentTokens() {
    return readAgentTokenRevocations(await this.request("/agent-tokens/revoke-all", {}));
  }
  /** Sends an account request with this account's own sign-in. Every answer, refusals included, goes back to the caller. */
  private readonly accountTransport: AccountDeletionTransport = async ({ method, route, body }) => {
    if (!this.auth) throw new Error("COLLABORATION_NOT_CONFIGURED");
    const actor = this.auth.user()?.id;
    const accountSignal = this.auth.accountSignal();
    const authorization = await this.auth.authorization();
    if (accountSignal.aborted || actor !== this.auth.user()?.id) throw new Error("ACCOUNT_CHANGED");
    const response = await fetch(new URL(route, this.auth.config.apiUrl), {
      method,
      headers: { Authorization: authorization, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.any([AbortSignal.timeout(60_000), accountSignal, this.lifetime.signal]),
      redirect: "error",
    });
    return readAccountDeletionFetchResponse(response);
  };
  async previewAccountDeletion(): Promise<AccountDeletionPreviewResult> {
    const checkAccount = this.accountCheck();
    const result = await previewAccountDeletion(this.accountTransport);
    checkAccount();
    // Deleted already (e.g. from the CLI): this device keeps a sign-in that no longer works.
    if (result.state === "deleted") await this.signOut();
    return result;
  }
  /** Deletes the account and, once the server has, signs out and forgets the sign-in on this device. */
  async deleteAccount(consent: AccountDeletionConsent): Promise<AccountDeletionResult> {
    const checkAccount = this.accountCheck();
    const result = await deleteAccount(this.accountTransport, consent);
    checkAccount();
    if (result.state === "deleted") await this.signOut();
    return result;
  }
  async request<T>(route: string, body?: unknown, check?: () => void): Promise<T> {
    const actor = this.auth?.user()?.id;
    const accountSignal = this.auth?.accountSignal();
    const response = await this.requestRaw(
      route,
      body === undefined
        ? {}
        : {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          },
      check,
    );
    const value = await readResponseJson<T>(response, Math.ceil(MAX_DOCUMENT_BYTES * 4 / 3) + 1024 * 1024, error => {
      if (this.lifetime.signal.aborted) throw error;
      return transportFailure(error);
    }).catch(error => {
      if (accountSignal?.aborted) throw new Error("ACCOUNT_CHANGED");
      throw error;
    });
    if (accountSignal?.aborted || actor !== this.auth?.user()?.id) throw new Error("ACCOUNT_CHANGED");
    return value;
  }
  /** A material's body, title included, goes with the credentials of its own account only. */
  private ownRequest<T>(fileId: string, route: string, body: unknown): Promise<T> {
    const owner = this.registry.files[fileId]?.actorId;
    return this.request<T>(route, body, () => { if (owner !== this.actorId()) throw new Error("ACCOUNT_CHANGED"); });
  }
  async close(): Promise<void> {
    this.lifetime.abort();
    this.auth?.cancelSignIn();
    if (this.retry) clearInterval(this.retry);
    for (const session of [...this.sessions.values()]) {
      session.inputPause?.settle(new Error("APP_CLOSED"));
      await session.opening?.catch(() => {});
    }
    for (const session of this.sessions.values()) {
      session.socket?.close();
      await session.syncing?.catch(() => {});
      await session.tail;
      await session.journal.compact();
    }
    await this.versionCacheInvalidations;
  }
}

/** The session that goes on with another record of the file (`replaceSession`). */
function nextSession(previous: Session, journal: SharedDocumentJournal, role: MemberRole): Session {
  return { journal, role, status: "syncing", tail: Promise.resolve(), assets: previous.assets };
}
/** A shared 2.1 material: its ink is synchronized apart from the body (`InkSession`). */
function isSharedNotebook(shared: SharedDocument): boolean {
  return isNotebookVersion(shared.project().version);
}
/**
 * The first shared state of a local document. A document imported from the problem library repeats
 * IDs, which the shared model refuses (`DUPLICATE_ID`), so those are made unique here; every later
 * reader takes the shared projection, IDs included.
 */
function shareableValue(document: unknown): ObjectValue {
  return repairIdsForSharing(JSON.parse(JSON.stringify(document)) as ObjectValue).document;
}
function isPresenceParticipant(value: unknown): value is PresenceParticipant {
  if (!isObject(value) || !isObject(value.profile)) return false;
  const profile = value.profile as unknown as CollaborationProfile;
  return (
    typeof value.clientId === "string" && /^[0-9a-f-]{36}$/i.test(value.clientId) &&
    typeof value.actorId === "string" && /^[0-9a-f-]{36}$/i.test(value.actorId) &&
    ["owner", "admin", "editor", "viewer"].includes(String(value.role)) &&
    profile.actorId === value.actorId &&
    (value.state === null || isObject(value.state))
  );
}

const MAX_VERSION_ASSETS = 500;


/** ロックされた共有教材の取り出しの応答 (`GET recovery`)。2.1 では組の本文と、確定した組が返る。 */
interface RecoverySnapshot {
  state: string;
  revision?: number;
  ink?: { set: (InkSet & { revision: number }) | null; pending: boolean };
}
interface RecoveryChunk { id: string; state: string }

/** 共有の本文に、組どおりのまとまりの線を戻す。手書きの層があるのに組が無い・揃わない・確定待ちのときは止める。 */
function withRecoveredInk(sharedDocumentId: string, body: SharedDocument, snapshot: RecoverySnapshot, chunks: readonly RecoveryChunk[]): ObjectValue {
  const value = body.project();
  const set = snapshot.ink?.set;
  if (!placedChunkIds(value as unknown as SigmaDocument).length && !set?.chunks.length && !snapshot.ink?.pending) return value;
  if (!set || snapshot.ink?.pending) throw new Error("INK_SET_INCOMPLETE");
  const units = chunks.map((chunk) => {
    const room = new SharedDocument(fromBase64(chunk.state, MAX_UPDATE_BYTES));
    try {
      if (room.identity().sharedDocumentId !== inkChunkSharedId(sharedDocumentId, chunk.id)) throw new Error("PROTOCOL_ERROR");
      return room.project() as unknown as SharedInkChunk;
    } finally { room.destroy(); }
  });
  return joinInkFromSharing(value as unknown as SigmaDocument, units, set, sharedTextPositions(body)) as unknown as ObjectValue;
}
