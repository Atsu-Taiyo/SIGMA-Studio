import { createSingleGroupWorkspaceLayout, documentWorkspaceTab, splitWorkspaceGroupWithTab } from "@/lib/workspace-tab-groups";
import { afterEach, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import type { CatalogNode, CatalogNodeId, SharedDocumentId } from "@/features/collaboration/model/catalog";
import { buildWorkspaceRows } from "@/components/workspace/workspace-list-model";
import { formatDateTime } from "@/components/workspace/workspace-format";
import { createTranslator } from "@/lib/i18n";
import { createBlankDocument } from "@/lib/blank-document";
import { LocalSigmaDocStore } from "../local-sigma-doc-store";
import { createLinkedMaterialFile } from "../material-link";
import { CatalogCache } from "./catalog-cache";
import { DesktopSharedCatalog, type CatalogSessionsPort } from "./catalog";
import { LISTED_TIME_RESOLUTION_MS } from "@/features/collaboration/model/sync-protocol";
const directories: string[] = [];
afterEach(async () => { vi.useRealTimers(); await Promise.all(directories.splice(0).map(p => fs.rm(p, { recursive: true, force: true }))); });
function node(kind: CatalogNode["kind"], parentId: CatalogNodeId | null = null): CatalogNode {
  return { id: randomUUID() as CatalogNodeId, kind, parentId, ownerId: "owner", createdBy: "owner", name: kind, sharedDocumentId: kind === "document" ? randomUUID() as SharedDocumentId : null, state: "active", isShareRoot: parentId === null, role: "editor", titleVersion: 1, revision: 1,
    capabilities: { read: true, editDocument: true, createChildren: true, rename: true, move: true, deleteDescendants: true, invite: false, manageEditorViewer: false, appointAdmin: false, stopRootShare: false, deleteRootShare: false, restoreDocument: false, startHierarchyShare: false } };
}
async function fixture() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "sigma-catalog-")); directories.push(directory);
  const local = new LocalSigmaDocStore(directory);
  await local.initializeWorkspace({ initialDocument: createBlankDocument("local") });
  let actor: string | null = "participant";
  let nodes: CatalogNode[] = [];
  let offline = false;
  let bindings: ReturnType<CatalogSessionsPort["bindings"]> = [];
  let contentListener: ((fileId: string, actorId: string, at: number) => void) | undefined;
  const document = createBlankDocument("remote body");
  const request = vi.fn(async (route: string, body?: unknown): Promise<unknown> => {
    if (offline) throw new Error("NETWORK_UNAVAILABLE");
    if (route === "/contract") return { sigmaDocVersions: ["2.0"] };
    if (route === "/catalog/capabilities") return { hierarchySharingEnabled: true, canStartDocumentShare: true, documentShareSource: "trial", canStartHierarchyShare: true, hierarchyShareSource: "trial" };
    if (route === "/catalog/delta") return { revision: 1, nodes, tombstones: ((body as { knownIds: string[] }).knownIds ?? []).filter(id => !nodes.some(n => n.id === id)).map(id => ({ id, deleted: true, revision: 1 })) };
    if (route.endsWith("/members")) return [];
    if (route.endsWith("/rename")) { const id = route.split("/")[3]; const target = nodes.find(n => n.id === id)!; target.name = (body as { name: string }).name; return {}; }
    throw new Error(`UNEXPECTED_REQUEST ${route}`);
  });
  const open = vi.fn(async () => document);
  const sessions: CatalogSessionsPort = {
    recoverLocked: vi.fn(async () => ({ saved: 0, failed: 0 })), actorId: () => actor, request: request as CatalogSessionsPort["request"], bindings: () => bindings, has: () => false, open, export: open, initialize: vi.fn(), activate: vi.fn(), start: vi.fn(), flush: vi.fn(), retainLocal: vi.fn(), title: async () => ({ title: "", name: "" }), retitle: vi.fn(async () => true), onTitleChange: () => {}, onContentChange: listener => { contentListener = listener; }, restrict: vi.fn(),
    accountCheck: (actorId = actor!) => () => { if (actor !== actorId) throw new Error("ACCOUNT_CHANGED"); } };
  const emit = vi.fn();
  const catalog = new DesktopSharedCatalog(directory, local, sessions, emit);
  local.setLibraryAuthority(catalog.authority());
  local.setDocumentAuthority({ read: id => catalog.read(id), save: async () => undefined });
  return { directory, local, catalog, sessions, request, open, emit, setNodes: (value: CatalogNode[]) => { nodes = value; }, setActor: (value: string | null) => { actor = value; }, setOffline: (value: boolean) => { offline = value; },
    setBindings: (value: typeof bindings) => { bindings = value; }, contentChanged: (fileId: string, actorId: string, at: number) => contentListener!(fileId, actorId, at) };
}
it("reads one local snapshot per overview and scopes signed-out files to the selected workspace", async () => {
  const f = await fixture();
  f.setActor(null);
  const initial = await f.local.getLocalLibrarySnapshot();
  const firstId = initial.activeWorkspaceId;
  const second = await f.local.createWorkspace("別の教材");
  if (second.state !== "ready") throw new Error("WORKSPACE_NOT_READY");
  const secondId = second.overview.activeWorkspaceId;
  await f.local.createDocument({ workspaceId: secondId, title: "別の教材の本文" });
  const snapshot = vi.spyOn(f.local, "getLocalLibrarySnapshot");
  const read = vi.spyOn(fs, "readFile");
  const result = await f.catalog.overview(secondId);
  expect(result.state).toBe("ready");
  if (result.state !== "ready") throw new Error("OVERVIEW_NOT_READY");
  expect(snapshot).toHaveBeenCalledExactlyOnceWith(secondId);
  expect(read.mock.calls.filter(([p]) => String(p) === path.join(f.directory, "data/library.json"))).toHaveLength(1);
  expect(result.overview.files.length).toBeGreaterThan(0);
  expect(result.overview.files.every(file => file.workspaceId === secondId)).toBe(true);
  read.mockClear();
  const switched = await f.catalog.overview(firstId);
  if (switched.state !== "ready") throw new Error("OVERVIEW_NOT_READY");
  expect(switched.overview.activeWorkspaceId).toBe(firstId);
  expect(switched.overview.files.map(file => file.fileId)).toEqual(initial.files.map(file => file.fileId));
  expect(JSON.parse(await fs.readFile(path.join(f.directory, "data/library.json"), "utf8")).activeWorkspaceId).toBe(firstId);
  // Unscoped search remains read-only and includes both workspaces after restart.
  const restarted = new LocalSigmaDocStore(f.directory);
  const all = await restarted.getLocalLibrarySnapshot();
  expect(all.activeWorkspaceId).toBe(firstId);
  expect(new Set(all.files.map(file => file.workspaceId))).toEqual(new Set([firstId, secondId]));
  expect(f.open).not.toHaveBeenCalled();
  snapshot.mockRestore();
  read.mockRestore();
});

it("keeps folders from missing or deleted workspaces out of the all-workspace snapshot", async () => {
  const f = await fixture();
  const initial = await f.local.getLocalLibrarySnapshot();
  const folder = await f.local.createFolder(initial.activeWorkspaceId, "表示するフォルダ");
  if (folder.state !== "ready") throw new Error("FOLDER_NOT_READY");
  const ledgerPath = path.join(f.directory, "data/library.json");
  const ledger = JSON.parse(await fs.readFile(ledgerPath, "utf8"));
  const original = ledger.folders[0];
  ledger.workspaces.push({ ...ledger.workspaces[0], id: "workspace_deleted", deletedAt: new Date().toISOString() });
  ledger.folders.push({ ...original, id: "folder_deleted-workspace", workspaceId: "workspace_deleted" });
  ledger.folders.push({ ...original, id: "folder_missing-workspace", workspaceId: "workspace_missing" });
  await fs.writeFile(ledgerPath, JSON.stringify(ledger));
  const snapshot = await new LocalSigmaDocStore(f.directory).getLocalLibrarySnapshot();
  expect(snapshot.folders.map(value => value.id)).toEqual([original.id]);
});

