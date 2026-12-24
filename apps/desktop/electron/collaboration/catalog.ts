import { normalizeNewFileName, splitFileName } from "@/lib/file-name";
import { availableDocumentTitle } from "@/lib/library-ledger";
import { retryDelay } from "./transport";
import { notebookSharingEnabled } from "../../src/features/collaboration/client/notebook-start";
import { assertShareable } from "./shareable";
import { validateCatalogDelta } from "./response-validation";
import { normalizeWorkspaceLayout } from "@/lib/workspace-tab-groups";
import { createCurrentLocaleTranslator } from "@/lib/i18n";
import { shell } from "electron";
import { randomUUID } from "node:crypto";
import type { SigmaDocument } from "@/features/document";
import type { CatalogDelta, CatalogNode, CatalogNodeId, HierarchyShareOperation, ServerCollaborationCapabilities, SharedTargetRef } from "@/features/collaboration/model/catalog";
import type { AgentTokenTarget } from "@/features/collaboration/model/agent-tokens";
import type { MemberRole } from "@/features/collaboration/model/protocol";
import { LISTED_TIME_RESOLUTION_MS } from "@/features/collaboration/model/sync-protocol";
import type { CatalogSharingDetails, LibrarySharingTarget, LocalSharingTarget, SharedCatalogStatus } from "@/lib/runtime/shared-catalog";
import { SHARED_ITEMS_WORKSPACE_ID } from "@/lib/runtime/shared-catalog";
import { createBlankDocument } from "@/lib/blank-document";
import type { WorkspaceOverview } from "@/lib/runtime/types";
import type { LibraryAuthority, LocalSigmaDocStore, LocalWorkspaceOverviewResult } from "../local-sigma-doc-store";
import { SharedTitles, type TitleChange, type TitleDelivery } from "./shared-titles";
import { CatalogCache, localTargetKey, type PendingHierarchyShare, type ShareSourceItem, type PendingCatalogCreate } from "./catalog-cache";

/** Entitlements change on billing events, not every five seconds; polls reuse them briefly. */
const CAPABILITIES_TTL_MS = 30_000;
/** Documents uploaded at once while sharing a folder or workspace. */
const SHARE_CONCURRENCY = 4;

