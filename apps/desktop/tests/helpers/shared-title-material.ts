import { vi } from "vitest";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createBlankDocument } from "@/lib/blank-document";
import type { CatalogNode, CatalogNodeId, SharedDocumentId } from "@/features/collaboration/model/catalog";
import type { CollaborationBridge, CollaborationEvent } from "@/features/collaboration/model/bridge";
import { fromBase64, toBase64 } from "@/features/collaboration/model/protocol";
import { SharedDocument } from "@/features/collaboration/model/shared-document";
import type { ObjectValue } from "@/features/collaboration/model/value";
import { RendererDocumentSession } from "@/features/collaboration/renderer/session";
import type { SharedCatalogStatus } from "@/lib/runtime/shared-catalog";
import { LocalSigmaDocStore } from "../../electron/local-sigma-doc-store";
import { DesktopSharedCatalog } from "../../electron/collaboration/catalog";
import { catalogSessionsPort } from "../../electron/collaboration/catalog-port";
import { CollaborationSessions } from "../../electron/collaboration/sessions";
import { CollaborationHttpError } from "../../electron/collaboration/transport";

/** For `electron/collaboration/shared-titles.test.ts`: a sharing server, and the app's main process and windows wired to it as `main.ts` does. */

export type Answer = "taken" | "refused" | "lost";
export const OWNER = "owner";
const CAPABILITIES = { read: true, editDocument: true, createChildren: true, rename: true, move: true, deleteDescendants: true, invite: true, manageEditorViewer: true, appointAdmin: true, stopRootShare: true, deleteRootShare: true, restoreDocument: true, startHierarchyShare: true };

export class SharingServer {
  revision = 1;
  nodes = new Map<string, CatalogNode>();
  bodies = new Map<string, { document: SharedDocument; epoch: number }>();
  /** The names asked for, in order, and the node each was for. */
  renames: { nodeId: string; name: string }[] = [];
  running = 0;
  mostAtOnce = 0;
  /** Nothing answers: no connection. */
  offline = false;
  /** The catalog cannot be read (503). */
  unreadable = false;
  refusesEdits = false;
  /** Names a node after the body it got, and writes a name given to a node into its body. */
  linked = false;
  /** What the next renames come to; `taken` when the list is empty. `lost`: taken, but neither the answer nor the catalog can be read. */
  answers: Answer[] = [];
  /** Held renames wait for this before anything happens. */
  hold: Promise<void> | undefined;
  onRename: () => void = () => {};
  /** An answer to a reading of the catalog waits for this, and says what the catalog was before. */
  holdReading: Promise<void> | undefined;
  /** Edits wait for this before the server has them. */
  holdEdits: Promise<void> | undefined;
  /** A material being shared waits for this before the server has its body. */
  holdShare: Promise<void> | undefined;