it("lists metadata lazily, retains file identity through workspace grant/revoke and restart", async () => {
  const f = await fixture(); const workspace = node("workspace"); const folder = node("folder", workspace.id); const doc = node("document", folder.id);
  f.setNodes([doc]); await f.catalog.refresh();
  const initial = await f.catalog.overview("shared-items"); expect(initial.state).toBe("ready");
  if (initial.state !== "ready") throw new Error();
  const fileId = initial.overview.files[0].fileId;
  expect(f.open).not.toHaveBeenCalled();
  f.setNodes([workspace, folder, doc]); await f.catalog.refresh();
  const all = await f.local.listFiles(); expect(all.filter(file => file.fileId === fileId)).toHaveLength(1);
  expect(all.find(file => file.fileId === fileId)?.workspaceId).toBe(`catalog_${workspace.id}`);
  const sharedItems = await f.catalog.overview("shared-items");
  if (sharedItems.state === "ready") expect(sharedItems.overview.workspaces.some(w => w.id === "shared-items")).toBe(false);
  await f.local.loadDocument(fileId); expect(f.open).toHaveBeenCalledTimes(1);
  f.setNodes([doc]); await f.catalog.refresh();
  const returned = (await f.local.listFiles()).find(file => file.fileId === fileId)!;
  expect(returned.workspaceId).toBe("shared-items"); expect(returned.sharing?.bodyCached).toBe(true);
  const cache = await CatalogCache.open(f.directory, "participant");
  expect(cache.data.mappings[doc.id].local).toEqual({ kind: "document", fileId });
  expect(cache.data.mappings[doc.id].bodyCached).toBe(true);
  expect((await f.local.getLocalLibrarySnapshot()).files).toHaveLength(1);
  expect(f.request.mock.calls.every(([route]) => !route.includes("snapshot"))).toBe(true);
});
it("discards an in-flight old-account catalog and clears visible data immediately", async () => {
  const f = await fixture(); const doc = node("document"); f.setNodes([doc]); await f.catalog.refresh();
  const started = Promise.withResolvers<void>(); const release = Promise.withResolvers<void>();
  const prior = f.sessions.request;
  f.sessions.request = async (route, body) => { if (route === "/catalog/delta") { started.resolve(); await release.promise; } return prior(route, body); };
  const pending = f.catalog.refresh(); await started.promise;
  f.setActor(null); expect((await f.catalog.status()).state).toBe("signed-out");
  expect((await f.local.listFiles()).some(file => file.sharing)).toBe(false);
  release.resolve(); expect((await pending).state).toBe("signed-out");
  f.setActor("different"); expect((await f.local.listFiles()).some(file => file.sharing)).toBe(false);
});
it("counts visible direct children after catalog create, move and revoke without loading bodies", async () => {
  const f = await fixture(); const workspace = node("workspace");
  const folder = node("folder", workspace.id), nested = node("folder", folder.id);
  const first = node("document", folder.id), second = node("document", nested.id);
  const counts = async () => {
    const result = await f.catalog.overview(`catalog_${workspace.id}`);
    if (result.state !== "ready") throw new Error("OVERVIEW_NOT_READY");
    return result.overview.folders.map(item => [item.id, item.fileCount]);
  };
  f.setNodes([workspace, folder, nested, first, second]); await f.catalog.refresh();
  expect(await counts()).toEqual([[`catalog_${folder.id}`, 1], [`catalog_${nested.id}`, 1]]);
  const created = node("document", folder.id);
  f.setNodes([workspace, folder, nested, first, second, created]); await f.catalog.refresh();
  expect(await counts()).toEqual([[`catalog_${folder.id}`, 2], [`catalog_${nested.id}`, 1]]);
  created.parentId = nested.id;
  await f.catalog.refresh();
  expect(await counts()).toEqual([[`catalog_${folder.id}`, 1], [`catalog_${nested.id}`, 2]]);
  f.setNodes([workspace, folder, nested, first]); await f.catalog.refresh();
  expect(await counts()).toEqual([[`catalog_${folder.id}`, 1], [`catalog_${nested.id}`, 0]]);
  expect(f.open).not.toHaveBeenCalled();
  expect(f.request.mock.calls.every(([route]) => !route.includes("snapshot"))).toBe(true);
});
it("blocks offline hierarchy mutations without loading a body or changing local source", async () => {
  const f = await fixture(); const doc = node("document"); f.setNodes([doc]); await f.catalog.refresh();
  const file = (await f.local.listFiles()).find(file => file.sharing)!; f.setOffline(true);
  await expect(f.catalog.renameDocument("shared-items", file.fileId, "changed")).rejects.toThrow("CATALOG_OFFLINE");
  await expect(f.local.deleteFile(file.fileId)).rejects.toThrow("CATALOG_OFFLINE");
  expect(f.open).not.toHaveBeenCalled(); expect((await f.local.listFiles()).find(item => item.fileId === file.fileId)?.title).toBe("document");
});
it.each(["revision", "role", "capability"])("rejects malformed catalog %s without changing the saved cursor or node authority", async field => {
  const f = await fixture(); const document = node("document");
  f.setNodes([document]); await f.catalog.refresh();
  const before = await CatalogCache.open(f.directory, "participant");
  const contents = await fs.readFile(before.file, "utf8");
  const prior = f.sessions.request;
  f.sessions.request = async (route, body) => {
    if (route !== "/catalog/delta") return prior(route, body);
    return { revision: field === "revision" ? "invalid" : 2, tombstones: [], nodes: [{ ...document,
      revision: 2, role: field === "role" ? "superuser" : "viewer",
      capabilities: { ...document.capabilities, editDocument: field === "capability" ? "yes" : false },
    }] } as never;
  };
  expect(await f.catalog.refresh()).toMatchObject({ state: "offline", error: "INVALID_CATALOG_RESPONSE" });
  expect(await fs.readFile(before.file, "utf8")).toBe(contents);
  const restarted = await CatalogCache.open(f.directory, "participant");
  expect(restarted.data.revision).toBe(1);
  expect(restarted.data.nodes[document.id].role).toBe("editor");
});
it("keeps new descendants of a standalone shared folder in the owner's hierarchy after restart", async () => {
  const f = await fixture();
  const workspaceId = (await f.local.getLocalLibrarySnapshot()).activeWorkspaceId;
  await f.local.createFolder(workspaceId, "Private parent");
  let raw = await f.local.getLocalLibrarySnapshot();
  const privateParent = raw.folders[0].id;
  await f.local.createFolder(workspaceId, "Shared root", privateParent);
  raw = await f.local.getLocalLibrarySnapshot();
  const localRoot = raw.folders.find(folder => folder.name === "Shared root")!;
  const root = { ...node("folder"), ownerId: "participant" };
  const child = { ...node("folder", root.id), ownerId: "participant", createdBy: "other-user" };
  const direct = { ...node("document", root.id), ownerId: "participant", createdBy: "other-user" };
  const nested = { ...node("document", child.id), ownerId: "participant" };
  const cache = await CatalogCache.open(f.directory, "participant");
  // Reproduce existing caches: only the shared root has an owner location,
  // and older versions did not persist its private parent folder.
  cache.data.mappings[root.id] = { nodeId: root.id, local: { kind: "folder", workspaceId, folderId: localRoot.id }, workspaceId, bodyCached: false };
  cache.apply({ revision: 1, nodes: [root, child, direct, nested], tombstones: [] });
  const directId = cache.navigationId(direct);
  const nestedId = cache.navigationId(nested);
  const assertPlacement = (current: CatalogCache) => {
    const view = current.project(raw, workspaceId);
    expect(view.folders.find(folder => folder.id === localRoot.id)?.parentFolderId).toBe(privateParent);
    expect(view.folders.find(folder => folder.id === current.navigationId(child))).toMatchObject({ workspaceId, parentFolderId: localRoot.id, fileCount: 1 });
    expect(view.files.find(file => file.fileId === directId)).toMatchObject({ workspaceId, folderId: localRoot.id, sharing: { createdBy: "other-user" } });
    expect(view.files.find(file => file.fileId === nestedId)).toMatchObject({ workspaceId, folderId: current.navigationId(child) });
    expect(view.workspaces.some(workspace => workspace.id === "shared-items")).toBe(false);
    expect(view.files.some(file => file.workspaceId === "shared-items")).toBe(false);
  };
  assertPlacement(cache);
  await cache.save();
  assertPlacement(await CatalogCache.open(f.directory, "participant"));
  expect(f.open).not.toHaveBeenCalled();
  expect((await f.local.getLocalLibrarySnapshot()).files).toEqual(raw.files);
  const recipient = await CatalogCache.open(f.directory, "other-user");
  recipient.apply({ revision: 1, nodes: [root, child, direct, nested], tombstones: [] });
  const received = recipient.project(raw, "shared-items");
  expect(received.folders).toHaveLength(2);
  expect(received.files).toHaveLength(2);
  expect(received.folders.find(folder => folder.id === recipient.navigationId(child))?.parentFolderId).toBe(recipient.navigationId(root));
});
it("uses the current shared parent after moving an owned child between standalone roots", async () => {
  const f = await fixture();
  const cache = await CatalogCache.open(f.directory, "participant");
  const first = { ...node("folder"), ownerId: "participant" };
  const second = { ...node("folder"), ownerId: "participant" };
  const child = { ...node("document", first.id), ownerId: "participant" };
  for (const [root, workspaceId, folderId] of [[first, "workspace-a", "folder-a"], [second, "workspace-b", "folder-b"]] as const) {
    cache.data.mappings[root.id] = { nodeId: root.id, local: { kind: "folder", workspaceId, folderId }, workspaceId, bodyCached: false };
  }
  cache.apply({ revision: 1, nodes: [first, second, child], tombstones: [] });
  Object.assign(cache.data.mappings[child.id], { workspaceId: "workspace-a", folderId: "folder-a" });
  expect(cache.location(child)).toEqual({ workspaceId: "workspace-a", folderId: "folder-a" });
  const moved = { ...child, parentId: second.id, revision: 2 };
  cache.apply({ revision: 2, nodes: [moved], tombstones: [] });
  expect(cache.location(moved)).toEqual({ workspaceId: "workspace-b", folderId: "folder-b" });
  expect(cache.navigationId(moved)).toBe(cache.navigationId(child));
});
for (const actor of [null, "participant"]) it(`persists local workspace selection with catalog authority (${actor ?? "signed out"})`, async () => {
  const f = await fixture(); f.setActor(actor);
  const first = (await f.local.getLocalLibrarySnapshot()).activeWorkspaceId;
  await f.local.createWorkspace("Second");
  const selected = await f.local.getWorkspaceOverview(first);
  expect(selected.state).toBe("ready");
  const restarted = new LocalSigmaDocStore(f.directory);
  expect((await restarted.getLocalLibrarySnapshot()).activeWorkspaceId).toBe(first);
  const again = await f.catalog.overview();
  if (again.state !== "ready") throw new Error("OVERVIEW_NOT_READY");
  expect(again.overview.activeWorkspaceId).toBe(first);
  expect(f.open).not.toHaveBeenCalled();
});
it("routes all shared library operations through authority and renames without JSON saves", async () => {
  const f = await fixture(); const workspace = node("workspace"); const folder = node("folder", workspace.id); const doc = node("document", folder.id); f.setNodes([workspace, folder, doc]); await f.catalog.refresh();
  const file = (await f.local.listFiles()).find(file => file.sharing)!;
  const save = vi.spyOn(f.local, "saveDocument");
  await f.catalog.renameDocument(file.workspaceId, file.fileId, "Renamed Document");
  expect((await f.local.listFiles()).find(item => item.fileId === file.fileId)?.title).toBe("Renamed Document");
  expect(save).not.toHaveBeenCalled(); expect(f.open).not.toHaveBeenCalled();
  const raw = await f.local.getLocalLibrarySnapshot();
  await expect(f.local.moveFileToWorkspace(file.fileId, raw.activeWorkspaceId)).rejects.toThrow("OWNER_REQUIRED");
  await expect(f.local.createDocument({ workspaceId: "shared-items" })).rejects.toThrow("TARGET_UNAVAILABLE");
  expect((await f.local.getLocalLibrarySnapshot()).files).toHaveLength(1);
});
it("join opens the accepted item when a poll read the catalog before the grant existed", async () => {
  const f = await fixture();
  await f.catalog.refresh();
  const accepted = node("document");
  const base = f.request.getMockImplementation()!;
  const deltaCalls = () => f.request.mock.calls.filter(([route]) => route === "/catalog/delta").length;
  let heldDelta: Promise<void> | undefined;
  f.request.mockImplementation(async (route: string, body?: unknown) => {
    if (route === "/catalog/invitations/accept") {
      // A poll asks for the catalog while the accept is in flight. Its answer predates
      // the grant and arrives only after the accept returned.
      let release!: () => void;
      heldDelta = new Promise<void>(resolve => { release = resolve; });
      const before = deltaCalls();
      void f.catalog.refresh();
      await vi.waitFor(() => expect(deltaCalls()).toBe(before + 1));
      f.setNodes([accepted]);
      setTimeout(release, 20);
      return { catalogNodeId: accepted.id };
    }
    const response = await base(route, body);
    if (route === "/catalog/delta" && heldDelta) { const held = heldDelta; heldDelta = undefined; await held; }
    return response;
  });
  const joined = await f.catalog.join("a".repeat(43));
  expect(joined.target).toMatchObject({ kind: "document", catalogNodeId: accepted.id });
  expect(joined.fileId).toMatch(/^file_/);
});
it("rejects stale local selections instead of presenting them as unshared", async () => {
  const f = await fixture(); await f.catalog.refresh();
  await expect(f.catalog.details({ source: "local", local: { kind: "folder", workspaceId: "missing", folderId: "missing" } })).rejects.toThrow("TARGET_UNAVAILABLE");
  const localFile = (await f.local.listFiles())[0];
  expect(await f.catalog.details({ source: "local", local: { kind: "document", fileId: localFile.fileId } })).toBeNull();
});
it("does not emit catalog events for repeated unchanged details refreshes", async () => {
  const f = await fixture(); const doc = node("document"); f.setNodes([doc]); await f.catalog.refresh();
  const count = f.emit.mock.calls.length;
  for (let i = 0; i < 3; i++) await f.catalog.details({ source: "shared", shared: { kind: "document", catalogNodeId: doc.id } });
  expect(f.emit).toHaveBeenCalledTimes(count);
});
it("does not install a late poll after visibility cleanup during refresh", async () => {
  const f = await fixture();
  const started = Promise.withResolvers<void>(); const release = Promise.withResolvers<void>();
  const prior = f.sessions.request;
  f.sessions.request = async (route, body) => { if (route === "/catalog/delta") { started.resolve(); await release.promise; } return prior(route, body); };
  const showing = f.catalog.setVisible(true); await started.promise; await f.catalog.setVisible(false);
  release.resolve(); await showing;
  vi.useFakeTimers(); const count = f.request.mock.calls.length; await vi.advanceTimersByTimeAsync(15000); expect(f.request).toHaveBeenCalledTimes(count);
  f.catalog.close();
});
it("older delta tombstones cannot erase a newly regranted node and historical mappings do not mask active shares", async () => {
  const f = await fixture(); const cache = await CatalogCache.open(f.directory, "participant");
  const old = node("workspace"); const fresh = { ...node("workspace"), revision: 9 };
  cache.data.mappings[old.id] = { nodeId: old.id, local: { kind: "workspace", workspaceId: "local-workspace" }, bodyCached: false };
  cache.data.mappings[fresh.id] = { nodeId: fresh.id, local: { kind: "workspace", workspaceId: "local-workspace" }, bodyCached: false };
  cache.apply({ revision: 9, nodes: [fresh], tombstones: [] });
  cache.apply({ revision: 4, nodes: [], tombstones: [{ id: fresh.id, deleted: true, revision: 4 }] });
  expect(cache.data.nodes[fresh.id]).toEqual(fresh);
  expect(cache.nodeForLocal({ kind: "workspace", workspaceId: "local-workspace" })?.id).toBe(fresh.id);
});
it("journals create identity before POST and reuses it after lost ACK and restart", async () => {
  const f = await fixture(); const parent = node("workspace"); f.setNodes([parent]); await f.catalog.refresh();
  const requests: string[] = []; const created = node("folder", parent.id); let fail = true;
  const prior = f.sessions.request;
  f.sessions.request = async (route, body) => {
    if (route === "/catalog/nodes") {
      requests.push((body as { operationId: string }).operationId);
      const saved = await CatalogCache.open(f.directory, "participant"); expect(saved.data.creates[requests[0]].complete).toBe(false);
      if (fail) { fail = false; throw new Error("ACK_LOST"); }
      f.setNodes([parent, created]); return { nodeId: created.id, sharedDocumentId: null } as never;
    }
    return prior(route, body);
  };
  await expect(f.local.createFolder(`catalog_${parent.id}`, "created")).rejects.toThrow("ACK_LOST");
  const restarted = new DesktopSharedCatalog(f.directory, f.local, f.sessions, vi.fn());
  await restarted.recoverPending();
  expect(requests).toHaveLength(2); expect(requests[1]).toBe(requests[0]);
  expect((await CatalogCache.open(f.directory, "participant")).data.creates[requests[0]].complete).toBe(true);
});
it("resumes a partially staged hierarchy, freezes structure, and captures later local body edits", async () => {
  const f = await fixture(); const raw = await f.local.getLocalLibrarySnapshot(); const file = raw.files[0];
  const root = { ...node("workspace"), ownerId: "participant" };
  const remote = { ...node("document", root.id), ownerId: "participant" };
  let failStage = true;
  const operationIds: string[] = [];
  const prior = f.sessions.request;
  f.sessions.request = async (route, body) => {
    if (route === "/catalog/share/begin") { operationIds.push((body as { operationId: string }).operationId); return { operationId: operationIds[0], rootNodeId: root.id, state: "staging", stagedCount: 0, pendingDocumentIds: [] } as never; }
    if (route === "/catalog/share/stage") { if (failStage) { failStage = false; throw new Error("STAGING_LOST"); } return { nodeId: remote.id, sharedDocumentId: remote.sharedDocumentId, existing: false } as never; }
    if (route === "/catalog/share/complete") { f.setNodes([root, remote]); return {} as never; }
    return prior(route, body);
  };
  await expect(f.catalog.start({ kind: "workspace", workspaceId: raw.activeWorkspaceId })).rejects.toThrow("STAGING_LOST");
  expect((await f.local.listFiles()).map(f => f.fileId)).toContain(file.fileId);
  const pending = await f.catalog.overview(raw.activeWorkspaceId);
  if (pending.state !== "ready") throw new Error(); expect(pending.overview.workspaces.find(w => w.id === raw.activeWorkspaceId)?.sharingPending).toBe(true);
  await expect(f.local.createDocument({ workspaceId: raw.activeWorkspaceId, title: "must not omit" })).rejects.toThrow("HIERARCHY_SHARE_IN_PROGRESS");
  await expect(f.local.renameWorkspace(raw.activeWorkspaceId, "cannot drift")).rejects.toThrow("HIERARCHY_SHARE_IN_PROGRESS");
  const document = (await f.local.loadDocument(file.fileId))!; document.metadata.title = "latest body title";
  expect((await f.local.saveDocument(file.fileId, document, { expectedRevision: file.revision })).ok).toBe(true);
  const restarted = new DesktopSharedCatalog(f.directory, f.local, f.sessions, vi.fn());
  await restarted.recoverPending();
  expect(operationIds).toEqual([operationIds[0], operationIds[0]]);
  expect(f.sessions.initialize).toHaveBeenCalledWith(file.fileId, remote.sharedDocumentId, operationIds[0], expect.objectContaining({ metadata: expect.objectContaining({ title: "latest body title" }) }), true);
  const persisted = await CatalogCache.open(f.directory, "participant");
  expect(Object.values(persisted.data.operations)[0].complete).toBe(true);
  expect(persisted.data.mappings[remote.id].local).toEqual({ kind: "document", fileId: file.fileId });
});
it("pending owner documents remain visible even after their session binding has been created", async () => {
  const f = await fixture(); const raw = await f.local.getLocalLibrarySnapshot(); const file = raw.files[0];
  const cache = await CatalogCache.open(f.directory, "participant"); const pendingId = randomUUID() as CatalogNodeId;
  cache.data.mappings[pendingId] = { nodeId: pendingId, local: { kind: "document", fileId: file.fileId }, bodyCached: true };
  cache.data.operations.operation = { operationId: randomUUID(), source: { kind: "workspace", workspaceId: raw.activeWorkspaceId }, name: "pending", complete: false, items: [{ key: file.fileId, parentKey: null, kind: "document", name: file.title, local: { kind: "document", fileId: file.fileId }, nodeId: pendingId }] };
  const projected = cache.project(raw, raw.activeWorkspaceId, new Set([file.fileId]));
  expect(projected.files.map(item => item.fileId)).toContain(file.fileId); expect(projected.files[0].sharingPending).toBe(true);
});
it("bootstraps a private blank when every local file is bound to an inaccessible account", async () => {
  const f = await fixture(); const raw = await f.local.getLocalLibrarySnapshot(); const hidden = raw.files[0].fileId;
  f.sessions.bindings = () => [{ fileId: hidden, sharedDocumentId: "old-shared", actorId: "different" }];
  f.sessions.has = id => id === hidden;
  f.setActor(null);
  const state = await f.local.initializeWorkspace({ initialDocument: createBlankDocument() });
  expect(state.activeFileId).toBeTruthy(); expect(state.activeFileId).not.toBe(hidden);
  expect(state.openFileIds).toEqual([state.activeFileId]);
  expect((await f.local.listFiles()).map(file => file.fileId)).not.toContain(hidden);
  const document = await f.local.loadDocument(state.activeFileId); expect(document).toBeTruthy();
});