/** Runs `run` over `items` with bounded concurrency; in-flight work settles before the first failure is rethrown. */
async function forEachLimit<T>(items: readonly T[], limit: number, run: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  let failure: { error: unknown } | undefined;
  const worker = async () => {
    while (!failure && next < items.length) {
      try { await run(items[next++]); } catch (error) { failure ??= { error }; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  if (failure) throw failure.error;
}

export interface CatalogSessionsPort {
  actorId(): string | null;
  /** What to ask after a wait: it throws once `actorId`, or whoever is signed in now, signed out or another account signed in. */
  accountCheck(actorId?: string): () => void;
  /** `check` throws when the request is not to go out any more. It is asked right before that. */
  request<T>(route: string, body?: unknown, check?: () => void): Promise<T>;
  bindings(): { fileId: string; sharedDocumentId: string; actorId: string; docId?: string }[];
  has(fileId: string): boolean;
  open(fileId: string, sharedDocumentId: string): Promise<SigmaDocument>;
  /** Opens the document and returns it with its images inlined, for a copy that must not refer to this document's images. */
  export(fileId: string, sharedDocumentId: string): Promise<SigmaDocument>;
  preview?(fileId: string, sharedDocumentId: string, options?: { assets?: boolean }): Promise<SigmaDocument>;
  initialize(fileId: string, sharedDocumentId: string, operationId: string, document: SigmaDocument, staged?: boolean): Promise<void>;
  activate(fileIds: string[]): Promise<void>;
  start(fileId: string, document: SigmaDocument): Promise<unknown>;
  flush(fileId: string): Promise<void>;
  /** The title the journal has, and the name it goes by in a list. */
  title(fileId: string): Promise<{ title: string; name: string }>;
  /** Writes `to` over the title `from` in the journal. False, and nothing written, when the title is another by now. `check` as for `request`. */
  retitle(fileId: string, from: string, to: string, check: () => void): Promise<boolean>;
  /** Called when this device gave a material another title, before that edit is answered. `retitle` is not one. */
  onTitleChange(listener: (fileId: string, change: TitleChange) => Promise<void>): void;
  /** Called when a material's content changed: an edit of this device, or one received while it was open. `at` in ms. */
  onContentChange?(listener: (fileId: string, actorId: string, at: number) => void): void;
  retainLocal(fileId: string): Promise<void>;
  recoverLocked(): Promise<{ saved: number; failed: number }>;
  restrict(allowed: Map<string, MemberRole>): void;
}
/** Whether a node the cache has is one the account can use now. */
const isListed = (node: CatalogNode | undefined) => node?.state === "active" || node?.state === "initializing";
/**
 * What this app has of one account's catalog. It stays when the account leaves: a title written or sent by then still
 * finds its record, for when the account is back.
 */
interface AccountCatalog {
  cache: CatalogCache;
  /** The titles the server's catalog does not have yet. */
  titles: SharedTitles;
  /** Title changes of materials the catalog does not list yet (being shared), by shared document. */
  unlistedTitles: Map<string, TitleChange>;
}
/** Metadata authority. Document journals/assets are owned by CollaborationSessions. */
export class DesktopSharedCatalog {
  private readonly accounts = new Map<string, Promise<AccountCatalog>>();
  /** That of the account signed in, once read. */
  private loaded?: AccountCatalog;
  private get cache(): CatalogCache | undefined { return this.loaded?.cache; }
  private generation = 0;
  private actor: string | null = null;
  private refreshTail: Promise<unknown> = Promise.resolve();
  private refreshPending?: Promise<SharedCatalogStatus>;
  private operationTail: Promise<unknown> = Promise.resolve();
  /** 「開いている教材」の記録の読み書きの待ち行列。`inRecordOrder` だけが使う。 */
  private workspaceRecordTail: Promise<unknown> = Promise.resolve();
  /** 読み込み中のアカウントのキャッシュ。同じアカウントを並べて求めても、この 1 つを待つ。 */
  private accountLoad?: { actor: string; generation: number; done: Promise<void> };
  /** The title fields being typed in: one entry for each visit to a field, by its id. */
  private readonly titleFields = new Map<string, { window: number; fileId: string }>();
  private visible = false;
  private visibilityGeneration = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private pollDelay = 5000;
  private pollFailures = 0;
  private capabilities?: { value: ServerCollaborationCapabilities; at: number };
  private lastEmitted = "";
  /** Moves when a material's listed updated time moves by this device's record (`contentChanged`), so windows list it again. */
  private contentRevision = 0;
  private publish(): void {
    const status = this.currentStatus();
    const value = JSON.stringify(status);
    if (value === this.lastEmitted) return;
    this.lastEmitted = value;
    this.emit(status);
  }
  private currentStatus(): SharedCatalogStatus {
    if (!this.loaded) return { ...this.current };
    const { cache, titles } = this.loaded;
    // A material out of reach keeps its record, and shows it once it is listed again.
    const unsharedTitles = titles.list().filter(({ nodeId }) => isListed(cache.data.nodes[nodeId]));
    return { ...this.current, ...(unsharedTitles.length ? { unsharedTitles } : {}), ...(this.contentRevision ? { contentRevision: this.contentRevision } : {}) };
  }
  private current: SharedCatalogStatus = { state: "signed-out", actorId: null, revision: 0 };
  constructor(private readonly directory: string, private readonly local: LocalSigmaDocStore, private readonly sessions: CatalogSessionsPort, private readonly emit: (status: SharedCatalogStatus) => void) {
    sessions.onTitleChange((fileId, change) => this.titleChanged(fileId, change));
    sessions.onContentChange?.((fileId, actorId, at) => void this.contentChanged(fileId, actorId, at).catch(error => console.error("[collaboration] content time not recorded", error)));
  }
  private accountCatalog(actorId: string): Promise<AccountCatalog> {
    const known = this.accounts.get(actorId);
    if (known) return known;
    const read = CatalogCache.open(this.directory, actorId).then(cache => ({ cache, titles: this.titlesOf(cache), unlistedTitles: new Map<string, TitleChange>() }));
    this.accounts.set(actorId, read);
    // Read again by the next one to ask.
    read.catch(() => this.accounts.delete(actorId));
    return read;
  }
  private async account(): Promise<void> {
    const actor = this.sessions.actorId();
    if (actor === this.actor) {
      if (this.cache || !actor) return;
      // 同じアカウントのキャッシュを読み込んでいる最中なら、その読み込みを待つ。読み直すと先の読み込みが
      // 捨てられ、それを待っていた側は「キャッシュなし」(サインアウト中) と取り違える。
      const loading = this.accountLoad;
      if (loading?.actor === actor && loading.generation === this.generation) return loading.done;
    }
    this.actor = actor;
    this.refreshPending = undefined;
    this.capabilities = undefined;
    this.pollDelay = 5000;
    this.pollFailures = 0;
    const generation = ++this.generation;
    this.loaded = undefined;
    this.accountLoad = undefined;
    this.current = { state: actor ? "loading" : "signed-out", actorId: actor, revision: 0 };
    this.publish();
    if (actor) {
      const done: Promise<void> = this.accountCatalog(actor).then(loaded => {
        if (generation !== this.generation || actor !== this.sessions.actorId()) return;
        loaded.titles.open();
        this.loaded = loaded;
        this.current = { ...this.current, revision: loaded.cache.data.revision };
      }).finally(() => { if (this.accountLoad?.done === done) this.accountLoad = undefined; });
      this.accountLoad = { actor, generation, done };
      await done;
    }
  }
  async billing(action: "checkout" | "portal"): Promise<void> {
    const result = await this.sessions.request<{ url: string }>(`/billing/${action}`, {});
    const url = new URL(result.url);
    if (url.protocol !== "https:" || !["checkout.stripe.com", "billing.stripe.com"].includes(url.hostname) || url.username || url.password) throw new Error("INVALID_BILLING_URL");
    this.capabilities = undefined;
    await shell.openExternal(url.href);
  }
  async lockedDocumentCount(): Promise<number> {
    const actor = this.sessions.actorId();
    if (!actor) return 0;
    const documents = await this.sessions.request<{ id: string }[]>("/billing/locked");
    if (actor !== this.sessions.actorId()) throw new Error("ACCOUNT_CHANGED");
    return documents.length;
  }
  async recoverLocked(): Promise<{ saved: number; failed: number }> {
    const result = await this.sessions.recoverLocked();
    await this.refresh({ force: true });
    return result;
  }
  async status(): Promise<SharedCatalogStatus> { await this.account(); return this.currentStatus(); }
  async setVisible(visible: boolean): Promise<void> {
    const generation = ++this.visibilityGeneration;
    this.visible = visible;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    if (visible) {
      this.pollDelay = 5000;
      await this.refresh();
      if (!this.visible || generation !== this.visibilityGeneration) return;
      this.schedulePoll(generation);
    }
  }
  private schedulePoll(generation: number): void {
    this.timer = setTimeout(() => {
      if (!this.visible || generation !== this.visibilityGeneration) return;
      void this.refresh().catch(() => {}).finally(() => {
        if (this.visible && generation === this.visibilityGeneration) this.schedulePoll(generation);
      });
    }, Math.min(this.pollDelay, 2_147_483_647));
    this.timer.unref();
  }
  /** `force` bypasses the short-lived capability cache (explicit refresh, or after a change that can alter entitlements). */
  async refresh(options: { force?: boolean } = {}): Promise<SharedCatalogStatus> {
    await this.account();
    if (!this.cache) return this.status();
    if (this.refreshPending && !options.force) return this.refreshPending;
    const run = this.refreshTail.then(() => this.refreshNow(options.force));
    this.refreshTail = run.catch(() => {});
    this.refreshPending = run;
    try { return await run; } finally { if (this.refreshPending === run) this.refreshPending = undefined; }
  }
  private serverCapabilities(force: boolean): Promise<ServerCollaborationCapabilities> {
    const cached = this.capabilities;
    if (!force && cached && Date.now() - cached.at < CAPABILITIES_TTL_MS) return Promise.resolve(cached.value);
    const generation = this.generation;
    return this.sessions.request<ServerCollaborationCapabilities>("/catalog/capabilities").then(value => {
      if (generation === this.generation) this.capabilities = { value, at: Date.now() };
      return value;
    });
  }
  private async refreshNow(force = false): Promise<SharedCatalogStatus> {
    await this.account();
    if (!this.loaded) return this.status();
    const { cache, titles, unlistedTitles } = this.loaded;
    const generation = this.generation;
    try {
      const previousRevision = cache.data.revision;
      const known = Object.keys(cache.data.nodes);
      // Capabilities, every delta batch and the local library snapshot are independent
      // reads, so one refresh costs one network round trip instead of one per request.
      // All delta batches share the old cursor; publish only when the complete set arrived.
      const batches: string[][] = [];
      for (let i = 0; i < Math.max(known.length, 1); i += 5000) batches.push(known.slice(i, i + 5000));
      const [capabilities, deltas, localOverview] = await Promise.all([
        this.serverCapabilities(force),
        Promise.all(batches.map(knownIds => this.sessions.request<CatalogDelta>("/catalog/delta", { since: cache.data.revision, knownIds }))),
        this.local.getLocalLibrarySnapshot(),
      ]);
      if (generation !== this.generation || cache.data.actorId !== this.sessions.actorId()) { await this.account(); return this.status(); }
      // A malformed later batch must not partially mutate or persist the cache.
      for (const delta of deltas) validateCatalogDelta(delta);
      for (const delta of deltas) cache.apply(delta);
      const localFiles = new Map(localOverview.files.map(f => [f.fileId, f]));
      const nodeByDocument = new Map<string, CatalogNode>();
      for (const node of Object.values(cache.data.nodes)) if (node.sharedDocumentId) nodeByDocument.set(node.sharedDocumentId, node);
      for (const binding of this.sessions.bindings()) {
        if (binding.actorId !== cache.data.actorId) continue;
        const node = nodeByDocument.get(binding.sharedDocumentId);
        if (!node) continue;
        const prior = cache.data.mappings[node.id];
        const localFile = localFiles.get(binding.fileId);
        cache.data.mappings[node.id] = { ...prior, nodeId: node.id, local: { kind: "document", fileId: binding.fileId }, bodyCached: true, docId: binding.docId, ...(node.ownerId === cache.data.actorId && localFile && !prior?.workspaceId ? { workspaceId: localFile.workspaceId, folderId: localFile.folderId } : {}) };
      }
      cache.ensureOwnerLocations(localOverview);
      for (const [sharedDocumentId, change] of unlistedTitles) {
        const node = nodeByDocument.get(sharedDocumentId);
        if (!node) continue;
        unlistedTitles.delete(sharedDocumentId);
        void titles.change(node.id, change);
      }
      await titles.reconcile();
      await cache.save();
      if (generation !== this.generation || cache.data.actorId !== this.sessions.actorId()) { await this.account(); return this.status(); }
      const allowed = new Map(Object.values(cache.data.nodes).filter(n => n.sharedDocumentId && isListed(n)).map(n => [n.sharedDocumentId!, n.role]));
      for (const op of Object.values(cache.data.operations)) if (!op.complete) for (const item of op.items) if (item.sharedDocumentId) allowed.set(item.sharedDocumentId as import("@/features/collaboration/model/catalog").SharedDocumentId, "owner");
      for (const intent of Object.values(cache.data.creates)) if (!intent.complete && intent.sharedDocumentId) allowed.set(intent.sharedDocumentId as import("@/features/collaboration/model/catalog").SharedDocumentId, "editor");
      this.sessions.restrict(allowed);
      this.pollDelay = force || cache.data.revision !== previousRevision || this.pollFailures ? 5000 : Math.min(30_000, this.pollDelay * 2);
      this.pollFailures = 0;
      this.current = { state: "ready", actorId: cache.data.actorId, revision: cache.data.revision, capabilities };
    } catch (error) {
      if (generation !== this.generation || cache.data.actorId !== this.sessions.actorId()) { await this.account(); return this.status(); }
      this.pollDelay = retryDelay(++this.pollFailures, error);
      this.current = { ...this.current, state: "offline", error: error instanceof Error ? error.message : String(error) };
    }
    this.publish();
    return this.currentStatus();
  }
  private async online(force = false): Promise<CatalogCache> {
    await this.refresh({ force });
    if (!this.cache || !this.actor) throw new Error("AUTH_REQUIRED");
    if (this.current.state !== "ready") throw new Error("CATALOG_OFFLINE");
    return this.cache;
  }
  private checkAccount(cache: CatalogCache): void {
    if (cache !== this.cache || cache.data.actorId !== this.sessions.actorId()) throw new Error("ACCOUNT_CHANGED");
  }
  async listAgentTokenTargets(actorId: string): Promise<AgentTokenTarget[]> {
    const cache = await this.online();
    this.checkAccount(cache);
    if (cache.data.actorId !== actorId) throw new Error("ACCOUNT_CHANGED");
    return Object.values(cache.data.nodes)
      .filter(node => node.state === "active" && node.capabilities.read)
      .map(({ id, name, kind, parentId }) => ({ id, name, kind, parentId }));
  }
  /** `fresh`: `run` sees the catalog as it is after every earlier request, not the answer to a poll already under way. */
  private async mutate<T>(run: (cache: CatalogCache) => Promise<T>, fresh = false): Promise<T> {
    const actor = this.sessions.actorId();
    const next = this.operationTail.then(async () => {
      if (actor !== this.sessions.actorId()) throw new Error("ACCOUNT_CHANGED");
      const cache = await this.online(fresh);
      const result = await run(cache);
      this.checkAccount(cache);
      await this.refresh({ force: true });
      return result;
    });
    this.operationTail = next.catch(() => {});
    return next;
  }
  private find(id: string, kind?: CatalogNode["kind"]): CatalogNode | undefined {
    return this.cache && Object.values(this.cache.data.nodes).find(n => (!kind || n.kind === kind) && this.cache!.navigationId(n) === id);
  }
  private locateShared(target: SharedTargetRef, cache = this.cache): CatalogNode | undefined {
    const node = cache?.data.nodes[target.catalogNodeId];
    return node && node.kind === target.kind && node.state === "active" && (!target.sharedDocumentId || target.sharedDocumentId === node.sharedDocumentId) ? node : undefined;
  }
  private requireTarget(target: SharedTargetRef, cache = this.cache): CatalogNode {
    const node = this.locateShared(target, cache);
    if (!node) throw new Error("TARGET_UNAVAILABLE");
    return node;
  }
  private async rawOverview(workspaceId?: string | null): Promise<WorkspaceOverview> {
    const overview = await this.local.getLocalLibrarySnapshot();
    return { ...overview, activeWorkspaceId: workspaceId && overview.workspaces.some(w => w.id === workspaceId) ? workspaceId : overview.activeWorkspaceId };
  }

  async overview(workspaceId?: string | null): Promise<LocalWorkspaceOverviewResult> {
    await this.account();
    // One metadata read handles selection and projection. Previously this parsed the
    // entire ledger three times and built every workspace's file list repeatedly.
    const local = await this.local.getLocalLibrarySnapshot(workspaceId);
    const hidden = new Set(this.sessions.bindings().map(b => b.fileId));
    const overview = this.cache ? this.cache.project(local, workspaceId, hidden) : { ...local, files: local.files.filter(f => f.workspaceId === local.activeWorkspaceId && !hidden.has(f.fileId)), folders: local.folders.filter(f => f.workspaceId === local.activeWorkspaceId) };
    return { state: "ready", overview: { ...overview, catalog: await this.status() } } as LocalWorkspaceOverviewResult;
  }
  private searchOverviewRunning: { generation: number; overview: Promise<WorkspaceOverview> } | null = null;
  private libraryGeneration = 0;
  /** 教材・フォルダ・ワークスペースが変わった。読み込み中の一覧は、これより後の求めには分けない。 */
  noteLibraryChanged(): void {
    this.libraryGeneration += 1;
  }
  /**
   * 全ワークスペースの一覧。台帳を丸ごと読むので、検索欄の題名検索と本文検索が同時に求めたときは
   * 1 回の読み込みを分け合う (読み込みの間は main が止まり、打鍵が画面に届くのも遅れる)。ただし
   * 変更の後に求められたら、変更の前に読み始めた一覧は渡さない (保存したばかりの版を見落とす)。
   */
  searchOverview(): Promise<WorkspaceOverview> {
    const generation = this.libraryGeneration;
    if (this.searchOverviewRunning?.generation !== generation) {
      const running = {
        generation,
        overview: this.readSearchOverview().finally(() => {
          if (this.searchOverviewRunning === running) this.searchOverviewRunning = null;
        }),
      };
      this.searchOverviewRunning = running;
    }
    return this.searchOverviewRunning!.overview;
  }
  private async readSearchOverview(): Promise<WorkspaceOverview> {
    await this.account();
    const local = await this.rawOverview();
    const hidden = new Set(this.sessions.bindings().map(b => b.fileId));
    const overview = this.cache ? this.cache.project(local, undefined, hidden, true)
      : { ...local, files: local.files.filter(f => !hidden.has(f.fileId)) };
    return { ...overview, catalog: await this.status() };
  }
  async openLink(target: SharedTargetRef) {
    await this.refresh();
    const cache = await this.online();
    const node = this.requireTarget(target, cache);
    if (!node.capabilities.read) throw new Error("TARGET_UNAVAILABLE");
    const local = await this.rawOverview();
    this.checkAccount(cache);
    const location = node.kind === "workspace" ? { workspaceId: cache.navigationId(node) } : cache.location(node, local);
    return { target: cache.metadata(node).target, workspaceId: location.workspaceId,
      ...(node.kind === "folder" ? { folderId: cache.navigationId(node) } : {}),
      ...(node.kind === "document" ? { fileId: cache.navigationId(node) } : {}) };
  }
  /**
   * 「開いている教材とタブの並び」の記録の読み書きは、すべてここを通して受け付けた順に 1 つずつ行う。
   * 書き込みは書く前にアカウントと教材一覧を待つので、並べずに行うと後から受け付けた記録が先に書かれ、
   * 古い記録 (起動時のものなど) が利用者の切り替えを上書きする。起動時の読み取りも、それより前に
   * 受け付けた書き込みが終わってから読む (保存を待たずに読み込み直すと、古いタブが戻る)。
   * 待ち行列は main プロセスにあるので、送ったあとに画面を読み込み直しても記録は書かれる。
   */
  private inRecordOrder<T>(task: () => Promise<T>): Promise<T> {
    const result = this.workspaceRecordTail.then(task);
    this.workspaceRecordTail = result.catch(() => undefined);
    return result;
  }
  /** アプリの終了前に、受け付けた記録の読み書きが終わるのを `limitMs` まで待つ。終わったら true。 */
  async settleWorkspaceRecords(limitMs: number): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), limitMs); });
    try {
      // 待つあいだに受け付けた記録も待つ (待ち行列の最後が変わらなくなるまで)。
      for (;;) {
        const tail = this.workspaceRecordTail;
        if (!await Promise.race([tail.then(() => true), limit])) return false;
        if (tail === this.workspaceRecordTail) return true;
      }
    } finally { clearTimeout(timer); }
  }
  /**
   * 記録は受け付けたときのアカウントのもの。書くまでにアカウントが変わったら書かない。`turn` は受け付けた順の
   * 番号で、この PC の教材一覧は、より後に受け付けた記録 (教材の作成が書くものを含む) を書いていたら書かない。
   */
  private async writeWorkspaceRecord(state: Parameters<LocalSigmaDocStore["saveWorkspace"]>[0], actor: string | null, turn: number): Promise<Awaited<ReturnType<LocalSigmaDocStore["saveWorkspace"]>>> {
    await this.account();
    if (this.sessions.actorId() !== actor) return { ok: false, error: "ACCOUNT_CHANGED" };
    // 書き先は受け付けたときのアカウントで決める。サインイン中に「キャッシュなし」なら書かない
    // (この PC の教材一覧へ書くのはサインアウト中だけ)。
    if (!actor) return this.local.withLocalLibrary(() => this.local.saveWorkspace(state, { turn }));
    const cache = this.cache;
    if (cache?.data.actorId !== actor) return { ok: false, error: "ACCOUNT_CHANGED" };
    const visible = new Set((await this.listFiles()).map(file => file.fileId));
    if (this.sessions.actorId() !== actor || this.cache !== cache) return { ok: false, error: "ACCOUNT_CHANGED" };
    if (!visible.has(state.activeFileId) || state.openFileIds.some(id => !visible.has(id))) return { ok: false, error: "TARGET_UNAVAILABLE" };
    cache.data.workspaceState = {
      openFileIds: [...state.openFileIds], activeFileId: state.activeFileId,
      ...(state.layout ? { layout: normalizeWorkspaceLayout(state.layout, state.openFileIds, state.activeFileId, visible) } : {}),
    };
    await cache.save();
    return { ok: true };
  }
  async listFiles() {
    await this.account();
    const local = await this.rawOverview();
    const hidden = new Set(this.sessions.bindings().map(b => b.fileId));
    if (!this.cache) return local.files.filter(f => !hidden.has(f.fileId));
    const projected = this.cache.project(local, undefined, hidden);
    const results = [...projected.files];
    for (const workspace of projected.workspaces) {
      if (workspace.id !== projected.activeWorkspaceId) results.push(...this.cache.project(local, workspace.id, hidden).files);
    }
    return results;
  }
  async preview(fileId: string, options?: { assets?: boolean }): Promise<SigmaDocument | null> {
    await this.account();
    const node = this.find(fileId, "document");
    if (!node || node.state !== "active" || !node.sharedDocumentId || !this.sessions.preview) return null;
    const cache = this.cache!;
    const document = options ? await this.sessions.preview(fileId, node.sharedDocumentId, options) : await this.sessions.preview(fileId, node.sharedDocumentId);
    this.checkAccount(cache);
    const current = this.find(fileId, "document");
    if (current?.state !== "active" || current.id !== node.id || current.sharedDocumentId !== node.sharedDocumentId) return null;
    return document;
  }
  async read(fileId: string): Promise<SigmaDocument | undefined> {
    await this.account();
    const node = this.find(fileId, "document");
    const pending = Object.values(this.cache?.data.operations ?? {}).filter(op => !op.complete).flatMap(op => op.items).find(item => item.local.kind === "document" && item.local.fileId === fileId);
    if (!node && pending?.sharedDocumentId && this.sessions.has(fileId)) return this.sessions.open(fileId, pending.sharedDocumentId);
    if (!node) {
      if (this.sessions.has(fileId) || fileId.startsWith("catalog_")) throw new Error("TARGET_UNAVAILABLE");
      return undefined;
    }
    const cache = this.cache!;
    const document = await this.sessions.open(fileId, node.sharedDocumentId!);
    this.checkAccount(cache);
    Object.assign(cache.data.mappings[node.id], { bodyCached: true, docId: document.docId });
    await cache.save();
    return document;
  }
  private locateSharing(target: LibrarySharingTarget, cache = this.cache): CatalogNode | undefined {
    return target.source === "shared" ? this.locateShared(target.shared, cache) : cache?.nodeForLocal(target.local);
  }
  private members(nodeId: string) {
    return this.sessions.request<import("@/lib/runtime/shared-catalog").CatalogMember[]>(`/catalog/nodes/${nodeId}/members`);
  }
  async details(target: LibrarySharingTarget): Promise<CatalogSharingDetails | null> {
    await this.account();
    const cache = this.cache;
    const early = cache && this.actor ? this.locateSharing(target, cache) : undefined;
    // Unknown target: only an authoritative refresh can say whether it exists.
    if (!early) { await this.online(); return this.readDetails(target); }
    // The member list does not depend on the refresh, so both run at once and the
    // dialog waits for the slower of the two instead of their sum.
    const refreshing = this.refresh().catch(() => undefined);
    const fetched = this.members(early.id).then(members => ({ members }), (error: unknown) => ({ error }));
    await refreshing;
    const result = await fetched;
    this.checkAccount(cache!);
    if ("error" in result) {
      if (this.current.state !== "ready") throw new Error("CATALOG_OFFLINE");
      if (!this.locateSharing(target, cache)) return this.readDetails(target);
      throw result.error;
    }
    return this.readDetails(target, { nodeId: early.id, members: result.members });
  }
  private async readDetails(target: LibrarySharingTarget, prefetched?: { nodeId: string; members: import("@/lib/runtime/shared-catalog").CatalogMember[] }): Promise<CatalogSharingDetails | null> {
    const node = target.source === "shared" ? this.requireTarget(target.shared) : this.cache!.nodeForLocal(target.local);
    if (!node) { await this.validateLocal(target.source === "local" ? target.local : (() => { throw new Error("TARGET_UNAVAILABLE"); })()); return null; }
    const cache = this.cache!;
    const members = prefetched?.nodeId === node.id ? prefetched.members : await this.members(node.id);
    this.checkAccount(cache);
    return { target: cache.metadata(node).target, name: node.name, sharing: cache.metadata(node), members };
  }
  private async validateLocal(target: LocalSharingTarget): Promise<{ name: string; overview: WorkspaceOverview }> {
    if (target.kind === "document" && this.sessions.bindings().some(b => b.fileId === target.fileId)) throw new Error("TARGET_UNAVAILABLE");
    const overview = await this.rawOverview(target.kind === "document" ? undefined : target.workspaceId);
    if (target.kind === "workspace") {
      const workspace = overview.workspaces.find(w => w.id === target.workspaceId);
      if (!workspace) throw new Error("TARGET_UNAVAILABLE");
      return { name: workspace.name, overview };
    }
    if (target.kind === "folder") {
      const folder = overview.folders.find(f => f.id === target.folderId && f.workspaceId === target.workspaceId);
      if (!folder) throw new Error("TARGET_UNAVAILABLE");
      return { name: folder.name, overview };
    }
    const file = overview.files.find(f => f.fileId === target.fileId);
    if (!file) throw new Error("TARGET_UNAVAILABLE");
    return { name: file.title, overview };
  }
  async join(token: string) {
    return this.mutate(async cache => {
      const { catalogNodeId } = await this.sessions.request<{ catalogNodeId: CatalogNodeId }>("/catalog/invitations/accept", { token });
      this.checkAccount(cache);
      await this.refresh();
      // A poll already in flight may have read the catalog before the grant existed;
      // its answer says nothing about the item just joined.
      if (!cache.data.nodes[catalogNodeId]) await this.refresh({ force: true });
      const node = cache.data.nodes[catalogNodeId];
      if (!node) throw new Error("TARGET_UNAVAILABLE");
      const location = node.kind === "workspace" ? { workspaceId: cache.navigationId(node), folderId: null } : cache.location(node);
      return { target: cache.metadata(node).target, workspaceId: location.workspaceId, ...(node.kind === "folder" ? { folderId: cache.navigationId(node) } : {}), ...(node.kind === "document" ? { fileId: cache.navigationId(node) } : {}) };
    });
  }
  async invite(target: SharedTargetRef, role: Exclude<MemberRole, "owner">): Promise<{ token: string; tokenHash: string }> {
    return this.mutate(async cache => { this.requireTarget(target, cache); if (Object.values(cache.data.operations).some(op => !op.complete && (op.rootNodeId === target.catalogNodeId || op.items.some(item => item.nodeId === target.catalogNodeId)))) throw new Error("HIERARCHY_SHARE_IN_PROGRESS"); return this.sessions.request(`/catalog/nodes/${target.catalogNodeId}/invitations`, { role }); });
  }
  async changeMember(target: SharedTargetRef, userId: string, role: Exclude<MemberRole, "owner"> | null): Promise<void> {
    await this.mutate(async cache => { this.requireTarget(target, cache); await this.sessions.request(`/catalog/nodes/${target.catalogNodeId}/members`, { userId, role }); });
  }
  async revokeInvitation(target: SharedTargetRef, tokenHash: string): Promise<void> {
    await this.mutate(async cache => { this.requireTarget(target, cache); await this.sessions.request("/catalog/invitations/revoke", { tokenHash }); });
  }
  /** Returns the material that went on as a private one on this PC, if any. */
  async end(target: SharedTargetRef, action: "stop" | "delete" | "leave"): Promise<string | null> {
    return this.mutate(async cache => {
      const node = this.requireTarget(target, cache);
      const local = cache.data.mappings[node.id]?.local;
      const retained = action === "stop" && node.ownerId === cache.data.actorId && node.sharedDocumentId && local?.kind === "document" ? local.fileId : null;
      if (retained) {
        // The server refuses this document once its share stops, so fetch what the copy kept on this PC
        // needs first: the members' latest edits and the images (a missing one leaves the share as it is).
        await this.sessions.open(retained, node.sharedDocumentId!);
        await this.sessions.flush(retained).catch(() => {});
        await this.sessions.export(retained, node.sharedDocumentId!);
        this.checkAccount(cache);
      }
      await this.sessions.request(`/catalog/nodes/${target.catalogNodeId}/${action === "leave" ? "leave" : "stop"}`, { delete: action === "delete" });
      this.checkAccount(cache);
      if (retained) {
        await this.sessions.retainLocal(retained);
        delete cache.data.mappings[node.id];
        await cache.save();
      }
      return retained;
    });
  }
  close(): void { ++this.visibilityGeneration; this.visible = false; if (this.timer) clearTimeout(this.timer); ++this.generation; }
  async start(source: LocalSharingTarget): Promise<CatalogSharingDetails> {
    const target = await this.mutate(async cache => {
      const existing = cache.nodeForLocal(source);
      const pendingShare = cache.data.operations[localTargetKey(source)];
      if (existing?.state === "active" && (!pendingShare || pendingShare.complete)) return cache.metadata(existing).target;
      const { name, overview } = await this.validateLocal(source);
      // The workspace for public materials opened from links, and its folders, are never shared: new copies go there
      // whoever is signed in. Read from the overview just validated, before anything of the share is written or sent.
      if (source.kind !== "document" && overview.workspaces.find(workspace => workspace.id === source.workspaceId)?.linkedMaterials) {
        throw new Error("LINKED_MATERIALS_NOT_SHAREABLE");
      }
      // Check the contract once per selection, before staging any siblings. A 2.0-only
      // selection keeps the existing path and needs no contract request.
      let support: Promise<unknown> | undefined;
      const preflight = async (fileId: string) => {
        const document = await this.local.loadDocumentForSharing(fileId);
        if (document && document.version !== "2.0") {
          support ??= this.sessions.request("/contract");
          if (!notebookSharingEnabled(await support, document.version)) throw new Error("NEWER_FORMAT_NOT_SHAREABLE");
        }
        return document;
      };
      if (source.kind === "document") {
        const document = await preflight(source.fileId);
        if (!document) throw new Error("TARGET_UNAVAILABLE");
        await this.sessions.start(source.fileId, document);
        await this.sessions.flush(source.fileId);
        await this.refresh();
        const node = cache.nodeForLocal(source);
        if (!node) throw new Error("TARGET_UNAVAILABLE");
        const file = overview.files.find(f => f.fileId === source.fileId)!;
        Object.assign(cache.data.mappings[node.id], { workspaceId: file.workspaceId, folderId: file.folderId });
        await cache.save();
        return cache.metadata(node).target;
      }
      const key = localTargetKey(source);
      let operation = cache.data.operations[key];
      if (!operation || operation.complete) {
        const selected = new Set<string>();
        if (source.kind === "folder") selected.add(source.folderId);
        const folders = overview.folders.filter(f => f.workspaceId === source.workspaceId);
        if (source.kind === "workspace") for (const folder of folders) selected.add(folder.id);
        else {
          let changed = true;
          while (changed) { changed = false; for (const folder of folders) if (folder.parentFolderId && selected.has(folder.parentFolderId) && !selected.has(folder.id)) { selected.add(folder.id); changed = true; } }
        }
        const items: ShareSourceItem[] = [];
        const pending = folders.filter(f => selected.has(f.id) && !(source.kind === "folder" && f.id === source.folderId));
        while (pending.length) {
          const index = pending.findIndex(f => !f.parentFolderId || !pending.some(p => p.id === f.parentFolderId));
          if (index < 0) throw new Error("LOCAL_HIERARCHY_CYCLE");
          const [folder] = pending.splice(index, 1);
          items.push({ key: folder.id, parentKey: folder.parentFolderId && !(source.kind === "folder" && folder.parentFolderId === source.folderId) ? folder.parentFolderId : null, kind: "folder", name: folder.name, local: { kind: "folder", workspaceId: folder.workspaceId, folderId: folder.id } });
        }
        for (const file of overview.files.filter(f => f.workspaceId === source.workspaceId && (source.kind === "workspace" || (f.folderId && selected.has(f.folderId))))) {
          items.push({ key: file.fileId, parentKey: file.folderId && !(source.kind === "folder" && file.folderId === source.folderId) ? file.folderId : null, kind: "document", name: file.title, local: { kind: "document", fileId: file.fileId } });
        }
        // Fail before creating a pending operation or staging any siblings on the server.
        await forEachLimit(items, SHARE_CONCURRENCY, async ({ local }) => {
          if (local.kind === "document" && !this.sessions.has(local.fileId)) {
            const document = await preflight(local.fileId);
            if (document) await assertShareable(document);
          }
        });
        operation = { operationId: randomUUID(), source, name, items, complete: false };
        cache.data.operations[key] = operation;
        await cache.save();
      }
      await this.resumeShare(cache, operation, overview);
      await this.refresh();
      const node = cache.data.nodes[operation.rootNodeId!];
      if (!node) throw new Error("TARGET_UNAVAILABLE");
      return cache.metadata(node).target;
    });
    return (await this.details({ source: "shared", shared: target }))!;
  }
  private async resumeShare(cache: CatalogCache, operation: PendingHierarchyShare, overview: WorkspaceOverview): Promise<void> {
    this.checkAccount(cache);
    const begin = await this.sessions.request<HierarchyShareOperation>("/catalog/share/begin", { operationId: operation.operationId, kind: operation.source.kind, name: operation.name });
    this.checkAccount(cache);
    operation.rootNodeId = begin.rootNodeId;
    const source = operation.source;
    const sourceFolder = source.kind === "folder" ? overview.folders.find(folder => folder.id === source.folderId) : undefined;
    cache.data.mappings[begin.rootNodeId] = { nodeId: begin.rootNodeId, local: operation.source, workspaceId: operation.source.kind === "document" ? undefined : operation.source.workspaceId, folderId: sourceFolder?.parentFolderId, bodyCached: false };
    await cache.save();
    if (begin.state !== "complete") {
      const stageItem = async (item: ShareSourceItem) => {
        this.checkAccount(cache);
        const existing = cache.nodeForLocal(item.local);
        const binding = item.local.kind === "document" ? this.sessions.bindings().find(b => b.fileId === (item.local as { fileId: string }).fileId && b.actorId === cache.data.actorId) : undefined;
        const staged = await this.sessions.request<{ nodeId: CatalogNodeId; sharedDocumentId: string | null; existing: boolean }>("/catalog/share/stage", {
          operationId: operation.operationId, itemKey: item.key, parentItemKey: item.parentKey, kind: item.kind, name: item.name,
          ...(binding ? { existingSharedDocumentId: binding.sharedDocumentId } : existing ? { existingCatalogNodeId: existing.id } : {}),
        });
        this.checkAccount(cache);
        item.nodeId = staged.nodeId;
        if (staged.sharedDocumentId) item.sharedDocumentId = staged.sharedDocumentId;
        const file = item.local.kind === "document" ? overview.files.find(f => f.fileId === (item.local as { fileId: string }).fileId) : undefined;
        cache.data.mappings[staged.nodeId] = { nodeId: staged.nodeId, local: item.local, workspaceId: file?.workspaceId ?? (item.local.kind === "folder" ? item.local.workspaceId : undefined), folderId: file?.folderId, bodyCached: Boolean(binding), docId: file?.docId };
        await cache.save();
        if (item.local.kind === "document" && staged.sharedDocumentId) {
          const fileId = item.local.fileId;
          if (!this.sessions.has(fileId)) {
            // The same file serialization used by local saves captures the last durable edit.
            // No network request runs under the library-wide ledger lock.
            await this.local.runExclusive(fileId, async () => {
              const document = await this.local.loadDocumentForSharing(fileId);
              if (!document) throw new Error("SOURCE_DOCUMENT_MISSING");
              await this.sessions.initialize(fileId, staged.sharedDocumentId!, operation.operationId, document, true);
            });
          }
          await this.sessions.flush(fileId);
          this.checkAccount(cache);
          cache.data.mappings[staged.nodeId].bodyCached = true;
          await cache.save();
        }
      };
      // The server needs a parent staged before its children, and items list folders
      // parents-first, so folders keep their order. Documents only depend on their
      // (already staged) folder, so their stage + upload round trips overlap.
      const documents = operation.items.filter(item => item.local.kind === "document");
      for (const item of operation.items) if (item.local.kind !== "document") await stageItem(item);
      await forEachLimit(documents, SHARE_CONCURRENCY, stageItem);
      this.checkAccount(cache);
      // Drain every staged journal again after all uploads; the invitation remains inactive.
      await forEachLimit(documents, SHARE_CONCURRENCY, async item => {
        await this.sessions.flush((item.local as { fileId: string }).fileId);
        this.checkAccount(cache);
      });
      await this.sessions.request("/catalog/share/complete", { operationId: operation.operationId });
    }
    this.checkAccount(cache);
    await this.sessions.activate(operation.items.flatMap(item => item.local.kind === "document" ? [item.local.fileId] : []));
    this.checkAccount(cache);
    operation.complete = true;
    await cache.save();
  }
  async renameDocument(workspaceId: string, fileId: string, name: string): Promise<LocalWorkspaceOverviewResult | undefined> {
    const sameAccount = this.sessions.accountCheck();
    await this.account();
    this.assertHierarchyMutable(fileId);
    if (!this.find(fileId, "document")) { if (this.sessions.has(fileId)) throw new Error("TARGET_UNAVAILABLE"); return undefined; }
    await this.rename(fileId, name, sameAccount);
    return this.overview(workspaceId);
  }
  /** `sameAccount`: the `accountCheck` from when the user gave the name. */
  private async rename(id: string, name: string, sameAccount: () => void): Promise<void> {
    await this.mutate(async cache => {
      const node = this.find(id);
      if (!node) throw new Error("TARGET_UNAVAILABLE");
      const assignedName = node.kind === "document" ? await this.availableRename(cache, node, name) : name;
      await this.sessions.request(`/catalog/nodes/${node.id}/rename`, { name: assignedName }, () => {
        sameAccount();
        if (!cache.data.nodes[node.id]) throw new Error("TARGET_UNAVAILABLE");
      });
    });
  }
  private titlesOf(cache: CatalogCache): SharedTitles {
    return new SharedTitles(cache.data.titles, {
      typing: nodeId => {
        const mapped = cache.data.mappings[nodeId]?.local;
        return mapped?.kind === "document" && this.typesTitle(mapped.fileId);
      },
      compare: nodeId => this.compareTitle(cache, nodeId),
      deliver: (nodeId, exact) => this.deliverTitle(cache, nodeId, exact),
      changed: async () => {
        if (cache === this.cache) this.publish();
        await cache.save().catch(error => console.error("[shared-catalog] titles not kept", error));
      },
    });
  }
  private async titleChanged(fileId: string, change: TitleChange): Promise<void> {
    const binding = this.sessions.bindings().find(item => item.fileId === fileId);
    if (!binding) return;
    // The material's account, which may have left while the title was written.
    const { cache, titles, unlistedTitles } = await this.accountCatalog(binding.actorId);
    const node = Object.values(cache.data.nodes).find(item => item.sharedDocumentId === binding.sharedDocumentId);
    if (node) return titles.change(node.id, change);
    const from = unlistedTitles.get(binding.sharedDocumentId)?.from ?? change.from;
    unlistedTitles.set(binding.sharedDocumentId, { ...change, from });
  }
  /**
   * Records that a material's content changed at `at`, for its listed updated time (`CatalogMapping.editedAt`). The
   * server's catalog moves only for what is done to the list (names, places, sharing), not for edits (MISS.md R40).
   * Saved when the minute the list shows changes: within the same minute, memory has the exact time. The protocol
   * model does the same (`touchSaved` in `formal/shared-sync`), and proves the listed minute never goes back.
   */
  private async contentChanged(fileId: string, actorId: string, at: number): Promise<void> {
    const { cache } = await this.accountCatalog(actorId);
    const binding = this.sessions.bindings().find(item => item.fileId === fileId && item.actorId === actorId);
    const node = binding && Object.values(cache.data.nodes).find(item => item.sharedDocumentId === binding.sharedDocumentId);
    const mapping = node && cache.data.mappings[node.id];
    if (!mapping) return;
    const before = Date.parse(mapping.editedAt ?? "") || 0;
    if (at <= before) return;
    mapping.editedAt = new Date(at).toISOString();
    if (Math.floor(at / LISTED_TIME_RESOLUTION_MS) === Math.floor(before / LISTED_TIME_RESOLUTION_MS)) return;
    if (cache === this.cache) {
      this.contentRevision++;
      this.publish();
    }
    await cache.save();
  }
  /** The user entered or left a title field. Its titles go to the catalog once no field of the material is typed in. */
  titleEditing(window: number, fileId: string, visit: string, editing: boolean): void {
    if (editing) this.titleFields.set(visit, { window, fileId });
    else if (this.titleFields.delete(visit)) this.loaded?.titles.resume();
  }
  /** The window's page is gone, and its title fields with it. */
  windowGone(window: number): void {
    for (const [visit, field] of this.titleFields) if (field.window === window) this.titleFields.delete(visit);
    this.loaded?.titles.resume();
  }
  private typesTitle(fileId: string): boolean {
    return [...this.titleFields.values()].some(field => field.fileId === fileId);
  }
  /** The user asks to send a title the server did not take. */
  async retryTitle(nodeId: string): Promise<void> {
    // Without a wait: the user means the account whose titles are shown.
    this.loaded?.titles.retry(nodeId);
  }
  /** The material a node is the share of on this device, or why there is none. By the catalog as last read. */
  private sharedAs(cache: CatalogCache, nodeId: string): { node: CatalogNode; fileId: string } | "ended" | "away" {
    const local = cache.data.mappings[nodeId]?.local;
    const binding = local?.kind === "document" && this.sessions.bindings().find(item => item.fileId === local.fileId && item.actorId === cache.data.actorId);
    if (!binding) return "ended";
    const node = cache.data.nodes[nodeId];
    // Not listed while its journal is still kept here: access can come back to the same share.
    if (!isListed(node)) return "away";
    return node.sharedDocumentId === binding.sharedDocumentId ? { node, fileId: binding.fileId } : "ended";
  }
  /** The title a node still has to get, or why it needs none. */
  private async owedTitle(cache: CatalogCache, nodeId: string): Promise<{ node: CatalogNode; fileId: string; title: string; name: string } | "delivered" | "ended" | "away"> {
    const before = this.sharedAs(cache, nodeId);
    if (typeof before === "string") return before;
    const { title, name } = await this.sessions.title(before.fileId);
    const shared = this.sharedAs(cache, nodeId);
    if (typeof shared === "string") return shared;
    // A long title with a number is longer than any other name.
    return shared.node.name === name || shared.node.name === title ? "delivered" : { ...shared, title, name };
  }
  private async compareTitle(cache: CatalogCache, nodeId: string): Promise<TitleDelivery> {
    const owed = await this.owedTitle(cache, nodeId);
    if (owed === "away") return { state: "failed" };
    if (typeof owed === "string") return { state: owed };
    return { state: owed.node.capabilities.rename ? "failed" : "denied", title: owed.name };
  }
  /**
   * Brings the server's name of a node to the title its material has (`SharedTitles`). The body goes first: a server
   * that names the node after it leaves nothing to rename. Then what the server has is read: the cache misses a rename
   * whose answer was lost, and a material another device just added. When such a material took the name, the free one is
   * decided here and goes into the journal before it goes to the server.
   *
   * All of it is for the account signed in now and for the share the node is. Either can end at any wait, so both are
   * looked at again right before something is written or sent. The title stays on record then.
   */
  private async deliverTitle(cache: CatalogCache, nodeId: string, exact: boolean): Promise<TitleDelivery> {
    const sameAccount = this.sessions.accountCheck(cache.data.actorId);
    const check = () => {
      sameAccount();
      if (typeof this.sharedAs(cache, nodeId) === "string") throw new Error("TARGET_UNAVAILABLE");
    };
    try {
      const before = await this.owedTitle(cache, nodeId);
      if (typeof before === "object") await this.sessions.flush(before.fileId).catch(() => {});
      const typing = await this.mutate(async () => {
        for (;;) {
          const owed = await this.owedTitle(cache, nodeId);
          if (typeof owed === "string" || !owed.node.capabilities.rename) return false;
          const { node, fileId, title, name } = owed;
          if (this.typesTitle(fileId)) return true;
          this.assertHierarchyMutable(fileId);
          const free = exact || !title.trim() ? name : await this.availableRename(cache, node, name);
          if (free !== name && !await this.sessions.retitle(fileId, title, free, check)) continue;
          await this.sessions.request(`/catalog/nodes/${node.id}/rename`, { name: free }, check);
          return false;
        }
      }, true);
      return typing ? { state: "typing" } : await this.compareTitle(cache, nodeId);
    } catch {
      // The catalog as last read may be behind the server, so it settles nothing here.
      const owed = await this.owedTitle(cache, nodeId).catch(() => undefined);
      return { state: "failed", ...(typeof owed === "object" ? { title: owed.name } : {}) };
    }
  }
  private async remove(id: string): Promise<void> {
    await this.mutate(async () => { const node = this.find(id); if (!node) throw new Error("TARGET_UNAVAILABLE"); await this.sessions.request(`/catalog/nodes/${node.id}/${node.isShareRoot && node.role === "owner" ? "stop" : "delete"}`, node.isShareRoot && node.role === "owner" ? { delete: true } : {}); });
  }
  private async move(fileId: string, workspaceId: string, folderId?: string | null): Promise<LocalWorkspaceOverviewResult | undefined> {
    await this.account();
    this.assertHierarchyMutable(fileId, folderId ?? workspaceId);
    let source = this.find(fileId);
    const parent = this.find(folderId ?? workspaceId);
    if (!source && !parent) { this.rejectVirtual(workspaceId, folderId, fileId); if (this.sessions.has(fileId)) throw new Error("TARGET_UNAVAILABLE"); return undefined; }
    if (!source && parent) {
      if (parent.ownerId !== this.actor) throw new Error("CROSS_OWNER_MOVE");
      await this.start({ kind: "document", fileId });
      source = this.find(fileId);
    }
    if (!source) throw new Error("TARGET_UNAVAILABLE");
    if (!parent) {
      this.rejectVirtual(workspaceId, folderId);
      const raw = await this.rawOverview();
      if (!raw.workspaces.some(w => w.id === workspaceId) || (folderId && !raw.folders.some(f => f.id === folderId && f.workspaceId === workspaceId))) throw new Error("TARGET_UNAVAILABLE");
      if (source.ownerId !== this.actor) throw new Error("OWNER_REQUIRED");
    }
    const nodeId = source.id;
    await this.mutate(async cache => {
      const move = { nodeId, parentId: parent?.id ?? null, workspaceId, folderId: folderId ?? null };
      cache.data.moves[nodeId] = move;
      await cache.save();
      await this.resumeMove(cache, move);
    });
    return this.overview(workspaceId);
  }
  private async resumeMove(cache: CatalogCache, move: import("./catalog-cache").PendingCatalogMove): Promise<void> {
    this.checkAccount(cache);
    await this.sessions.request(`/catalog/nodes/${move.nodeId}/move`, { parentId: move.parentId });
    this.checkAccount(cache);
    const mapping = cache.data.mappings[move.nodeId];
    if (mapping) { mapping.workspaceId = move.workspaceId; mapping.folderId = move.folderId; }
    delete cache.data.moves[move.nodeId];
    await cache.save();
  }
  /**
   * 起動時の記録の読み取り。読むあいだ (教材一覧を待つあいだ) にアカウントが変わったら、前のアカウントの
   * 記録を新しいアカウントに渡さないよう、その結果を捨てて読み直す。
   */
  private async readWorkspaceRecord(payload: Parameters<LocalSigmaDocStore["initializeWorkspace"]>[0]): Promise<Awaited<ReturnType<LocalSigmaDocStore["initializeWorkspace"]>>> {
    for (let attempt = 1; ; attempt += 1) {
      await this.account();
      const actor = this.sessions.actorId();
      const cache = this.cache;
      const state = await this.readWorkspaceRecordOf(cache, payload);
      if (this.sessions.actorId() === actor && this.cache === cache) return state;
      if (attempt >= 5) throw new Error("ACCOUNT_CHANGED");
    }
  }
  private async readWorkspaceRecordOf(cache: CatalogCache | undefined, payload: Parameters<LocalSigmaDocStore["initializeWorkspace"]>[0]): Promise<Awaited<ReturnType<LocalSigmaDocStore["initializeWorkspace"]>>> {
    // Closing the last empty private draft can leave only shared tabs. Their
    // saved state is authoritative; a private-only bootstrap would throw before
    // those visible shared files can be restored.
    const raw = cache?.data.workspaceState
      ?? await this.local.withLocalLibrary(() => this.local.initializeWorkspace(payload));
    const visible = new Set((await this.listFiles()).map(file => file.fileId));
    if (!visible.size) {
      return this.local.withLocalLibrary(async () => {
        const created = await this.local.createWorkspace(createCurrentLocaleTranslator("workspace")("defaultWorkspaceName"));
        if (created.state !== "ready") throw new Error("LOCAL_LIBRARY_UNAVAILABLE");
        const blank = await this.local.createDocument({ workspaceId: created.overview.activeWorkspaceId });
        return { openFileIds: [blank.file.fileId], activeFileId: blank.file.fileId };
      });
    }
    const saved = cache?.data.workspaceState ?? raw;
    const openFileIds = saved.openFileIds.filter(id => visible.has(id));
    const activeFileId = visible.has(saved.activeFileId) ? saved.activeFileId : openFileIds[0] ?? [...visible][0];
    const normalizedOpenFileIds = openFileIds.length ? openFileIds : [activeFileId];
    return { openFileIds: normalizedOpenFileIds, activeFileId, ...(saved.layout ? { layout: normalizeWorkspaceLayout(saved.layout, normalizedOpenFileIds, activeFileId, visible) } : {}) };
  }
  authority(): Partial<LibraryAuthority> {
    return {
      initializeWorkspace: payload => this.inRecordOrder(() => this.readWorkspaceRecord(payload)),
      saveWorkspace: state => {
        const actor = this.sessions.actorId();
        const turn = this.local.takeTabRecordTurn();
        return this.inRecordOrder(() => this.writeWorkspaceRecord(state, actor, turn));
      },
      listFiles: () => this.listFiles(),
      getWorkspaceOverview: id => this.overview(id),
      renameWorkspace: async (id, name) => { const sameAccount = this.sessions.accountCheck(); await this.account(); this.assertHierarchyMutable(id); if (!this.find(id)) return undefined; await this.rename(id, name, sameAccount); return this.overview(id); },
      deleteWorkspace: async id => { await this.account(); this.assertHierarchyMutable(id); if (!this.find(id)) return undefined; await this.remove(id); return this.overview(); },
      deleteFile: async id => { await this.account(); this.assertHierarchyMutable(id); if (!this.find(id)) { if (this.sessions.has(id)) throw new Error("TARGET_UNAVAILABLE"); return undefined; } await this.remove(id); return { ok: true }; },
      deleteFolder: async (workspaceId, id) => {
        await this.account(); this.assertHierarchyMutable(id);
        if (this.find(id)) { await this.remove(id); return this.overview(workspaceId); }
        // A local folder may contain independently shared roots. Delete those
        // through the authority before removing local ledger rows.
        const local = await this.rawOverview(workspaceId);
        const projected = this.cache?.project(local, workspaceId);
        const folders = projected?.folders ?? local.folders;
        const removed = new Set([id]);
        for (;;) {
          const before = removed.size;
          for (const folder of folders) if (folder.workspaceId === workspaceId && folder.parentFolderId && removed.has(folder.parentFolderId)) removed.add(folder.id);
          if (before === removed.size) break;
        }
        const nodes = Object.values(this.cache?.data.nodes ?? {}).filter(node => {
          const location = this.cache!.location(node, local);
          return node.state === "active" && location.workspaceId === workspaceId && location.folderId && removed.has(location.folderId);
        });
        const nodeIds = new Set(nodes.map(node => node.id));
        const roots = nodes.filter(node => !node.parentId || !nodeIds.has(node.parentId));
        for (const node of roots) {
          this.assertHierarchyMutable(this.cache!.navigationId(node));
          if (!(node.isShareRoot ? node.capabilities.deleteRootShare : node.capabilities.deleteDescendants)) throw new Error("FORBIDDEN");
        }
        for (const node of roots) await this.remove(this.cache!.navigationId(node));
        return undefined;
      },
      createFolder: async (workspaceId, name, parentId) => {
        await this.account(); this.assertHierarchyMutable(parentId ?? workspaceId); const parent = this.find(parentId ?? workspaceId); if (!parent) { this.rejectVirtual(workspaceId, parentId); return undefined; }
        await this.mutate(async cache => { await this.createNode(cache, parent, "folder", name); });
        return this.overview(workspaceId);
      },
      updateFolder: async (workspaceId, id, patch) => {
        const sameAccount = this.sessions.accountCheck();
        await this.account(); this.assertHierarchyMutable(id); if (!this.find(id)) { this.rejectVirtual(workspaceId, id); return undefined; }
        if (patch.parentFolderId !== undefined) await this.move(id, workspaceId, patch.parentFolderId);
        if (patch.name !== undefined) await this.rename(id, patch.name, sameAccount);
        return this.overview(workspaceId);
      },
      moveFileToFolder: (workspaceId, fileId, folderId) => this.move(fileId, workspaceId, folderId),
      moveFileToWorkspace: (fileId, workspaceId, folderId) => this.move(fileId, workspaceId, folderId),
      createFileFromDocument: async input => {
        await this.account(); this.assertHierarchyMutable(input.folderId ?? input.workspaceId ?? ""); const parent = this.find(input.folderId ?? input.workspaceId ?? "");
        if (!parent) { this.rejectVirtual(input.workspaceId, input.folderId); return undefined; }
        return this.mutate(async cache => this.createdFile(await this.createNode(cache, parent, "document", input.document.metadata.title, input.document)));
      },
      privateFilePlace: async () => {
        await this.account(); const cache = this.cache; if (!cache) return undefined;
        return this.local.personalFilePlace(this.sharedPlaces(cache));
      },
      sharedPlaceIds: async () => {
        await this.account();
        return this.cache && this.sharedPlaces(this.cache);
      },
      duplicateFile: async fileId => {
        await this.account(); const node = this.find(fileId, "document"); if (!node) return undefined;
        return this.duplicate(fileId, node);
      },
    };
  }
  private async createdFile(intent: PendingCatalogCreate): Promise<Awaited<ReturnType<LocalSigmaDocStore["createFileFromDocument"]>>> {
    await this.refresh();
    const file = (await this.listFiles()).find(f => f.fileId === intent.fileId);
    if (!file) throw new Error("TARGET_UNAVAILABLE");
    return { file, document: (await this.read(intent.fileId!))! };
  }
  /**
   * Duplicates a shared material (#250). As for a new material (#211), the copy goes next to the
   * original when that shared folder or workspace lets me create in it. Otherwise (a material shared
   * with me on its own, a folder I can only view, the catalog unreachable) it becomes a private
   * material on this PC; a duplicate never starts a new cloud share. Either way the images travel
   * with the copy instead of pointing at the original's shared document.
   */
  private async duplicate(fileId: string, found: CatalogNode): Promise<Awaited<ReturnType<LocalSigmaDocStore["createFileFromDocument"]>>> {
    // Decide with current authority; a failed refresh leaves the catalog offline (a private copy).
    await this.refresh();
    const cache = this.cache;
    if (!cache) throw new Error("AUTH_REQUIRED");
    const node = cache.data.nodes[found.id];
    const sharedDocumentId = node?.sharedDocumentId;
    if (!node || !sharedDocumentId || !node.capabilities.read) throw new Error("TARGET_UNAVAILABLE");
    const { stem, extension } = splitFileName(node.name);
    const title = `${createCurrentLocaleTranslator("workspace")("duplicatedTitle", { title: stem })}${extension}`;
    const parent = node.parentId ? cache.data.nodes[node.parentId] : undefined;
    // An earlier attempt that did not finish is resumed even when it cannot be right now, so it
    // never completes later next to a private copy made in the meantime.
    if (parent && (this.pendingDuplicate(cache, node.id, parent.id)
      || (this.current.state === "ready" && parent.state === "active" && parent.capabilities.createChildren))) {
      this.assertHierarchyMutable(cache.navigationId(parent));
      return this.mutate(async current => {
        const source = await this.sessions.export(fileId, sharedDocumentId);
        this.checkAccount(current);
        const retry = this.pendingDuplicate(current, node.id, parent.id);
        const document: SigmaDocument = { ...source, docId: retry?.document?.docId ?? createBlankDocument().docId, metadata: { ...source.metadata, title: retry?.name ?? title } };
        // Until the copy's journal exists, a retry takes the original's latest content.
        if (retry && !this.sessions.has(retry.fileId!)) {
          retry.document = structuredClone(document);
          await current.save();
        }
        return this.createdFile(await this.createNode(current, parent, "document", document.metadata.title, document, node.id));
      });
    }
    const source = await this.sessions.export(fileId, sharedDocumentId);
    this.checkAccount(cache);
    const location = await this.privateCopyLocation(cache, node, await this.rawOverview());
    return this.local.withLocalLibrary(() => this.local.createFileFromDocument({
      ...location,
      document: { ...source, docId: createBlankDocument().docId, metadata: { ...source.metadata, title } },
    }));
  }
  private pendingDuplicate(cache: CatalogCache, sourceId: CatalogNodeId, parentId: CatalogNodeId): PendingCatalogCreate | undefined {
    return Object.values(cache.data.creates).find(intent => !intent.complete && intent.kind === "document" && intent.duplicateOf === sourceId && intent.parentId === parentId && intent.document && intent.fileId);
  }
  /**
   * A private copy goes next to the original when that is a workspace and folder of my own on this PC
   * (a material I shared on its own). Otherwise it goes to the top of the first workspace on this PC,
   * where a new material goes when it cannot be created next to the previous one (#211).
   */
  private async privateCopyLocation(cache: CatalogCache, node: CatalogNode, raw: WorkspaceOverview): Promise<{ workspaceId: string; folderId: string | null }> {
    const shared = this.sharedPlaces(cache);
    const location = cache.location(node, raw);
    if (!shared.has(location.workspaceId) && raw.workspaces.some(workspace => workspace.id === location.workspaceId)) {
      const folder = location.folderId && !shared.has(location.folderId)
        ? raw.folders.find(item => item.id === location.folderId && item.workspaceId === location.workspaceId)
        : undefined;
      return { workspaceId: location.workspaceId, folderId: folder?.id ?? null };
    }
    return this.local.personalFilePlace(shared);
  }
  private sharedPlaces(cache: CatalogCache): Set<string> {
    const shared = new Set([SHARED_ITEMS_WORKSPACE_ID]);
    for (const node of Object.values(cache.data.nodes)) {
      if (node.kind !== "document") shared.add(cache.navigationId(node));
    }
    for (const operation of Object.values(cache.data.operations)) {
      if (operation.complete) continue;
      if (operation.source.kind === "workspace") shared.add(operation.source.workspaceId);
      if (operation.source.kind === "folder") shared.add(operation.source.folderId);
    }
    return shared;
  }
  private assertHierarchyMutable(...ids: string[]): void {
    for (const op of Object.values(this.cache?.data.operations ?? {})) {
      if (op.complete) continue;
      const protectedIds = [op.source.kind === "workspace" ? op.source.workspaceId : op.source.kind === "folder" ? op.source.folderId : op.source.fileId, ...op.items.map(item => item.key)];
      if (ids.some(id => protectedIds.includes(id))) throw new Error("HIERARCHY_SHARE_IN_PROGRESS");
    }
  }
  private availableName(cache: CatalogCache, parentId: CatalogNodeId | null, name: string, excludeId?: string): string {
    const siblings = Object.values(cache.data.nodes)
      .filter(node => node.kind === "document" && node.state === "active" && node.parentId === parentId)
      .map(node => ({ fileId: node.id as string, workspaceId: "siblings", title: node.name }));
    for (const intent of Object.values(cache.data.creates)) {
      if (!intent.complete && intent.kind === "document" && intent.parentId === parentId) {
        siblings.push({ fileId: intent.operationId, workspaceId: "siblings", title: intent.name });
      }
    }
    return availableDocumentTitle(name, siblings, { workspaceId: "siblings", excludeFileId: excludeId });
  }

  private async availableRename(cache: CatalogCache, node: CatalogNode, name: string): Promise<string> {
    if (node.parentId) return this.availableName(cache, node.parentId, name, node.id);
    // Shared on its own, a material has no siblings in the catalog. It sits where the library shows it, next to
    // private materials and others shared on their own.
    const files = await this.listFiles();
    const file = files.find(item => item.fileId === cache.navigationId(node));
    return file ? availableDocumentTitle(name, files, { ...file, excludeFileId: file.fileId }) : name;
  }

  private async createNode(cache: CatalogCache, parent: CatalogNode, kind: "folder" | "document", name: string, document?: SigmaDocument, duplicateOf?: CatalogNodeId): Promise<PendingCatalogCreate> {
    // mutate() refreshed authority after the caller captured its parent.
    const currentParent = cache.data.nodes[parent.id];
    if (!currentParent || currentParent.state !== "active") throw new Error("TARGET_UNAVAILABLE");
    if (!currentParent.capabilities.createChildren) throw new Error("FORBIDDEN");
    if (kind === "document") {
      name = normalizeNewFileName(name);
      if (document) document = { ...document, metadata: { ...document.metadata, title: name } };
    }
    let intent = Object.values(cache.data.creates).find(item => !item.complete && item.parentId === parent.id && item.kind === kind && (kind === "document" ? item.document?.docId === document?.docId : item.name === name));
    if (!intent) {
      if (kind === "document") {
        name = this.availableName(cache, parent.id, name);
        if (document) document = { ...document, metadata: { ...document.metadata, title: name } };
      }
      intent = { operationId: randomUUID(), parentId: parent.id, kind, name, complete: false, ...(document ? { document: structuredClone(document), fileId: `file_${randomUUID()}` } : {}), ...(duplicateOf ? { duplicateOf } : {}) };
      cache.data.creates[intent.operationId] = intent;
      await cache.save();
    }
    await this.resumeCreate(cache, intent);
    return intent;
  }
  private async resumeCreate(cache: CatalogCache, intent: PendingCatalogCreate): Promise<void> {
    this.checkAccount(cache);
    const created = await this.sessions.request<{ nodeId: CatalogNodeId; sharedDocumentId: string | null }>("/catalog/nodes", { operationId: intent.operationId, parentId: intent.parentId, kind: intent.kind, name: intent.name });
    this.checkAccount(cache);
    intent.nodeId = created.nodeId;
    intent.sharedDocumentId = created.sharedDocumentId ?? undefined;
    if (intent.document && intent.fileId) {
      cache.data.mappings[created.nodeId] = { nodeId: created.nodeId, local: { kind: "document", fileId: intent.fileId }, bodyCached: false, docId: intent.document.docId };
    }
    await cache.save();
    if (intent.document && intent.fileId && created.sharedDocumentId) {
      this.checkAccount(cache);
      await this.sessions.initialize(intent.fileId, created.sharedDocumentId, intent.operationId, intent.document);
      this.checkAccount(cache);
      await this.sessions.flush(intent.fileId);
      this.checkAccount(cache);
      cache.data.mappings[created.nodeId].bodyCached = true;
    }
    intent.complete = true;
    // Preserve operation receipt, discard duplicate body only after durable initialization/ACK.
    delete intent.document;
    await cache.save();
  }
  async recoverPending(): Promise<void> {
    await this.mutate(async cache => {
      for (const intent of Object.values(cache.data.creates)) if (!intent.complete) await this.resumeCreate(cache, intent);
      for (const move of Object.values(cache.data.moves)) await this.resumeMove(cache, move);
      const overview = await this.rawOverview();
      for (const operation of Object.values(cache.data.operations)) if (!operation.complete) await this.resumeShare(cache, operation, overview);
      // Replay recorded catalog operations. A local ledger placement alone does not authorize a transfer.
    });
  }
  private rejectVirtual(...ids: (string | null | undefined)[]): void {
    if (ids.some(id => id === SHARED_ITEMS_WORKSPACE_ID || id?.startsWith("catalog_"))) throw new Error("TARGET_UNAVAILABLE");
  }
}