  addBody(id: string, title: string, epoch = 1): void {
    const document = new SharedDocument();
    document.initialize(JSON.parse(JSON.stringify(createBlankDocument(title))) as ObjectValue, { sharedDocumentId: id, epoch });
    this.bodies.set(id, { document, epoch });
  }
  add(node: Partial<CatalogNode> & Pick<CatalogNode, "kind" | "name">): CatalogNode {
    const added = { id: randomUUID() as CatalogNodeId, parentId: null, ownerId: OWNER, createdBy: OWNER, role: "owner", state: "active", isShareRoot: !node.parentId, titleVersion: 1,
      sharedDocumentId: node.kind === "document" ? randomUUID() as SharedDocumentId : null, revision: ++this.revision, capabilities: CAPABILITIES, ...node } as CatalogNode;
    this.nodes.set(added.id, added);
    return added;
  }
  change(nodeId: string, change: Partial<CatalogNode>): void {
    this.nodes.set(nodeId, { ...this.nodes.get(nodeId)!, ...change, revision: ++this.revision });
  }
  allowRename(nodeId: string, rename: boolean): void {
    this.change(nodeId, { capabilities: { ...CAPABILITIES, rename } });
  }
  /** Someone renames the node in the library. */
  renameListed(nodeId: string, name: string): void {
    this.change(nodeId, { name });
    if (this.linked) this.retitle(this.nodes.get(nodeId)!.sharedDocumentId!, name);
  }
  /** Someone else's device gives the body another title. */
  retitle(id: string, title: string): void {
    const { document } = this.bodies.get(id)!;
    const before = document.project();
    document.change(before, { ...before, metadata: { ...(before.metadata as ObjectValue), title } });
  }
  remove(nodeId: string): CatalogNode {
    const node = this.nodes.get(nodeId)!;
    this.nodes.delete(nodeId);
    this.revision++;
    return node;
  }
  private bodyTaken(id: string): void {
    if (!this.linked) return;
    const node = [...this.nodes.values()].find((item) => item.sharedDocumentId === id);
    const title = this.bodies.get(id)!.document.title();
    if (node && title && node.name !== title) this.change(node.id, { name: title });
  }
  async request(route: string, body?: unknown): Promise<unknown> {
    if (this.offline) throw new TypeError("fetch failed");
    if (route === "/catalog/capabilities") return { hierarchySharingEnabled: true, canStartDocumentShare: true, documentShareSource: "entitlement", canStartHierarchyShare: true, hierarchyShareSource: "entitlement" };
    if (route === "/catalog/delta") {
      if (this.unreadable) throw new CollaborationHttpError("UNAVAILABLE", 503);
      const known = (body as { knownIds?: string[] }).knownIds ?? [];
      const answer = { revision: this.revision, nodes: structuredClone([...this.nodes.values()]), tombstones: known.filter((id) => !this.nodes.has(id)).map((id) => ({ id, deleted: true, revision: this.revision })) };
      await this.holdReading;
      return answer;
    }
    if (route === "/documents") {
      const id = randomUUID();
      this.add({ kind: "document", name: "", sharedDocumentId: id as SharedDocumentId });
      return { id, epoch: 1 };
    }
    const [, scope, id, action] = route.split("/");
    if (scope === "catalog") {
      const [, , , nodeId, change] = route.split("/");
      if (change === "stop") { this.remove(nodeId); return { ok: true }; }
      if (change === "members") return [];
      if (change === "rename") return this.rename(nodeId, (body as { name: string }).name);
    }
    if (action === "initialize") await this.holdShare;
    if (action === "updates") await this.holdEdits;
    if (scope === "documents") return this.documentRequest(id, action, body);
    throw new Error(`UNEXPECTED_ROUTE ${route}`);
  }
  private async rename(nodeId: string, name: string): Promise<unknown> {
    this.renames.push({ nodeId, name });
    this.onRename();
    this.mostAtOnce = Math.max(this.mostAtOnce, ++this.running);
    const answer = this.answers.shift() ?? "taken";
    await this.hold;
    this.running--;
    if (answer === "refused") throw new CollaborationHttpError("INTERNAL_ERROR", 500);
    const node = this.nodes.get(nodeId);
    if (!node) throw new CollaborationHttpError("NOT_FOUND", 404);
    if (!node.capabilities.rename) throw new CollaborationHttpError("FORBIDDEN", 403);
    this.renameListed(nodeId, name.trim());
    if (answer === "taken") return { ok: true };
    this.unreadable = true;
    throw new TypeError("fetch failed");
  }
  private documentRequest(id: string, action: string, body: unknown): unknown {
    const input = body as { state: string; vector: string; operations: { operationId: string; update: string }[] };
    if (![...this.nodes.values()].some((node) => node.sharedDocumentId === id)) throw new CollaborationHttpError("NOT_FOUND", 404);
    if (action === "initialize") {
      const document = new SharedDocument(fromBase64(input.state));
      this.bodies.set(id, { document, epoch: 1 });
      const node = [...this.nodes.values()].find((item) => item.sharedDocumentId === id)!;
      this.change(node.id, { name: document.title() });
      return { seq: 0 };
    }
    const { document, epoch } = this.bodies.get(id)!;
    if (action === "snapshot") return { state: toBase64(document.snapshot()), role: "owner", epoch };
    if (action === "sync") return { update: toBase64(document.difference(fromBase64(input.vector))), role: "owner", epoch, protocol: 1 };
    if (action === "updates") {
      if (this.refusesEdits) throw new CollaborationHttpError("INVALID_UPDATE", 400);
      const acks = input.operations.map((operation, index) => {
        document.applyUpdate(fromBase64(operation.update));
        return { operationId: operation.operationId, seq: index + 1 };
      });
      this.bodyTaken(id);
      return { acks };
    }
    // Everyone goes on with a new record that has the title from before.
    if (action === "restore") { this.addBody(id, "A", epoch + 1); return { ok: true }; }
    throw new Error(`UNEXPECTED_ROUTE ${id}/${action}`);
  }
}