it("does not coalesce separate same-title document creates after a lost ACK", async () => {
  const f = await fixture(); const parent = node("workspace"); f.setNodes([parent]); await f.catalog.refresh();
  const prior = f.sessions.request; const operations: string[] = [];
  f.sessions.request = async (route, body) => {
    if (route === "/catalog/nodes") {
      operations.push((body as { operationId: string }).operationId);
      throw new Error("ACK_LOST");
    }
    return prior(route, body);
  };
  const first = createBlankDocument("same title"); const second = createBlankDocument("same title");
  for (const document of [first, second, first]) {
    await expect(f.local.createFileFromDocument({ document, workspaceId: `catalog_${parent.id}` })).rejects.toThrow("ACK_LOST");
  }
  expect(Object.values((await CatalogCache.open(f.directory, "participant")).data.creates).map(item => [item.name, item.document?.metadata.title])).toEqual([["same title", "same title"], ["same title-2", "same title-2"]]);
  expect(operations[0]).not.toBe(operations[1]); expect(operations[2]).toBe(operations[0]);
  const persisted = await CatalogCache.open(f.directory, "participant");
  expect(Object.values(persisted.data.creates).map(item => item.document?.docId)).toEqual([first.docId, second.docId]);
});

// A record of open materials waits for the account and the file list before it is written. Held here the
// way a slow file list holds it, so a record that arrives later would be written first without the queue.
function holdNextFileList(catalog: DesktopSharedCatalog) {
  const listFiles = catalog.listFiles.bind(catalog);
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  vi.spyOn(catalog, "listFiles").mockImplementationOnce(async () => { await held; return listFiles(); });
  return release;
}

it("writes records of open materials in the order they arrive, though the first waits for the file list", async () => {
  // The startup record arriving first and written last undid the user's tab switch on the next start.
  const f = await fixture(); const remote = node("document");
  f.setNodes([remote]); await f.catalog.refresh();
  const files = await f.local.listFiles();
  const localId = files.find(file => !file.sharing)!.fileId;
  const remoteId = files.find(file => file.sharing)!.fileId;
  const release = holdNextFileList(f.catalog);
  const startup = f.local.saveWorkspace({ openFileIds: [localId, remoteId], activeFileId: localId });
  const switched = f.local.saveWorkspace({ openFileIds: [localId, remoteId], activeFileId: remoteId });
  await new Promise(resolve => setTimeout(resolve, 20));
  release();
  await expect(startup).resolves.toEqual({ ok: true });
  await expect(switched).resolves.toEqual({ ok: true });
  expect((await CatalogCache.open(f.directory, "participant")).data.workspaceState?.activeFileId).toBe(remoteId);
});

it("does not write records of open materials into the account that signed in after they arrived", async () => {
  const f = await fixture();
  const first = (await f.local.listFiles())[0].fileId;
  const second = (await f.local.createDocument({ title: "二つ目" })).file.fileId;
  const release = holdNextFileList(f.catalog);
  const startup = f.local.saveWorkspace({ openFileIds: [first, second], activeFileId: first });
  const choice = f.local.saveWorkspace({ openFileIds: [first, second], activeFileId: second });
  await new Promise(resolve => setTimeout(resolve, 20));
  f.setActor("other");
  const next = f.local.saveWorkspace({ openFileIds: [second], activeFileId: second });
  release();
  await expect(startup).resolves.toEqual({ ok: false, error: "ACCOUNT_CHANGED" });
  await expect(choice).resolves.toEqual({ ok: false, error: "ACCOUNT_CHANGED" });
  await expect(next).resolves.toEqual({ ok: true });
  expect((await CatalogCache.open(f.directory, "other")).data.workspaceState).toEqual({ openFileIds: [second], activeFileId: second });
  expect((await CatalogCache.open(f.directory, "participant")).data.workspaceState).toBeUndefined();
});

it("reads the startup record only after the records accepted before it are written", async () => {
  // Reloading while a tab switch was still being written brought the earlier tabs back.
  const f = await fixture();
  const first = (await f.local.listFiles())[0].fileId;
  const second = (await f.local.createDocument({ title: "二つ目" })).file.fileId;
  await f.local.saveWorkspace({ openFileIds: [first, second], activeFileId: first });
  const release = holdNextFileList(f.catalog);
  const switched = f.local.saveWorkspace({ openFileIds: [first, second], activeFileId: second });
  // The switch is now waiting for the file list; the page reloads and reads the record.
  await vi.waitFor(() => expect(f.catalog.listFiles).toHaveBeenCalled());
  const reloaded = f.local.initializeWorkspace({ initialDocument: createBlankDocument() });
  await new Promise(resolve => setTimeout(resolve, 20));
  release();
  await expect(switched).resolves.toEqual({ ok: true });
  expect((await reloaded).activeFileId).toBe(second);
});

it("loads an account's catalog once when it is asked for twice right after signing in", async () => {
  // A second request used to start a second load and drop the first; the record waiting on the first then
  // took "no catalog" for signed out and went to this computer's tabs instead of the account's.
  const f = await fixture();
  f.setActor(null);
  await f.catalog.status();
  const first = (await f.local.listFiles())[0].fileId;
  const second = (await f.local.createDocument({ title: "二つ目" })).file.fileId;
  const signedOut = { openFileIds: [first, second], activeFileId: first };
  await f.local.saveWorkspace(signedOut);
  const open = CatalogCache.open.bind(CatalogCache);
  const loads: (() => void)[] = [];
  const spy = vi.spyOn(CatalogCache, "open").mockImplementation(async (directory, actor) => {
    await new Promise<void>(resolve => loads.push(resolve));
    return open(directory, actor);
  });
  f.setActor("participant");
  let loadCount = 0;
  try {
    const recorded = f.local.saveWorkspace({ openFileIds: [first, second], activeFileId: second });
    await vi.waitFor(() => expect(loads).toHaveLength(1));
    const status = f.catalog.status();
    await new Promise(resolve => setTimeout(resolve, 20));
    while (loads.length) { loads.shift()!(); await new Promise(resolve => setTimeout(resolve, 5)); }
    await expect(recorded).resolves.toEqual({ ok: true });
    expect((await status).state).toBe("loading");
    loadCount = spy.mock.calls.length;
  } finally {
    spy.mockRestore();
    for (const load of loads) load();
  }
  // The record went to the account that was signed in when it arrived, not to this computer's tabs.
  expect((await CatalogCache.open(f.directory, "participant")).data.workspaceState).toEqual({ openFileIds: [first, second], activeFileId: second });
  expect(loadCount).toBe(1);
  f.setActor(null);
  expect(await f.local.initializeWorkspace({ initialDocument: createBlankDocument() })).toEqual(expect.objectContaining(signedOut));
});

it("waits a short while at quit for the records it has accepted", async () => {
  const f = await fixture();
  const first = (await f.local.listFiles())[0].fileId;
  const release = holdNextFileList(f.catalog);
  const recorded = f.local.saveWorkspace({ openFileIds: [first], activeFileId: first });
  try {
    await expect(f.catalog.settleWorkspaceRecords(30)).resolves.toBe(false);
    const settled = f.catalog.settleWorkspaceRecords(5_000);
    release();
    await expect(settled).resolves.toBe(true);
  } finally { release(); }
  await expect(recorded).resolves.toEqual({ ok: true });
});

it("writes signed-out records of open materials to this computer in the order they arrive", async () => {
  const f = await fixture();
  f.setActor(null);
  const first = (await f.local.listFiles())[0].fileId;
  const second = (await f.local.createDocument({ title: "二つ目" })).file.fileId;
  const startup = f.local.saveWorkspace({ openFileIds: [first, second], activeFileId: first });
  const switched = f.local.saveWorkspace({ openFileIds: [first, second], activeFileId: second });
  await expect(Promise.all([startup, switched])).resolves.toEqual([{ ok: true }, { ok: true }]);
  const restarted = new LocalSigmaDocStore(f.directory);
  expect((await restarted.initializeWorkspace({ initialDocument: createBlankDocument() })).activeFileId).toBe(second);
});

it("does not let a material made before a tab choice replace that choice when it is written after it", async () => {
  // Startup made a new material while signed out. The making waited for the ledger; meanwhile the user chose a
  // tab and the page reloaded, so nothing was left to record the screen again. The making then wrote its
  // "only the new material is open" record over the user's choice, and the next start opened only the new one.
  const f = await fixture();
  f.setActor(null);
  const first = (await f.local.listFiles())[0].fileId;
  const second = (await f.local.createDocument({ title: "二つ目" })).file.fileId;
  await f.local.saveWorkspace({ openFileIds: [first, second], activeFileId: first });
  const createLocal = (f.local as unknown as { createLocalFileFromDocument: (...args: unknown[]) => Promise<unknown> }).createLocalFileFromDocument.bind(f.local);
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const hold = vi.spyOn(f.local as unknown as { createLocalFileFromDocument: (...args: unknown[]) => Promise<unknown> }, "createLocalFileFromDocument")
    .mockImplementationOnce(async (...args) => { await held; return createLocal(...args); });
  try {
    const making = f.local.createDocument({ title: "代わりの教材" });
    await vi.waitFor(() => expect(hold).toHaveBeenCalled());
    await expect(f.local.saveWorkspace({ openFileIds: [first, second], activeFileId: second })).resolves.toEqual({ ok: true });
    // The reload reads the choice...
    expect((await f.local.initializeWorkspace({ initialDocument: createBlankDocument() })).activeFileId).toBe(second);
    release();
    const made = await making;
    expect((await f.local.listFiles()).map(file => file.fileId)).toContain(made.file.fileId);
  } finally { release(); hold.mockRestore(); }
  // ...and so does the next start, after the making has been written.
  const next = await new LocalSigmaDocStore(f.directory).initializeWorkspace({ initialDocument: createBlankDocument() });
  expect(next).toEqual(expect.objectContaining({ openFileIds: [first, second], activeFileId: second }));
});

it("does not let a tab record that failed to be written hold back a material made before it", async () => {
  // The making waited for the ledger while the user chose a tab, and that choice could not be written (the disk
  // was full once). Only a record that was written may stop older ones, so the making still records the new
  // material, as it did before records were numbered.
  const f = await fixture();
  f.setActor(null);
  const first = (await f.local.listFiles())[0].fileId;
  const second = (await f.local.createDocument({ title: "二つ目" })).file.fileId;
  await f.local.saveWorkspace({ openFileIds: [first, second], activeFileId: first });
  const createLocal = (f.local as unknown as { createLocalFileFromDocument: (...args: unknown[]) => Promise<unknown> }).createLocalFileFromDocument.bind(f.local);
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const hold = vi.spyOn(f.local as unknown as { createLocalFileFromDocument: (...args: unknown[]) => Promise<unknown> }, "createLocalFileFromDocument")
    .mockImplementationOnce(async (...args) => { await held; return createLocal(...args); });
  const workspacePath = (f.local as unknown as { workspacePath: string }).workspacePath;
  const writeFile = fs.writeFile.bind(fs);
  let failed = false;
  const write = vi.spyOn(fs, "writeFile").mockImplementation(async (...args: Parameters<typeof fs.writeFile>) => {
    if (!failed && args[0] === workspacePath) {
      failed = true;
      throw Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });
    }
    return writeFile(...args);
  });
  let made: Awaited<ReturnType<LocalSigmaDocStore["createDocument"]>>;
  try {
    const making = f.local.createDocument({ title: "代わりの教材" });
    await vi.waitFor(() => expect(hold).toHaveBeenCalled());
    expect(await f.local.saveWorkspace({ openFileIds: [first, second], activeFileId: second })).toEqual(expect.objectContaining({ ok: false }));
    expect(failed).toBe(true);
    release();
    made = await making;
  } finally { release(); hold.mockRestore(); write.mockRestore(); }
  const next = await new LocalSigmaDocStore(f.directory).initializeWorkspace({ initialDocument: createBlankDocument() });
  expect(next).toEqual(expect.objectContaining({ openFileIds: [made.file.fileId], activeFileId: made.file.fileId }));
});

it("still records a material made after the last tab record as the only open one", async () => {
  const f = await fixture();
  f.setActor(null);
  const first = (await f.local.listFiles())[0].fileId;
  await f.local.saveWorkspace({ openFileIds: [first], activeFileId: first });
  const made = await f.local.createDocument({ title: "新しい教材" });
  expect(await f.local.initializeWorkspace({ initialDocument: createBlankDocument() }))
    .toEqual(expect.objectContaining({ openFileIds: [made.file.fileId], activeFileId: made.file.fileId }));
});

it("reads the startup record again when the account changes while it is being read", async () => {
  // The record read for the first account was kept while the file list loaded; when the second account had
  // no record of its own, the first account's tabs were handed to it.
  const f = await fixture();
  const first = (await f.local.listFiles())[0].fileId;
  const second = (await f.local.createDocument({ title: "二つ目" })).file.fileId;
  f.setActor(null);
  await f.local.saveWorkspace({ openFileIds: [first, second], activeFileId: first });
  f.setActor("participant");
  await expect(f.local.saveWorkspace({ openFileIds: [first, second], activeFileId: second })).resolves.toEqual({ ok: true });
  const listFiles = f.catalog.listFiles.bind(f.catalog);
  const spy = vi.spyOn(f.catalog, "listFiles").mockImplementationOnce(async () => { f.setActor("other"); return listFiles(); });
  try {
    const read = await f.local.initializeWorkspace({ initialDocument: createBlankDocument() });
    // "other" has no record of its own, so it gets this computer's, not the first account's.
    expect(read.activeFileId).toBe(first);
  } finally { spy.mockRestore(); }
  expect((await CatalogCache.open(f.directory, "other")).data.workspaceState).toBeUndefined();
});

it("persists signed-in split layouts and prunes revoked document tabs on restart", async () => {
  const f = await fixture(); const remote = node("document");
  f.setNodes([remote]); await f.catalog.refresh();
  const files = await f.local.listFiles();
  const localId = files.find(file => !file.sharing)!.fileId;
  const remoteId = files.find(file => file.sharing)!.fileId;
  let layout = createSingleGroupWorkspaceLayout([localId, remoteId], localId);
  layout = splitWorkspaceGroupWithTab(layout, documentWorkspaceTab(remoteId).id, layout.groups[0].id, "right", "second", "split");
  await f.local.saveWorkspace({ openFileIds: [localId, remoteId], activeFileId: remoteId, layout });
  const cache = await CatalogCache.open(f.directory, "participant");
  expect(cache.data.workspaceState?.layout).toEqual(layout);
  const restored = await f.local.initializeWorkspace({ initialDocument: createBlankDocument() });
  expect(restored.layout?.groups).toHaveLength(2);
  f.setNodes([]); await f.catalog.refresh();
  const revoked = await f.local.initializeWorkspace({ initialDocument: createBlankDocument() });
  expect(revoked.layout?.groups).toHaveLength(1);
  expect(revoked.openFileIds).toEqual([localId]);
});

it("rejects viewer folder and document creation before writing intents or local files", async () => {
  const f = await fixture(); const parent = node("workspace");
  parent.role = "viewer";
  parent.capabilities.createChildren = false;
  f.setNodes([parent]); await f.catalog.refresh();
  const before = await f.local.getLocalLibrarySnapshot();
  await expect(f.local.createFolder(`catalog_${parent.id}`, "denied")).rejects.toThrow("FORBIDDEN");
  await expect(f.local.createDocument({ workspaceId: `catalog_${parent.id}`, title: "denied" })).rejects.toThrow("FORBIDDEN");
  await expect(f.local.createFileFromDocument({ workspaceId: `catalog_${parent.id}`, document: createBlankDocument("denied template") })).rejects.toThrow("FORBIDDEN");
  expect((await CatalogCache.open(f.directory, "participant")).data.creates).toEqual({});
  expect(await f.local.getLocalLibrarySnapshot()).toEqual(before);
  expect(f.request.mock.calls.some(([route]) => route === "/catalog/nodes")).toBe(false);
});

it("uses refreshed parent permission when a create races with a role downgrade", async () => {
  const f = await fixture(); const parent = node("folder");
  f.setNodes([parent]); await f.catalog.refresh();
  f.setNodes([{ ...parent, role: "viewer", revision: 2, capabilities: { ...parent.capabilities, createChildren: false } }]);
  await expect(f.local.createDocument({ workspaceId: "shared-items", folderId: `catalog_${parent.id}` })).rejects.toThrow("FORBIDDEN");
  expect((await CatalogCache.open(f.directory, "participant")).data.creates).toEqual({});
  expect(f.request.mock.calls.some(([route]) => route === "/catalog/nodes")).toBe(false);
});

it("reads a shared preview without opening a session or marking the document body cached", async () => {
  const f = await fixture(); const doc = node("document"); f.setNodes([doc]); await f.catalog.refresh();
  const file = (await f.local.listFiles()).find(value => value.sharing)!;
  f.sessions.preview = vi.fn(async () => createBlankDocument("preview"));
  expect((await f.catalog.preview(file.fileId))?.metadata.title).toBe("preview");
  expect(f.sessions.preview).toHaveBeenCalledWith(file.fileId, doc.sharedDocumentId);
  await f.catalog.preview(file.fileId, { assets: false });
  expect(f.sessions.preview).toHaveBeenLastCalledWith(file.fileId, doc.sharedDocumentId, { assets: false });
  expect(f.open).not.toHaveBeenCalled();
  const cache = await CatalogCache.open(f.directory, "participant");
  expect(cache.data.mappings[doc.id].bodyCached).not.toBe(true);
  f.setActor(null);
  expect(await f.catalog.preview(file.fileId)).toBeNull();
});

it("places owner documents without saved placement in a personal workspace, keeping incoming documents separate", async () => {
  const f = await fixture();
  const originalWorkspaceId = (await f.local.getLocalLibrarySnapshot()).workspaces[0].id;
  await f.local.withLocalLibrary(() => f.local.createWorkspace("second workspace"));
  const owned = { ...node("document"), ownerId: "participant", role: "owner" as const };
  const incoming = node("document");
  f.setNodes([owned, incoming]); await f.catalog.refresh();
  const local = await f.local.getLocalLibrarySnapshot();
  const personal = (await f.catalog.listFiles()).find(file => file.sharing?.target.catalogNodeId === owned.id)!;
  expect(personal.workspaceId).toBe(originalWorkspaceId);
  expect(personal.sharing?.placement).toBe("owned");
  const shared = await f.catalog.overview("shared-items");
  if (shared.state !== "ready") throw new Error("missing overview");
  expect(shared.overview.files.map(file => file.sharing?.target.catalogNodeId)).toEqual([incoming.id]);
  const restored = await CatalogCache.open(f.directory, "participant");
  expect(restored.project({ ...local, workspaces: [...local.workspaces].reverse() }, originalWorkspaceId).files.some(file => file.fileId === personal.fileId)).toBe(true);
});

it("deletes independently shared documents through authority before deleting their local parent folder", async () => {
  const f = await fixture();
  const initial = await f.local.getLocalLibrarySnapshot();
  const workspaceId = initial.activeWorkspaceId;
  const created = await f.local.withLocalLibrary(() => f.local.createFolder(workspaceId, "parent"));
  if (created.state !== "ready") throw new Error("Missing folder");
  const folderId = created.overview.folders[0].id;
  const fileId = initial.files[0].fileId;
  await f.local.withLocalLibrary(() => f.local.moveFileToFolder(workspaceId, fileId, folderId));
  const shared = node("document"); shared.ownerId = "participant"; shared.role = "owner"; shared.capabilities.deleteRootShare = true;
  f.sessions.bindings = () => [{ fileId, actorId: "participant", sharedDocumentId: shared.sharedDocumentId! }];
  f.setNodes([shared]); await f.catalog.refresh();
  const request = f.request.getMockImplementation()!;
  f.request.mockImplementation(async (route, body) => {
    if (route.endsWith("/stop")) { f.setNodes([]); return {}; }
    return request(route, body);
  });
  const deleted = await f.local.deleteFolder(workspaceId, folderId);
  expect(deleted.state).toBe("ready");
  expect(f.request).toHaveBeenCalledWith(`/catalog/nodes/${shared.id}/stop`, { delete: true });
  expect((await f.catalog.listFiles()).some(file => file.fileId === fileId)).toBe(false);
});

it("counts only server-confirmed locked documents for the current account", async () => {
  const f = await fixture();
  const request = f.request.getMockImplementation()!;
  f.request.mockImplementation(async (route, body) => route === "/billing/locked" ? [{ id: "locked" }] : request(route, body));
  expect(await f.catalog.lockedDocumentCount()).toBe(1);
  f.setActor(null);
  expect(await f.catalog.lockedDocumentCount()).toBe(0);
  f.setActor("participant");
  f.request.mockImplementation(async () => { f.setActor("another"); return [{ id: "old-account" }]; });
  await expect(f.catalog.lockedDocumentCount()).rejects.toThrow("ACCOUNT_CHANGED");
});