/** The material named A, in a shared folder unless `alone` (shared on its own), open in a window of a running app. */
export async function openMaterial(cleanups: (() => Promise<void>)[], { alone = false, linked = false } = {}) {
  vi.stubEnv("SIGMA_COLLABORATION_URL", "");
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "sigma-shared-titles-"));
  cleanups.push(() => fs.rm(directory, { recursive: true, force: true, maxRetries: 5 }));
  // Nothing here is about power loss, and waiting for the disk takes most of the time.
  const handle = await fs.open(directory);
  vi.spyOn(Object.getPrototypeOf(handle) as { sync(): Promise<void> }, "sync").mockResolvedValue();
  await handle.close();
  const server = new SharingServer();
  server.linked = linked;
  const folder = server.add({ kind: "folder", name: "共有フォルダ" });
  const bodyId = randomUUID();
  server.addBody(bodyId, "A");
  let nodeId: string = server.add({ kind: "document", name: "A", parentId: alone ? null : folder.id, sharedDocumentId: bodyId as SharedDocumentId }).id;
  cleanups.push(async () => server.bodies.forEach(({ document }) => document.destroy()));

  let actor: string | null = OWNER;
  let windows = 0;
  let app = await launch();
  cleanups.push(() => app.close());
  const { fileId } = (await app.catalog.listFiles()).find((file) => file.sharing?.target.catalogNodeId === nodeId)!;
  let window = await openWindow();

  async function launch() {
    const open = { editors: new Set<RendererDocumentSession>(), listeners: new Set<(status: SharedCatalogStatus) => void>() };
    const local = new LocalSigmaDocStore(directory);
    const sessions = new CollaborationSessions(directory, local, (event: CollaborationEvent) => open.editors.forEach((editor) => editor.receive(event)));
    Object.defineProperty(sessions, "auth", { value: {
      initialize: async () => {}, cancelSignIn: () => {}, user: () => actor ? { id: actor } : undefined,
      config: { apiUrl: "https://sync.example.test" }, authorization: async () => "Bearer fixture", accountSignal: () => new AbortController().signal,
    } });
    let closed = false;
    vi.spyOn(sessions, "request").mockImplementation((async (route: string, body?: unknown) => {
      if (closed) throw new Error("CLOSED");
      const asked = actor;
      const answer = await server.request(route, body);
      if (asked !== actor) throw new Error("ACCOUNT_CHANGED");
      return answer;
    }) as never);
    vi.spyOn(sessions as unknown as { connect(fileId: string): Promise<void> }, "connect").mockResolvedValue();
    vi.spyOn(sessions as unknown as { needsRetry(): boolean }, "needsRetry").mockReturnValue(false);
    const catalog = new DesktopSharedCatalog(sessions.directory, local, catalogSessionsPort(sessions), (status) => open.listeners.forEach((listener) => listener(status)));
    local.setLibraryAuthority(catalog.authority());
    local.setDocumentAuthority({ read: (id) => catalog.read(id), save: async () => undefined });
    await sessions.initialize();
    await local.initializeWorkspace({ initialDocument: createBlankDocument("ローカルの教材") });
    await catalog.refresh();
    return { local, sessions, catalog, open, close: async () => {
      if (closed) return;
      closed = true;
      open.editors.forEach((editor) => editor.destroy());
      catalog.close();
      await sessions.close();
    } };
  }

  /** How the next edits reach main: `never` fails there for good, as a journal that cannot be written does. */
  let write: "saved" | "late" | "never" = "saved";
  async function openWindow(beingShared = false) {
    const { catalog, sessions, open } = app;
    const id = ++windows;
    if (!beingShared) await catalog.read(fileId);
    const editor = new RendererDocumentSession(sessions.describe(fileId), {
      update: async (...args: Parameters<CollaborationBridge["update"]>) => {
        if (write === "late") throw new Error("IPC_FAILED");
        if (write === "never") vi.spyOn((sessions as unknown as { require(id: string): { journal: { append(): Promise<void> } } }).require(fileId).journal, "append").mockRejectedValue(new Error("EACCES"));
        return sessions.update(...args);
      },
      flush: (file: string) => sessions.flush(file),
      titleEditing: async (file: string, visit: string, editing: boolean) => catalog.titleEditing(id, file, visit, editing),
    } as unknown as CollaborationBridge);
    open.editors.add(editor);
    // As `useUnsharedTitle` does.
    let status: SharedCatalogStatus | undefined;
    const listener = (next: SharedCatalogStatus) => { status = next; };
    open.listeners.add(listener);
    const first = await catalog.status();
    status ??= first;
    return { editor, unshared: () => status?.unsharedTitles?.at(-1) ?? null, close: () => {
      open.listeners.delete(listener);
      open.editors.delete(editor);
      editor.destroy();
      catalog.windowGone(id);
    } };
  }

  const type = (title: string) => {
    const before = window.editor.project();
    window.editor.change(before, { ...before, metadata: { ...before.metadata, title } });
  };
  const work = () => [...(app.catalog as unknown as { titles?: { work: Map<string, { running: boolean }> } }).titles?.work.values() ?? []];
  const world = {
    server, fileId, bodyId, type,
    get app() { return app; },
    get nodeId() { return nodeId; },
    get editor() { return window.editor; },
    setWrite: (value: typeof write) => { write = value; },
    setActor: async (value: string | null) => { actor = value; await app.catalog.refresh(); },
    /** Enters the title field. The result leaves it. */
    enter: () => window.editor.editTitle(),
    /** Enters the title field, types the name letter by letter and leaves. */
    rename: (title: string) => {
      const leave = window.editor.editTitle();
      for (let end = 1; end <= title.length; end++) type(title.slice(0, end));
      leave();
    },
    /** One undo step for each `rename`, as after a pause in typing. */
    step: () => (window.editor as unknown as { undo: { stopCapturing(): void } }).undo.stopCapturing(),
    save: () => window.editor.flush(),
    /** Waits until nothing is on its way. */
    settled: async () => {
      await window.editor.flush().catch(() => {});
      await new Promise((resolve) => setTimeout(resolve, 2));
      await vi.waitFor(() => { if (work().some(({ running }) => running)) throw new Error("SENDING"); }, { timeout: 10_000, interval: 2 });
    },
    refresh: () => app.catalog.refresh({ force: true }),
    retry: async (id = window.unshared()?.nodeId) => { if (id) await app.catalog.retryTitle(id); },
    reopenWindow: async () => { window.close(); window = await openWindow(); },
    restartApp: async () => { window.close(); await app.close(); app = await launch(); window = await openWindow(); },
    /** Stops sharing, gives the now private material another title and shares it again, on its own. */
    shareAnew: async (title: string, whileShared?: () => Promise<void>) => {
      const node = server.nodes.get(nodeId)!;
      await app.catalog.end({ kind: "document", catalogNodeId: node.id, sharedDocumentId: node.sharedDocumentId! }, "stop");
      const document = (await app.local.loadDocument(fileId))!;
      const { revision } = (await app.local.listFiles()).find((file) => file.fileId === fileId)!;
      await app.local.saveDocument(fileId, { ...document, metadata: { ...document.metadata, title } }, { expectedRevision: revision });
      const shared = app.catalog.start({ kind: "document", fileId });
      window.close();
      if (whileShared) {
        await vi.waitFor(() => { if (!app.sessions.has(fileId)) throw new Error("NOT_STARTED"); });
        window = await openWindow(true);
        await whileShared();
        window.close();
      }
      nodeId = (await shared).target.catalogNodeId;
      window = await openWindow();
    },
    /** The title in this device's journal, and the server's name of the material. */
    body: () => app.sessions.project(fileId)!.metadata.title,
    listed: () => server.nodes.get(nodeId)?.name,
    unshared: () => window.unshared(),
    addSibling: (name: string) => server.add({ kind: "document", name, parentId: server.nodes.get(nodeId)!.parentId }),
  };
  return world;
}
export type Material = Awaited<ReturnType<typeof openMaterial>>;