it("fetches capabilities alongside the delta, reuses them for polls, and re-reads them when forced or expired", async () => {
  const f = await fixture(); f.setNodes([node("document")]);
  let open!: () => void; const gate = new Promise<void>(resolve => { open = resolve; });
  const prior = f.sessions.request; const started: string[] = [];
  f.sessions.request = async (route, body) => { started.push(route); await gate; return prior(route, body); };
  const first = f.catalog.refresh();
  // Neither read waits for the other: one network round trip per refresh.
  await vi.waitFor(() => expect(started).toEqual(["/catalog/capabilities", "/catalog/delta"]));
  open(); await first;
  const capabilityCalls = () => f.request.mock.calls.filter(([route]) => route === "/catalog/capabilities").length;
  expect(capabilityCalls()).toBe(1);
  await f.catalog.refresh(); expect(capabilityCalls()).toBe(1);
  await f.catalog.refresh({ force: true }); expect(capabilityCalls()).toBe(2);
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(Date.now() + 31_000);
  await f.catalog.refresh(); expect(capabilityCalls()).toBe(3);
});
it("re-reads capabilities after a mutation because it can change entitlements", async () => {
  const f = await fixture(); const doc = node("document"); f.setNodes([doc]); await f.catalog.refresh();
  const capabilityCalls = () => f.request.mock.calls.filter(([route]) => route === "/catalog/capabilities").length;
  expect(capabilityCalls()).toBe(1);
  await f.catalog.renameDocument("shared-items", (await f.local.listFiles()).find(file => file.sharing)!.fileId, "renamed");
  expect(capabilityCalls()).toBe(2);
});
it("fetches shared members while the refresh is still running", async () => {
  const f = await fixture(); const doc = node("document"); f.setNodes([doc]); await f.catalog.refresh();
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  const prior = f.sessions.request; const routes: string[] = [];
  f.sessions.request = async (route, body) => { routes.push(route); if (route === "/catalog/delta") await gate; return prior(route, body); };
  const pending = f.catalog.details({ source: "shared", shared: { kind: "document", catalogNodeId: doc.id } });
  await vi.waitFor(() => expect(routes).toContain(`/catalog/nodes/${doc.id}/members`));
  expect(routes).toContain("/catalog/delta");
  release();
  expect((await pending)?.members).toEqual([]);
});
it("reports a revoked target as unavailable when the member request fails", async () => {
  const f = await fixture(); const doc = node("document"); f.setNodes([doc]); await f.catalog.refresh();
  f.setNodes([]);
  const prior = f.sessions.request;
  f.sessions.request = async (route, body) => { if (route.endsWith("/members")) throw new Error("FORBIDDEN"); return prior(route, body); };
  await expect(f.catalog.details({ source: "shared", shared: { kind: "document", catalogNodeId: doc.id } })).rejects.toThrow("TARGET_UNAVAILABLE");
});
it("stages folders parents-first but overlaps document staging and upload", async () => {
  const f = await fixture(); const raw = await f.local.getLocalLibrarySnapshot(); const workspaceId = raw.activeWorkspaceId;
  const made = await f.local.createFolder(workspaceId, "chapter");
  if (made.state !== "ready") throw new Error(made.state);
  const folderId = made.overview.folders.find(folder => folder.name === "chapter")!.id;
  for (let i = 0; i < 5; i++) await f.local.createDocument({ workspaceId, folderId, title: `doc ${i}` });
  const root = { ...node("workspace"), ownerId: "participant" };
  let inFlight = 0, peak = 0; const order: string[] = [];
  const prior = f.sessions.request;
  f.sessions.request = async (route, body) => {
    if (route === "/catalog/share/begin") return { operationId: "op", rootNodeId: root.id, state: "staging", stagedCount: 0, pendingDocumentIds: [] } as never;
    if (route === "/catalog/share/stage") {
      const item = body as { kind: string };
      order.push(item.kind); inFlight++; peak = Math.max(peak, inFlight);
      await new Promise(resolve => setTimeout(resolve, 15)); inFlight--;
      return { nodeId: randomUUID(), sharedDocumentId: item.kind === "document" ? randomUUID() : null, existing: false } as never;
    }
    if (route === "/catalog/share/complete") { f.setNodes([root]); return {} as never; }
    return prior(route, body);
  };
  await f.catalog.start({ kind: "workspace", workspaceId });
  expect(order.filter(kind => kind === "document")).toHaveLength(6);
  expect(order.lastIndexOf("folder")).toBeLessThan(order.indexOf("document"));
  expect(peak).toBeGreaterThan(1); expect(peak).toBeLessThanOrEqual(4);
  expect(f.sessions.flush).toHaveBeenCalledTimes(12);
});
it("stops staging new documents after a failure and reports the first error", async () => {
  const f = await fixture(); const raw = await f.local.getLocalLibrarySnapshot(); const workspaceId = raw.activeWorkspaceId;
  for (let i = 0; i < 8; i++) await f.local.createDocument({ workspaceId, title: `doc ${i}` });
  const root = { ...node("workspace"), ownerId: "participant" };
  let staged = 0; const prior = f.sessions.request;
  f.sessions.request = async (route, body) => {
    if (route === "/catalog/share/begin") return { operationId: "op", rootNodeId: root.id, state: "staging", stagedCount: 0, pendingDocumentIds: [] } as never;
    if (route === "/catalog/share/stage") { staged++; await new Promise(resolve => setTimeout(resolve, 5)); throw new Error("STAGING_LOST"); }
    return prior(route, body);
  };
  await expect(f.catalog.start({ kind: "workspace", workspaceId })).rejects.toThrow("STAGING_LOST");
  expect(staged).toBeLessThanOrEqual(4);
});
it("does not rewrite an unchanged catalog cache but writes every change", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "sigma-catalog-cache-")); directories.push(directory);
  const rename = vi.spyOn(fs, "rename");
  try {
    const cache = await CatalogCache.open(directory, "actor");
    await cache.save(); expect(rename).toHaveBeenCalledTimes(1);
    await cache.save(); await cache.save(); expect(rename).toHaveBeenCalledTimes(1);
    cache.data.revision = 5; await cache.save(); expect(rename).toHaveBeenCalledTimes(2);
    const reopened = await CatalogCache.open(directory, "actor");
    await reopened.save(); expect(rename).toHaveBeenCalledTimes(2);
    expect(reopened.data.revision).toBe(5);
  } finally { rename.mockRestore(); }
});
it("shares one ledger read between search overviews requested together", async () => {
  const f = await fixture();
  const read = vi.spyOn(f.local, "getLocalLibrarySnapshot");
  const [title, body] = await Promise.all([f.catalog.searchOverview(), f.catalog.searchOverview()]);
  expect(title).toBe(body);
  expect(read).toHaveBeenCalledTimes(1);
  await f.catalog.searchOverview();
  expect(read).toHaveBeenCalledTimes(2);
  // 変更の後の求めには、変更の前に読み始めた一覧を渡さない。
  const before = f.catalog.searchOverview();
  f.catalog.noteLibraryChanged();
  const after = f.catalog.searchOverview();
  expect(after).not.toBe(before);
  await Promise.all([before, after]);
  expect(read).toHaveBeenCalledTimes(4);
});

it("searches all local and shared workspaces without selecting them or downloading bodies", async () => {
  const f = await fixture();
  const first = await f.local.getWorkspaceOverview();
  if (first.state !== "ready") throw new Error();
  const second = await f.local.createWorkspace("Another workspace");
  if (second.state !== "ready") throw new Error();
  await f.local.createFolder(second.overview.activeWorkspaceId, "Nested folder");
  await f.local.getWorkspaceOverview(first.overview.activeWorkspaceId);
  const workspace = node("workspace"), folder = node("folder", workspace.id), document = node("document", folder.id);
  f.setNodes([workspace, folder, document]); await f.catalog.refresh();
  const all = await f.catalog.searchOverview();
  expect(all.workspaces.map(w => w.id)).toContain(second.overview.activeWorkspaceId);
  expect(all.folders.map(folder => folder.name)).toContain("Nested folder");
  expect(all.folders.some(item => item.sharing?.target.catalogNodeId === folder.id)).toBe(true);
  expect(all.files.some(item => item.sharing?.target.catalogNodeId === document.id)).toBe(true);
  expect(all.files.some(item => item.title === "local")).toBe(true);
  expect((await f.local.getLocalLibrarySnapshot()).activeWorkspaceId).toBe(first.overview.activeWorkspaceId);
  expect(f.open).not.toHaveBeenCalled();
  f.setActor(null);
  expect((await f.catalog.searchOverview()).files.some(item => item.sharing)).toBe(false);
});
it("resolves shared links to each account's location and rejects revoked targets", async () => {
  const f = await fixture();
  const workspace = node("workspace"), folder = node("folder", workspace.id), document = node("document", folder.id);
  f.setNodes([workspace, folder, document]); await f.catalog.refresh();
  const ref = (n: CatalogNode) => ({ kind: n.kind, catalogNodeId: n.id });
  expect(await f.catalog.openLink(ref(workspace))).toMatchObject({ workspaceId: `catalog_${workspace.id}` });
  expect(await f.catalog.openLink(ref(folder))).toMatchObject({ workspaceId: `catalog_${workspace.id}`, folderId: `catalog_${folder.id}` });
  const file = await f.catalog.openLink(ref(document));
  expect(file).toMatchObject({ workspaceId: `catalog_${workspace.id}`, fileId: expect.any(String) });
  expect((await f.catalog.searchOverview()).files.find(item => item.sharing?.target.catalogNodeId === document.id)?.fileId).toBe(file.fileId);
  f.setNodes([document]);
  expect(await f.catalog.openLink(ref(document))).toMatchObject({ workspaceId: "shared-items", fileId: file.fileId });
  f.setNodes([]);
  await expect(f.catalog.openLink(ref(document))).rejects.toThrow("TARGET_UNAVAILABLE");
  expect(f.open).not.toHaveBeenCalled();
});

it("slows unchanged visible polls, resets on explicit refresh, and stops when hidden", async () => {
  const f = await fixture();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  await f.catalog.setVisible(true);
  const scheduled = () => (f.catalog as unknown as { pollDelay: number }).pollDelay;
  expect(scheduled()).toBe(5000);
  await f.catalog.refresh();
  expect(scheduled()).toBe(10000);
  await f.catalog.refresh();
  expect(scheduled()).toBe(20000);
  await f.catalog.refresh();
  expect(scheduled()).toBe(30000);
  await f.catalog.refresh({ force: true });
  expect(scheduled()).toBe(5000);
  await f.catalog.setVisible(false);
  const count = f.request.mock.calls.length;
  await vi.advanceTimersByTimeAsync(120_000);
  expect(f.request).toHaveBeenCalledTimes(count);
});

it("persists catalog dates for unopened shared items and uses them for display and sorting without body requests", async () => {
  const f = await fixture();
  const workspace = { ...node("workspace"), createdAt: "2026-10-01T00:00:00Z", updatedAt: "2026-10-02T00:00:00Z" };
  const folder = { ...node("folder", workspace.id), createdAt: workspace.createdAt, updatedAt: "2026-10-03T00:00:00Z" };
  const older = { ...node("document", workspace.id), name: "A", createdAt: workspace.createdAt, updatedAt: "2026-10-10T09:00:00+09:00" };
  const newer = { ...node("document", workspace.id), name: "Z", createdAt: workspace.createdAt, updatedAt: "2026-10-10T01:00:00Z" };
  f.setNodes([workspace, folder, older, newer]);
  await f.catalog.refresh();
  const local = await f.local.getLocalLibrarySnapshot();
  const cache = await CatalogCache.open(f.directory, "participant");
  const project = () => cache.project(local, cache.navigationId(workspace));
  const overview = project();
  expect(overview.workspaces.find(w => w.id === cache.navigationId(workspace))).toMatchObject({ updatedAt: workspace.updatedAt });
  expect(overview.folders[0]).toMatchObject({ updatedAt: folder.updatedAt });
  const input = { folders: [], files: overview.files, sortKey: "updatedAt" as const, t: createTranslator("ja", "workspace") };
  expect(buildWorkspaceRows({ ...input, sortDirection: "desc" }).map(row => row.name)).toEqual(["Z", "A"]);
  expect(buildWorkspaceRows({ ...input, sortDirection: "asc" }).map(row => row.name)).toEqual(["A", "Z"]);
  expect(overview.files.every(file => formatDateTime(file.updatedAt, "ja").length > 0)).toBe(true);
  expect(project()).toEqual(overview);
  expect(f.open).not.toHaveBeenCalled();
  expect(f.request.mock.calls.every(([route]) => route.startsWith("/catalog/"))).toBe(true);
});

it("uses the newer valid local or catalog date and falls back to creation metadata", async () => {
  const f = await fixture();
  const local = await f.local.getLocalLibrarySnapshot();
  const file = local.files[0];
  const shared: CatalogNode = { ...node("document"), createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-02-01T00:00:00Z" };
  const cache = await CatalogCache.open(f.directory, "participant");
  cache.apply({ revision: 1, nodes: [shared], tombstones: [] });
  cache.data.mappings[shared.id].local = { kind: "document", fileId: file.fileId };
  const projected = () => cache.project(local, undefined, new Set(), true).files.find(item => item.fileId === file.fileId)!;
  file.updatedAt = "2026-01-20T00:00:00Z";
  expect(projected().updatedAt).toBe(shared.updatedAt);
  file.updatedAt = "2026-03-01T00:00:00Z";
  expect(projected().updatedAt).toBe(file.updatedAt);
  shared.updatedAt = "invalid";
  expect(projected().updatedAt).toBe(file.updatedAt);
  file.updatedAt = new Date(0).toISOString();
  file.createdAt = "";
  expect(projected().updatedAt).toBe(shared.createdAt);
  delete shared.createdAt;
  delete shared.updatedAt;
  expect(formatDateTime(projected().updatedAt, "ja")).toBe("");
});

it("lists when this device saw a shared material change, which the server's catalog does not record for edits", async () => {
  const f = await fixture();
  const shared: CatalogNode = { ...node("document"), createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-02-01T00:00:00Z" };
  f.setNodes([shared]);
  await f.catalog.refresh();
  const fileId = (await CatalogCache.open(f.directory, "participant")).navigationId(shared);
  f.setBindings([{ fileId, sharedDocumentId: shared.sharedDocumentId!, actorId: "participant" }]);
  const listed = async () => (await f.catalog.searchOverview()).files.find(file => file.fileId === fileId)!.updatedAt;
  const saved = async () => (await CatalogCache.open(f.directory, "participant")).data.mappings[shared.id].editedAt;
  const revisions = () => f.emit.mock.calls.map(([status]) => (status as { contentRevision?: number }).contentRevision).filter(Boolean);
  expect(await listed()).toBe(shared.updatedAt);

  f.contentChanged(fileId, "participant", Date.parse("2026-03-01T10:00:05Z"));
  await vi.waitFor(async () => expect(await listed()).toBe("2026-03-01T10:00:05.000Z"));
  await vi.waitFor(async () => expect(await saved()).toBe("2026-03-01T10:00:05.000Z"));
  expect(revisions()).toEqual([1]);
  // Within the minute the list shows: memory has it, the disk and the windows need not hear of it.
  f.contentChanged(fileId, "participant", Date.parse("2026-03-01T10:00:40Z"));
  await vi.waitFor(async () => expect(await listed()).toBe("2026-03-01T10:00:40.000Z"));
  expect(await saved()).toBe("2026-03-01T10:00:05.000Z");
  expect(revisions()).toEqual([1]);
  // An older time, another account's or another material's change moves nothing.
  f.contentChanged(fileId, "participant", Date.parse("2026-03-01T09:00:00Z"));
  f.contentChanged(fileId, "someone-else", Date.parse("2026-03-02T00:00:00Z"));
  f.contentChanged("file_unknown", "participant", Date.parse("2026-03-02T00:00:00Z"));
  f.contentChanged(fileId, "participant", Date.parse("2026-03-01T10:01:02Z"));
  await vi.waitFor(async () => expect(await saved()).toBe("2026-03-01T10:01:02.000Z"));
  expect(await listed()).toBe("2026-03-01T10:01:02.000Z");
  expect(revisions()).toEqual([1, 2]);
  // A later change on the server's side (a rename) is listed when the catalog says so.
  f.setNodes([{ ...shared, revision: 2, updatedAt: "2026-03-05T00:00:00Z" }]);
  await f.catalog.refresh();
  expect(await listed()).toBe("2026-03-05T00:00:00Z");
});

/**
 * The proved model's times (`formal/shared-sync/saved-times.json`, made by `Export.lean` from the model's `touched` and
 * `restart`): the list shows the time in memory, the disk keeps it only when the minute changes, and a restarted app
 * lists what the disk kept. The model proves from these rules that the listed minute never goes back.
 */
it("records, saves and restarts with the content time as the proved sync model does", async () => {
  const table = JSON.parse(await fs.readFile(path.resolve(__dirname, "../../../../formal/shared-sync/saved-times.json"), "utf8")) as {
    resolution: number; moves: { move: "change" | "restart"; at?: number; editedAt: number; editedSaved: number }[];
  };
  expect(table.resolution).toBe(LISTED_TIME_RESOLUTION_MS);
  expect(table.moves.map(move => move.move)).toContain("restart");
  const f = await fixture();
  const shared: CatalogNode = { ...node("document"), createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-02-01T00:00:00Z" };
  f.setNodes([shared]);
  await f.catalog.refresh();
  const fileId = (await CatalogCache.open(f.directory, "participant")).navigationId(shared);
  f.setBindings([{ fileId, sharedDocumentId: shared.sharedDocumentId!, actorId: "participant" }]);
  let catalog = f.catalog;
  const listed = async () => (await catalog.searchOverview()).files.find(file => file.fileId === fileId)!.updatedAt;
  const saved = async () => (await CatalogCache.open(f.directory, "participant")).data.mappings[shared.id].editedAt;
  const iso = (ms: number) => new Date(ms).toISOString();
  // The writes the catalog has asked for (the save is asked in the same turn the list's time moves).
  const written = () => (catalog as unknown as { cache?: { tail: Promise<void> } }).cache?.tail;
  for (const move of table.moves) {
    if (move.move === "change") f.contentChanged(fileId, "participant", move.at!);
    else {
      // The app quits once its catalog is on disk, and the next start reads it from there.
      catalog = new DesktopSharedCatalog(f.directory, f.local, f.sessions, f.emit);
      f.local.setLibraryAuthority(catalog.authority());
    }
    await vi.waitFor(async () => expect(await listed()).toBe(iso(move.editedAt)));
    await written();
    expect(await saved()).toBe(iso(move.editedSaved));
  }
});

it.each(["createdAt", "updatedAt"] as const)("rejects non-string %s before changing the durable catalog", async field => {
  for (const value of [null, 123, [], {}, { toString: null }]) {
    const f = await fixture(); const document = node("document");
    f.setNodes([document]); await f.catalog.refresh();
    const cache = await CatalogCache.open(f.directory, "participant");
    const before = await fs.readFile(cache.file, "utf8");
    const prior = f.sessions.request;
    f.sessions.request = async (route, body) => route === "/catalog/delta"
      ? { revision: 2, nodes: [{ ...document, revision: 2, [field]: value }], tombstones: [] } as never
      : prior(route, body);
    expect(await f.catalog.refresh()).toMatchObject({ state: "offline", error: "INVALID_CATALOG_RESPONSE" });
    expect(await fs.readFile(cache.file, "utf8")).toBe(before);
    expect((await CatalogCache.open(f.directory, "participant")).data.revision).toBe(1);
  }
});

it.each(["createdAt", "updatedAt"] as const)("ignores a non-string %s left in an older durable cache", async field => {
  const f = await fixture();
  const document = { ...node("document"), createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-02-01T00:00:00Z" };
  const cache = await CatalogCache.open(f.directory, "participant");
  cache.apply({ revision: 1, nodes: [{ ...document, [field]: { toString: null } } as unknown as CatalogNode], tombstones: [] });
  await cache.save();
  const reopened = await CatalogCache.open(f.directory, "participant");
  const overview = reopened.project(await f.local.getLocalLibrarySnapshot(), undefined, new Set(), true);
  const file = overview.files.find(item => item.fileId === reopened.navigationId(document));
  expect(file).toMatchObject({ updatedAt: field === "updatedAt" ? document.createdAt : document.updatedAt });
  expect(reopened.data.revision).toBe(1);
  expect(f.open).not.toHaveBeenCalled();
});

it("restores cached shared tabs after the last private draft was discarded", async () => {
  const f = await fixture();
  const privateFiles = await f.local.listFiles();
  const remote = node("document");
  f.setNodes([remote]);
  await f.catalog.refresh();
  const sharedFile = (await f.local.listFiles()).find(file => file.sharing)!;
  const saved = { openFileIds: [sharedFile.fileId], activeFileId: sharedFile.fileId };
  await f.local.saveWorkspace(saved);
  for (const file of privateFiles) await f.local.deleteFile(file.fileId);
  expect((await f.local.getLocalLibrarySnapshot()).files).toEqual([]);
  f.request.mockClear();

  const restarted = new LocalSigmaDocStore(f.directory);
  const catalog = new DesktopSharedCatalog(f.directory, restarted, f.sessions, () => {});
  restarted.setLibraryAuthority(catalog.authority());
  expect(await restarted.initializeWorkspace({ initialDocument: createBlankDocument() })).toEqual(saved);
  expect((await restarted.getLocalLibrarySnapshot()).files).toEqual([]);
  expect(f.request.mock.calls.some(([route]) => route.startsWith("/documents/"))).toBe(false);
});

async function ledgerEvents(directory: string): Promise<string[]> {
  const log = await fs.readFile(path.join(directory, "data/logs/ledger.log"), "utf8").catch(() => "");
  return log.split("\n").filter(Boolean).map(line => (JSON.parse(line) as { event: string }).event)
    .filter(event => event === "shared-default-create-deferred");
}

/** My first workspace, shared whole, with the material it held when sharing started. */
async function ownedSharedDefaultWorkspace(f: Awaited<ReturnType<typeof fixture>>) {
  const raw = await f.local.getLocalLibrarySnapshot();
  const workspaceId = raw.activeWorkspaceId;
  const root = { ...node("workspace"), ownerId: "participant", role: "owner" as const };
  const shared = { ...node("document", root.id), ownerId: "participant", role: "owner" as const };
  const cache = await CatalogCache.open(f.directory, "participant");
  cache.data.mappings[root.id] = { nodeId: root.id, local: { kind: "workspace", workspaceId }, workspaceId, bodyCached: false };
  cache.data.mappings[shared.id] = { nodeId: shared.id, local: { kind: "document", fileId: raw.files[0].fileId }, bodyCached: true };
  await cache.save();
  let nodes: CatalogNode[] = [root, shared];
  f.setNodes(nodes);
  const creates: { parentId: string; name: string; operationId: string }[] = [];
  const prior = f.sessions.request;
  f.sessions.request = async (route, body) => {
    if (route === "/catalog/nodes") {
      const input = body as { parentId: CatalogNodeId; name: string; operationId: string };
      creates.push(input);
      const created = { ...node("document", input.parentId), ownerId: "participant", role: "owner" as const, name: input.name };
      nodes = [...nodes, created]; f.setNodes(nodes);
      return { nodeId: created.id, sharedDocumentId: created.sharedDocumentId } as never;
    }
    return prior(route, body);
  };
  await f.catalog.refresh();
  return { workspaceId, root, sharedFileId: raw.files[0].fileId, creates, nodes: () => nodes };
}

/** The fallbacks of the public-material place (R3): none on the normal path. */
async function linkFallbacks(directory: string): Promise<string[]> {
  const log = await fs.readFile(path.join(directory, "data/logs/ledger.log"), "utf8").catch(() => "");
  return log.split("\n").filter(Boolean).map(line => (JSON.parse(line) as { event: string }).event)
    .filter(event => ["linked-material-catalog-unread", "linked-material-workspace-unmarked"].includes(event));
}
const linkCopy = (f: Awaited<ReturnType<typeof fixture>>, title: string) =>
  createLinkedMaterialFile(f.local, { document: createBlankDocument(title), recoveryIssues: [] });
const savedCatalogFile = (directory: string, actor: string) =>
  path.join(directory, `catalog-${createHash("sha256").update(actor).digest("hex")}.json`);

/** Signed in as the owner, the copy is not listed in the workspace I share, and it is on this PC in an unshared workspace. */
async function expectOutsideMyShare(f: Awaited<ReturnType<typeof fixture>>, workspaceId: string, fileId: string) {
  const shared = await f.catalog.overview(workspaceId);
  if (shared.state !== "ready") throw new Error("OVERVIEW_NOT_READY");
  expect(shared.overview.workspaces.find(workspace => workspace.id === workspaceId)?.sharing).toBeDefined();
  expect(shared.overview.files.map(file => file.fileId)).not.toContain(fileId);
  const listed = (await f.local.listFiles()).find(file => file.fileId === fileId);
  expect(listed?.workspaceId).toBeDefined();
  expect(listed?.workspaceId).not.toBe(workspaceId);
  expect(listed?.sharing).toBeUndefined();
}

it("creates a material with no place given (an import) through the catalog when my first workspace is shared", async () => {
  const f = await fixture();
  const { workspaceId, root, creates } = await ownedSharedDefaultWorkspace(f);
  const before = (await f.local.getLocalLibrarySnapshot()).files.map(file => file.fileId);
  // An imported .prt and a new material with nothing open before it both arrive without a place.
  const created = await f.local.createFileFromDocument({ document: createBlankDocument("2学期期末S3") });
  expect(creates).toEqual([expect.objectContaining({ parentId: root.id, name: "2学期期末S3" })]);
  expect(created.file.workspaceId).toBe(workspaceId);
  expect(created.file.sharing?.target.kind).toBe("document");
  expect(f.sessions.initialize).toHaveBeenCalledWith(created.file.fileId, expect.any(String), creates[0].operationId, expect.objectContaining({ metadata: expect.objectContaining({ title: "2学期期末S3" }) }));
  // Nothing was written to this PC's own library: it is not listed in the shared workspace as a private copy.
  expect((await f.local.getLocalLibrarySnapshot()).files.map(file => file.fileId)).toEqual(before);
  // The normal path uses neither fallback (MISS R3).
  await f.catalog.recoverPending();
  expect(creates).toHaveLength(1);
  expect(await ledgerEvents(f.directory)).toEqual([]);
});

it("creates a public material from a link on this PC only, even when my first workspace is shared", async () => {
  const f = await fixture();
  const { workspaceId, creates } = await ownedSharedDefaultWorkspace(f);
  const before = (await f.local.getLocalLibrarySnapshot()).files.map(file => file.fileId);
  // A material opened from the public site must not go to the shared catalog the way a no-place import does (above).
  const created = await createLinkedMaterialFile(f.local, { document: createBlankDocument("公開教材"), recoveryIssues: [] });
  expect(creates).toEqual([]);
  expect(f.request.mock.calls.some(([route]) => route === "/catalog/nodes")).toBe(false);
  expect(f.sessions.initialize).not.toHaveBeenCalled();
  expect(created.file.workspaceId).not.toBe(workspaceId);
  expect(created.file.sharing).toBeUndefined();
  // It is in this PC's own library, in the workspace made for public materials.
  const after = await f.local.getLocalLibrarySnapshot();
  expect(after.files.map(file => file.fileId)).toEqual([...before, created.file.fileId]);
  const listed = (await f.local.listFiles()).find(file => file.fileId === created.file.fileId);
  expect(listed?.workspaceId).toBe(created.file.workspaceId);
  expect(listed?.sharing).toBeUndefined();
  await f.catalog.recoverPending();
  expect(creates).toEqual([]);
  expect(await ledgerEvents(f.directory)).toEqual([]);
});

it("keeps a public material opened while signed out out of the workspace I share, after I sign in again", async () => {
  const f = await fixture();
  const { workspaceId, creates } = await ownedSharedDefaultWorkspace(f);
  // Signed out, this PC has no live catalog, but the workspace I shared keeps its id here.
  f.setActor(null);
  await f.catalog.refresh();
  const created = await linkCopy(f, "サインアウト中の公開教材");
  f.setActor("participant");
  await f.catalog.refresh();
  await expectOutsideMyShare(f, workspaceId, created.file.fileId);
  expect(creates).toEqual([]);
});

it("keeps a public material opened under another account out of the workspace I share, after I switch back", async () => {
  const f = await fixture();
  const { workspaceId, creates, nodes } = await ownedSharedDefaultWorkspace(f);
  const mine = nodes();
  // The other account's catalog does not have my share: to it, my shared workspace is just a workspace on this PC.
  f.setActor("other"); f.setNodes([]);
  await f.catalog.refresh();
  const created = await linkCopy(f, "別のアカウントで開いた公開教材");
  f.setActor("participant"); f.setNodes(mine);
  await f.catalog.refresh();
  await expectOutsideMyShare(f, workspaceId, created.file.fileId);
  expect(creates).toEqual([]);
});

it("keeps a public material opened with no saved catalog out of the workspace I share, after the catalog comes back", async () => {
  const f = await fixture();
  const { workspaceId, creates } = await ownedSharedDefaultWorkspace(f);
  f.setActor(null);
  await f.catalog.refresh();
  // My catalog is not on this PC while I open the link (cleared, or not copied yet), and comes back from a backup later.
  const file = savedCatalogFile(f.directory, "participant");
  const saved = await fs.readFile(file, "utf8");
  await fs.rm(file);
  const created = await linkCopy(f, "カタログが無いときの公開教材");
  await fs.writeFile(file, saved);
  f.setActor("participant");
  await f.catalog.refresh();
  await expectOutsideMyShare(f, workspaceId, created.file.fileId);
  expect(creates).toEqual([]);
});

it("opens a public material even when a saved catalog is broken, and leaves that file as it is", async () => {
  const f = await fixture();
  const broken = savedCatalogFile(f.directory, "past");
  await fs.writeFile(broken, "{ not a catalog");
  f.setActor(null);
  await f.catalog.refresh();
  const signedOut = await linkCopy(f, "サインアウト中に開く");
  // Signed in to the account whose catalog is broken, making the copy does not need that catalog either (it only helps).
  f.setActor("past");
  const signedIn = await linkCopy(f, "壊れたカタログのアカウントで開く");
  f.setActor(null);
  const raw = await f.local.getLocalLibrarySnapshot();
  for (const created of [signedOut, signedIn]) {
    expect(raw.files.find(file => file.fileId === created.file.fileId)?.workspaceId).toBe(created.file.workspaceId);
    expect(await f.local.loadDocument(created.file.fileId)).toMatchObject({ docId: created.document.docId });
  }
  expect(signedIn.file.workspaceId).toBe(signedOut.file.workspaceId);
  expect(await fs.readFile(broken, "utf8")).toBe("{ not a catalog");
  // Signed out nothing reads saved catalogs; signed in, the unreadable catalog is counted.
  expect(await linkFallbacks(f.directory)).toEqual(["linked-material-catalog-unread"]);
});

/** The rows of this PC's library file as written, with the mark of the workspace for public materials. */
async function libraryRows(directory: string) {
  return (JSON.parse(await fs.readFile(path.join(directory, "data", "library.json"), "utf8")) as { workspaces: { id: string; name: string; linkedMaterials?: true; deletedAt?: string }[] }).workspaces;
}
/** Every request the catalog sends from now on. */
function recordRoutes(f: Awaited<ReturnType<typeof fixture>>): string[] {
  const routes: string[] = [];
  const prior = f.sessions.request;
  f.sessions.request = async (route, body) => { routes.push(route); return prior(route, body); };
  return routes;
}
const shareRequests = (routes: string[]) => routes.filter(route => route.startsWith("/catalog/share"));

it("puts public materials only in the workspace made for them, marked on its row in this PC's library", async () => {
  const f = await fixture();
  const mine = (await f.local.getLocalLibrarySnapshot()).activeWorkspaceId;
  const first = await linkCopy(f, "1つ目");
  const second = await linkCopy(f, "2つ目");
  const dedicated = first.file.workspaceId;
  expect(dedicated).not.toBe(mine);
  expect(second.file.workspaceId).toBe(dedicated);
  expect((await libraryRows(f.directory)).filter(row => row.linkedMaterials)).toEqual([expect.objectContaining({ id: dedicated, name: "リンクから開いた教材", linkedMaterials: true })]);
  // Renamed, it keeps the mark; read again from the file (as after a restart), so does the overview the screen gets.
  await f.local.withLocalLibrary(() => f.local.renameWorkspace(dedicated, "サイトの教材"));
  expect((await libraryRows(f.directory)).filter(row => row.linkedMaterials)).toEqual([expect.objectContaining({ id: dedicated, name: "サイトの教材" })]);
  const restarted = await new LocalSigmaDocStore(f.directory).getLocalLibrarySnapshot();
  expect(restarted.workspaces.filter(workspace => workspace.linkedMaterials).map(workspace => workspace.id)).toEqual([dedicated]);
  expect(restarted.workspaces.find(workspace => workspace.id === mine)).not.toHaveProperty("linkedMaterials");
  const shown = await f.catalog.overview(dedicated);
  if (shown.state !== "ready") throw new Error("OVERVIEW_NOT_READY");
  expect(shown.overview.workspaces.find(workspace => workspace.id === dedicated)?.linkedMaterials).toBe(true);
  expect((await linkCopy(f, "3つ目")).file.workspaceId).toBe(dedicated);
  expect(await linkFallbacks(f.directory)).toEqual([]);
});

it("checks server support for 2.1 before staging a material or its workspace", async () => {
  const f = await fixture(); const raw = await f.local.getLocalLibrarySnapshot(); const file = raw.files[0];
  const document = (await f.local.loadDocument(file.fileId))!;
  const newer = { ...document, version: "2.1", content: [{ type: "pageSection", id: "page_section_shared" }, ...document.content] } as typeof document;
  expect((await f.local.saveDocument(file.fileId, newer, { expectedRevision: file.revision })).ok).toBe(true);
  const routes = recordRoutes(f);
  await expect(f.catalog.start({ kind: "document", fileId: file.fileId })).rejects.toThrow("NEWER_FORMAT_NOT_SHAREABLE");
  await expect(f.catalog.start({ kind: "workspace", workspaceId: raw.activeWorkspaceId })).rejects.toThrow("NEWER_FORMAT_NOT_SHAREABLE");
  expect(routes.filter(route => route === "/contract")).toHaveLength(2);
  expect(f.sessions.start).not.toHaveBeenCalled();
  expect(f.sessions.initialize).not.toHaveBeenCalled();
  expect(shareRequests(routes)).toEqual([]);
  expect((await CatalogCache.open(f.directory, "participant")).data.operations).toEqual({});
  // The material itself stays as it was.
  const kept = (await f.local.loadDocument(file.fileId))!;
  expect([kept.version, kept.content[0]]).toEqual(["2.1", { type: "pageSection", id: "page_section_shared" }]);
});

it("refuses to share the workspace for public materials or a folder in it, and writes and sends nothing for it", async () => {
  const f = await fixture();
  const mine = (await f.local.getLocalLibrarySnapshot()).activeWorkspaceId;
  const dedicated = (await linkCopy(f, "公開教材")).file.workspaceId;
  const made = await f.local.createFolder(dedicated, "章");
  if (made.state !== "ready") throw new Error("FOLDER_NOT_READY");
  const folderId = made.overview.folders.find(folder => folder.name === "章")!.id;
  await f.local.createDocument({ workspaceId: dedicated, folderId, title: "章の教材" });
  const routes = recordRoutes(f);
  await expect(f.catalog.start({ kind: "workspace", workspaceId: dedicated })).rejects.toThrow("LINKED_MATERIALS_NOT_SHAREABLE");
  await expect(f.catalog.start({ kind: "folder", workspaceId: dedicated, folderId })).rejects.toThrow("LINKED_MATERIALS_NOT_SHAREABLE");
  // A link opened while the share is asked for goes to the workspace as usual: there is no share for it to join.
  const [sharing, copy] = await Promise.allSettled([f.catalog.start({ kind: "workspace", workspaceId: dedicated }), linkCopy(f, "同時に開いた教材")]);
  expect(sharing).toMatchObject({ status: "rejected", reason: expect.objectContaining({ message: "LINKED_MATERIALS_NOT_SHAREABLE" }) });
  expect(copy).toMatchObject({ status: "fulfilled", value: { file: expect.objectContaining({ workspaceId: dedicated }) } });
  // Nothing of a share was sent or kept to resume later, under this account or after switching to another.
  expect(shareRequests(routes)).toEqual([]);
  expect((await CatalogCache.open(f.directory, "participant")).data.operations).toEqual({});
  f.setActor("other");
  await expect(f.catalog.start({ kind: "workspace", workspaceId: dedicated })).rejects.toThrow("LINKED_MATERIALS_NOT_SHAREABLE");
  expect(shareRequests(routes)).toEqual([]);
  expect((await libraryRows(f.directory)).find(row => row.id === dedicated)?.linkedMaterials).toBe(true);
  // Another workspace of mine is shared as before.
  f.setActor("participant");
  const root = { ...node("workspace"), ownerId: "participant", role: "owner" as const };
  const prior = f.sessions.request;
  f.sessions.request = async (route, body) => {
    if (route.startsWith("/catalog/share")) routes.push(route);
    if (route === "/catalog/share/begin") return { operationId: "op", rootNodeId: root.id, state: "staging", stagedCount: 0, pendingDocumentIds: [] } as never;
    if (route === "/catalog/share/stage") return { nodeId: randomUUID(), sharedDocumentId: (body as { kind: string }).kind === "document" ? randomUUID() : null, existing: false } as never;
    if (route === "/catalog/share/complete") { f.setNodes([root]); return {} as never; }
    return prior(route, body);
  };
  await expect(f.catalog.start({ kind: "workspace", workspaceId: mine })).resolves.toMatchObject({ target: { kind: "workspace", catalogNodeId: root.id } });
  expect(shareRequests(routes)).toEqual(expect.arrayContaining(["/catalog/share/begin", "/catalog/share/complete"]));
});

it("moves materials from the workspace for public materials to my other workspaces and folders", async () => {
  const f = await fixture();
  const mine = (await f.local.getLocalLibrarySnapshot()).activeWorkspaceId;
  const first = await linkCopy(f, "移す教材");
  const second = await linkCopy(f, "フォルダへ移す教材");
  const dedicated = first.file.workspaceId;
  const made = await f.local.createFolder(mine, "授業");
  if (made.state !== "ready") throw new Error("FOLDER_NOT_READY");
  const folderId = made.overview.folders.find(folder => folder.name === "授業")!.id;
  expect((await f.local.moveFileToWorkspace(first.file.fileId, mine)).state).toBe("ready");
  expect((await f.local.moveFileToWorkspace(second.file.fileId, mine, folderId)).state).toBe("ready");
  const files = await f.local.listFiles();
  expect(files.find(file => file.fileId === first.file.fileId)).toMatchObject({ workspaceId: mine, folderId: null });
  expect(files.find(file => file.fileId === second.file.fileId)).toMatchObject({ workspaceId: mine, folderId });
  expect(await f.local.loadDocument(first.file.fileId)).toMatchObject({ docId: first.document.docId });
  // The workspace keeps its mark and is still where the next link goes.
  expect((await linkCopy(f, "次のリンク")).file.workspaceId).toBe(dedicated);
});

it("keeps a share with the account it was asked under: switched while another window holds the ledger, it stops with ACCOUNT_CHANGED and sends nothing", async () => {
  const f = await fixture();
  const asked = (await f.local.getLocalLibrarySnapshot()).activeWorkspaceId;
  await f.catalog.refresh();
  const routes = recordRoutes(f);
  const ledger = f.local as unknown as { withLedger: (op: string, fn: () => Promise<void>) => Promise<void> };
  const held = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  // Another window holds the ledger (saving a material, say).
  const holding = ledger.withLedger("another-window", async () => { held.resolve(); await release.promise; });
  await held.promise;
  const sharing = f.catalog.start({ kind: "workspace", workspaceId: asked });
  sharing.catch(() => {});
  // Switched to another account right after asking, while anything the share waits for in the ledger is still waiting.
  f.setActor("other"); f.setNodes([]);
  await new Promise(resolve => setTimeout(resolve, 20));
  release.resolve(); await holding;
  await expect(sharing).rejects.toThrow("ACCOUNT_CHANGED");
  expect(shareRequests(routes)).toEqual([]);
  for (const actor of ["participant", "other"]) expect((await CatalogCache.open(f.directory, actor)).data.operations).toEqual({});
});

it("ignores a place record left by the earlier build of this feature, wherever it points", async () => {
  const f = await fixture();
  const { workspaceId, creates } = await ownedSharedDefaultWorkspace(f);
  const made = await f.local.createWorkspace("ふつうのワークスペース");
  if (made.state !== "ready") throw new Error("WORKSPACE_NOT_READY");
  const plain = made.overview.activeWorkspaceId;
  const record = path.join(f.directory, "data", "linked-material-place.json");
  // Restored from a backup, say: it names my shared workspace, or a workspace of mine not made for public materials.
  const copies = [];
  for (const recorded of [workspaceId, plain]) {
    await fs.writeFile(record, JSON.stringify({ workspaceId: recorded }));
    const created = await linkCopy(f, `記録の残った公開教材 ${copies.length}`);
    expect(created.file.workspaceId).not.toBe(recorded);
    copies.push(created);
  }
  const dedicated = copies[0].file.workspaceId;
  expect(copies[1].file.workspaceId).toBe(dedicated);
  expect([workspaceId, plain]).not.toContain(dedicated);
  expect((await libraryRows(f.directory)).filter(row => row.linkedMaterials).map(row => row.id)).toEqual([dedicated]);
  await expectOutsideMyShare(f, workspaceId, copies[0].file.fileId);
  const listed = await f.local.listFiles();
  for (const copy of copies) expect(listed.find(file => file.fileId === copy.file.fileId)?.workspaceId).toBe(dedicated);
  expect(creates).toEqual([]);
  expect(await linkFallbacks(f.directory)).toEqual([]);
});

it("stops using a marked workspace the catalog shows as shared, and makes a new one when the marked one is deleted", async () => {
  const f = await fixture();
  const { workspaceId, creates } = await ownedSharedDefaultWorkspace(f);
  // My shared workspace carries the mark: shared by a build that did not know it, or a library file restored from a backup.
  const libraryFile = path.join(f.directory, "data", "library.json");
  const library = JSON.parse(await fs.readFile(libraryFile, "utf8")) as { workspaces: { id: string; linkedMaterials?: true }[] };
  library.workspaces.find(workspace => workspace.id === workspaceId)!.linkedMaterials = true;
  await fs.writeFile(libraryFile, JSON.stringify(library));
  const shown = await linkCopy(f, "共有と出る");
  expect(shown.file.workspaceId).not.toBe(workspaceId);
  await expectOutsideMyShare(f, workspaceId, shown.file.fileId);
  const rows = await libraryRows(f.directory);
  expect(rows.find(row => row.id === workspaceId)).not.toHaveProperty("linkedMaterials");
  expect(rows.filter(row => row.linkedMaterials).map(row => row.id)).toEqual([shown.file.workspaceId]);
  // Counted (MISS R3): it never happens on the normal path, where the marked workspace cannot be shared.
  expect(await linkFallbacks(f.directory)).toEqual(["linked-material-workspace-unmarked"]);
  // Deleted by the user: the next link makes a new one.
  await f.local.withLocalLibrary(() => f.local.deleteWorkspace(shown.file.workspaceId));
  const afterDelete = await linkCopy(f, "消した後");
  expect([workspaceId, shown.file.workspaceId]).not.toContain(afterDelete.file.workspaceId);
  expect((await libraryRows(f.directory)).filter(row => row.linkedMaterials && !row.deletedAt).map(row => row.id)).toEqual([afterDelete.file.workspaceId]);
  expect(creates).toEqual([]);
  expect(await linkFallbacks(f.directory)).toEqual(["linked-material-workspace-unmarked"]);
});

it.each([
  ...(["participant", "other", null] as const).flatMap(actor => (["present", "missing", "broken"] as const).map(catalog => ({ actor, catalog }))),
])("keeps a public material out of the workspace I share when $actor is signed in and my saved catalog is $catalog", async ({ actor, catalog }) => {
  const f = await fixture();
  const { workspaceId, creates, nodes } = await ownedSharedDefaultWorkspace(f);
  const mine = nodes();
  const file = savedCatalogFile(f.directory, "participant");
  const saved = await fs.readFile(file, "utf8");
  // A new catalog object, as after a restart, so that it reads what is on disk now.
  const restart = () => { const next = new DesktopSharedCatalog(f.directory, f.local, f.sessions, vi.fn()); f.local.setLibraryAuthority(next.authority()); return next; };
  if (catalog === "missing") await fs.rm(file);
  if (catalog === "broken") await fs.writeFile(file, "{ not a catalog");
  f.setActor(actor); f.setNodes(actor === "participant" ? mine : []);
  const now = restart();
  if (!(actor === "participant" && catalog === "broken")) await now.refresh();
  const created = await linkCopy(f, `公開教材 ${actor} ${catalog}`);
  expect(created.file.sharing).toBeUndefined();
  // Device copies and recovered copies keep their place as before: none signed out, the catalog's choice signed in.
  if (actor === null) expect(await f.local.privateFilePlace()).toEqual({});
  else if (actor === "participant" && catalog === "broken") await expect(f.local.privateFilePlace()).rejects.toThrow();
  else expect((await f.local.privateFilePlace()).workspaceId).toBeDefined();
  // Back to my account with my catalog as it was.
  await fs.writeFile(file, saved);
  f.setActor("participant"); f.setNodes(mine);
  const back = restart();
  await back.refresh();
  const shared = await back.overview(workspaceId);
  if (shared.state !== "ready") throw new Error("OVERVIEW_NOT_READY");
  expect(shared.overview.workspaces.find(workspace => workspace.id === workspaceId)?.sharing).toBeDefined();
  expect(shared.overview.files.map(item => item.fileId)).not.toContain(created.file.fileId);
  expect(created.file.workspaceId).not.toBe(workspaceId);
  expect(creates).toEqual([]);
  expect(await linkFallbacks(f.directory)).toEqual(actor === "participant" && catalog === "broken" ? ["linked-material-catalog-unread"] : []);
});

it("does not also put a public material into an empty active workspace as its first material", async () => {
  const f = await fixture();
  const made = await f.local.createWorkspace("空のワークスペース");
  if (made.state !== "ready") throw new Error("WORKSPACE_NOT_READY");
  const empty = made.overview.activeWorkspaceId;
  // Left empty on disk (the library fills an empty active workspace at its next write).
  const libraryFile = path.join(f.directory, "data", "library.json");
  const library = JSON.parse(await fs.readFile(libraryFile, "utf8")) as { activeWorkspaceId: string; files: { workspaceId: string }[] };
  expect(library.activeWorkspaceId).toBe(empty);
  library.files = library.files.filter(file => file.workspaceId !== empty);
  await fs.writeFile(libraryFile, JSON.stringify(library));
  const created = await linkCopy(f, "空のワークスペースには入れない");
  const after = await f.local.getLocalLibrarySnapshot();
  expect(after.files.filter(file => file.title.startsWith("空のワークスペースには入れない")).map(file => file.fileId)).toEqual([created.file.fileId]);
  expect(created.file.workspaceId).not.toBe(empty);
});

it("keeps device copies and recovered copies where they went before, whatever catalogs this PC holds", async () => {
  const f = await fixture();
  const { workspaceId } = await ownedSharedDefaultWorkspace(f);
  await fs.writeFile(savedCatalogFile(f.directory, "past"), "{ not a catalog");
  // Signed in: the first workspace I do not share (made when there is none), as before.
  const signedIn = await f.local.privateFilePlace();
  expect(signedIn.workspaceId).toBeDefined();
  expect(signedIn.workspaceId).not.toBe(workspaceId);
  // Signed out there is no live catalog: no place is chosen, and saved catalogs are not read (a broken one does not stop it).
  f.setActor(null);
  await f.catalog.refresh();
  expect(await f.local.privateFilePlace()).toEqual({});
  await fs.rm(savedCatalogFile(f.directory, "participant"));
  expect(await f.local.privateFilePlace()).toEqual({});
});

it("still creates a no-place material in an unshared first workspace on this PC only", async () => {
  const f = await fixture();
  const workspace = node("workspace"); f.setNodes([workspace]); await f.catalog.refresh();
  const created = await f.local.createFileFromDocument({ document: createBlankDocument("private import") });
  expect(created.file.sharing).toBeUndefined();
  expect(f.request.mock.calls.some(([route]) => route === "/catalog/nodes")).toBe(false);
  expect((await f.local.getLocalLibrarySnapshot()).files.map(file => file.fileId)).toContain(created.file.fileId);
});

it("keeps offline and older local materials on this PC when the catalog resumes", async () => {
  const f = await fixture();
  const { workspaceId, sharedFileId, creates } = await ownedSharedDefaultWorkspace(f);
  // Made before this fix: the default place wrote straight to this PC's library.
  const stranded = await f.local.withLocalLibrary(() => f.local.createFileFromDocument({ document: createBlankDocument("取り残された教材"), workspaceId }));
  // Made while offline: kept on this PC for now instead of failing the import.
  f.setOffline(true); await f.catalog.refresh();
  const offline = await f.local.createFileFromDocument({ document: createBlankDocument("オフラインで取り込んだ教材") });
  expect(offline.file.workspaceId).not.toBe(workspaceId);
  expect(offline.file.sharing).toBeUndefined();
  // A material that was shared once and then deleted from the server keeps its mapping and stays as it is.
  const deleted = await f.local.withLocalLibrary(() => f.local.createFileFromDocument({ document: createBlankDocument("削除済みの共有教材"), workspaceId }));
  const cache = await CatalogCache.open(f.directory, "participant");
  const gone = randomUUID() as CatalogNodeId;
  cache.data.mappings[gone] = { nodeId: gone, local: { kind: "document", fileId: deleted.file.fileId }, bodyCached: true };
  await cache.save();
  // A material in a workspace I do not share stays private.
  const other = await f.local.createWorkspace("共有していない");
  if (other.state !== "ready") throw new Error("WORKSPACE_NOT_READY");
  const privateFile = await f.local.createDocument({ workspaceId: other.overview.activeWorkspaceId, title: "私だけの教材" });
  f.setOffline(false);

  const restarted = new DesktopSharedCatalog(f.directory, f.local, f.sessions, vi.fn());
  f.local.setLibraryAuthority(restarted.authority());
  await restarted.recoverPending();
  expect(creates).toEqual([]);
  for (const file of [stranded.file, offline.file]) {
    expect(f.sessions.initialize).not.toHaveBeenCalledWith(file.fileId, expect.anything(), expect.anything(), expect.anything());
    expect(await f.local.loadDocument(file.fileId)).toMatchObject({ docId: file.docId });
  }
  const persisted = await CatalogCache.open(f.directory, "participant");
  const localFiles = [stranded.file.fileId, offline.file.fileId];
  expect(Object.values(persisted.data.mappings).some(mapping =>
    mapping.local.kind === "document" && localFiles.includes(mapping.local.fileId))).toBe(false);
  const listed = await restarted.overview(workspaceId);
  if (listed.state !== "ready") throw new Error("OVERVIEW_NOT_READY");
  expect(listed.overview.files.find(file => file.fileId === sharedFileId)?.sharing?.placement).toBe("owned");
  expect(listed.overview.files.some(file => file.fileId === deleted.file.fileId)).toBe(false);
  const all = await restarted.searchOverview();
  expect(all.files.find(file => file.fileId === privateFile.file.fileId)?.sharing).toBeUndefined();
  await restarted.recoverPending();
  expect(creates).toEqual([]);
  expect(await ledgerEvents(f.directory)).toEqual(["shared-default-create-deferred"]);
});
