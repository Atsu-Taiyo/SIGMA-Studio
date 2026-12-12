import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
import { LocalSigmaDocStore } from "../local-sigma-doc-store";
import { DesktopSharedCatalog } from "./catalog";
import { catalogSessionsPort } from "./catalog-port";
import { CollaborationSessions } from "./sessions";
import { CollaborationHttpError } from "./transport";

vi.mock("electron", () => ({ safeStorage: {}, shell: {} }));

// A shared material keeps its name in its body (the journal) and in the server's catalog, which names it in the
// library. These run the real window store, document session, main-process sessions and catalog against a sharing
// server, as `DesktopEditor` and `main.ts` wire them.

type Answer = "taken" | "refused" | "lost";
const ACTOR = "owner";
const cleanups: (() => Promise<void>)[] = [];
let titles: typeof import("@/components/editor/editor-shell/shared-title-rename");
beforeEach(async () => {
  vi.resetModules();
  titles = await import("@/components/editor/editor-shell/shared-title-rename");
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

class SharingServer {
  revision = 1;
  nodes = new Map<string, CatalogNode>();
  readonly documentId = randomUUID();
  readonly body = new SharedDocument();
  /** The names asked for, in order. */
  renames: string[] = [];
  running = 0;
  mostAtOnce = 0;
  /** The catalog cannot be read (503). */
  unreadable = false;
  /** What the next renames come to; `taken` when the list is empty. `lost`: taken, but neither the answer nor the catalog can be read. */
  answers: Answer[] = [];
  /** Held renames wait for this before anything happens. */
  hold: Promise<void> | undefined;
  onRename: () => void = () => {};

  constructor(title: string) {
    this.body.initialize(JSON.parse(JSON.stringify(createBlankDocument(title))) as ObjectValue, { sharedDocumentId: this.documentId, epoch: 1 });
  }
  add(node: Partial<CatalogNode> & Pick<CatalogNode, "kind" | "name">): CatalogNode {
    const added = { id: randomUUID() as CatalogNodeId, parentId: null, ownerId: ACTOR, createdBy: ACTOR, role: "owner", state: "active", isShareRoot: !node.parentId, titleVersion: 1,
      sharedDocumentId: node.kind === "document" ? randomUUID() as SharedDocumentId : null, revision: ++this.revision,
      capabilities: { read: true, editDocument: true, createChildren: true, rename: true, move: true, deleteDescendants: true, invite: true, manageEditorViewer: true, appointAdmin: true, stopRootShare: true, deleteRootShare: true, restoreDocument: true, startHierarchyShare: true },
      ...node } as CatalogNode;
    this.nodes.set(added.id, added);
    return added;
  }
  async request(route: string, body?: unknown): Promise<unknown> {
    if (route === "/catalog/capabilities") return { hierarchySharingEnabled: true, canStartDocumentShare: true, documentShareSource: "entitlement", canStartHierarchyShare: true, hierarchyShareSource: "entitlement" };
    if (route === "/catalog/delta") {
      if (this.unreadable) throw new CollaborationHttpError("UNAVAILABLE", 503);
      const known = (body as { knownIds?: string[] }).knownIds ?? [];
      return { revision: this.revision, nodes: structuredClone([...this.nodes.values()]), tombstones: known.filter((id) => !this.nodes.has(id)).map((id) => ({ id, deleted: true, revision: this.revision })) };
    }
    const renamed = /^\/catalog\/nodes\/([^/]+)\/rename$/.exec(route);
    if (renamed) {
      const { name } = body as { name: string };
      this.renames.push(name);
      this.onRename();
      this.mostAtOnce = Math.max(this.mostAtOnce, ++this.running);
      const answer = this.answers.shift() ?? "taken";
      await this.hold;
      this.running--;
      if (answer === "refused") throw new CollaborationHttpError("INTERNAL_ERROR", 500);
      this.nodes.set(renamed[1], { ...this.nodes.get(renamed[1])!, name, revision: ++this.revision });
      if (answer === "taken") return { ok: true };
      this.unreadable = true;
      throw new TypeError("fetch failed");
    }
    const action = route.split("/")[3];
    if (action === "snapshot") return { state: toBase64(this.body.snapshot()), role: "owner", epoch: 1 };
    if (action === "sync") return { update: toBase64(this.body.difference(fromBase64((body as { vector: string }).vector))), role: "owner", epoch: 1, protocol: 1 };
    if (action === "updates") return { acks: (body as { operations: { operationId: string; update: string }[] }).operations.map((operation, index) => {
      this.body.applyUpdate(fromBase64(operation.update));
      return { operationId: operation.operationId, seq: index + 1 };
    }) };
    throw new Error(`UNEXPECTED_ROUTE ${route}`);
  }
}

/** A material named A, open in the editor, in a shared folder unless `alone` (shared on its own). */
async function openMaterial({ alone = false } = {}) {
  vi.stubEnv("SIGMA_COLLABORATION_URL", "");
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "sigma-shared-titles-"));
  cleanups.push(() => fs.rm(directory, { recursive: true, force: true, maxRetries: 5 }));
  const server = new SharingServer("A");
  const folder = server.add({ kind: "folder", name: "共有フォルダ" });
  const node = server.add({ kind: "document", name: "A", parentId: alone ? null : folder.id, sharedDocumentId: server.documentId as SharedDocumentId });

  const local = new LocalSigmaDocStore(directory);
  const open: { editor?: RendererDocumentSession } = {};
  const sessions: CollaborationSessions = new CollaborationSessions(directory, local, (event: CollaborationEvent) => {
    open.editor?.receive(event);
    if (event.type === "update") catalog.titles.recorded(event.fileId);
  });
  Object.defineProperty(sessions, "auth", { value: {
    initialize: async () => {}, cancelSignIn: () => {}, user: () => ({ id: ACTOR }),
    config: { apiUrl: "https://sync.example.test" }, authorization: async () => "Bearer fixture", accountSignal: () => new AbortController().signal,
  } });
  vi.spyOn(sessions, "request").mockImplementation((route: string, body?: unknown) => server.request(route, body) as never);
  vi.spyOn(sessions as unknown as { connect(fileId: string): Promise<void> }, "connect").mockResolvedValue();
  vi.spyOn(sessions as unknown as { needsRetry(): boolean }, "needsRetry").mockReturnValue(false);
  const catalog = new DesktopSharedCatalog(sessions.directory, local, catalogSessionsPort(sessions), () => {});
  cleanups.push(async () => { open.editor?.destroy(); catalog.close(); await sessions.close(); server.body.destroy(); });
  local.setLibraryAuthority(catalog.authority());
  local.setDocumentAuthority({ read: (id) => catalog.read(id), save: async () => undefined });
  await sessions.initialize();
  await local.initializeWorkspace({ initialDocument: createBlankDocument("ローカルの教材") });
  await catalog.refresh();
  const { fileId } = (await catalog.listFiles()).find((file) => file.sharing?.target.catalogNodeId === node.id)!;
  await catalog.read(fileId);

  /** How the next edits reach main: `never` fails there for good, as a journal that cannot be written does. */
  let write: "saved" | "late" | "never" = "saved";
  const editor = open.editor = new RendererDocumentSession(sessions.describe(fileId), {
    update: async (...args: Parameters<CollaborationBridge["update"]>) => {
      if (write === "late") throw new Error("IPC_FAILED");
      if (write === "never") vi.spyOn((sessions as unknown as { require(id: string): { journal: { append(): Promise<void> } } }).require(fileId).journal, "append").mockRejectedValue(new Error("EACCES"));
      return sessions.update(...args);
    },
    flush: (id: string) => sessions.flush(id),
  } as unknown as CollaborationBridge);
  vi.stubGlobal("window", { desktopAPI: { sharedCatalog: {
    shareTitle: (id: string, title: string) => catalog.titles.confirm(id, title),
    retryTitle: (id: string) => catalog.titles.retry(id),
  } } });

  const type = (title: string) => {
    const before = editor.project();
    editor.change(before, { ...before, metadata: { ...before.metadata, title } });
  };
  return {
    server, local, catalog, fileId, type,
    setWrite: (value: typeof write) => { write = value; },
    /** Types the name and leaves the title field, as `commitDocumentTitle` does. */
    rename: (title: string) => {
      type(title);
      const shared = titles.shareTitle(fileId, title);
      void editor.flush().catch(() => {});
      return shared;
    },
    save: () => editor.flush(),
    /** Lets a rename go that nobody waits for: the catalog runs its changes in turn, so this one comes after it. */
    settled: async () => { await new Promise((resolve) => setTimeout(resolve, 20)); await catalog.recoverPending().catch(() => {}); },
    shown: () => editor.project().metadata.title,
    recorded: () => sessions.recordedTitle(fileId),
    catalogName: () => server.nodes.get(node.id)!.name,
    failure: () => titles.getSharedTitleFailure()?.title ?? null,
    addSibling: (name: string) => server.add({ kind: "document", name, parentId: node.parentId }),
    replaceNode: (change: Partial<CatalogNode>) => server.nodes.set(node.id, { ...server.nodes.get(node.id)!, ...change, revision: ++server.revision }),
  };
}

describe("the name of a shared material in its body and in the catalog", () => {
  it("leaves the catalog alone when the body could not take the name", async () => {
    const material = await openMaterial();
    material.setWrite("never");
    void material.rename("B");
    await expect(material.save()).rejects.toThrow("EACCES");
    await material.settled();
    expect(material.server.renames).toEqual([]);
    expect([material.recorded(), material.catalogName()]).toEqual(["A", "A"]);
  });

  it("sends the name when only a later edit of the body is not saved", async () => {
    const material = await openMaterial();
    material.type("B");
    await material.save();
    material.setWrite("never");
    await titles.shareTitle(material.fileId, "B");
    expect([material.recorded(), material.catalogName()]).toEqual(["B", "B"]);
  });

  it("sends A on a retry when the server has B from a rename whose answer was lost", async () => {
    const material = await openMaterial();
    material.server.answers = ["lost"];
    await material.rename("B");
    expect(material.failure()).toBe("B");
    await material.rename("A");
    // The server has B, but this device still lists A.
    expect([material.failure(), material.catalogName()]).toEqual(["A", "B"]);
    expect((await material.catalog.listFiles()).find((file) => file.fileId === material.fileId)?.title).toBe("A");

    material.server.unreadable = false;
    await titles.retrySharedTitle(material.fileId);
    expect(material.server.renames).toEqual(["B", "A"]);
    expect([material.recorded(), material.catalogName(), material.failure()]).toEqual(["A", "A", null]);
  });

  it("gives the body and the catalog the same free name when another material took it first", async () => {
    const material = await openMaterial();
    material.addSibling("B");
    await material.rename("B");
    expect(material.server.renames).toEqual(["B-2"]);
    expect([material.recorded(), material.catalogName(), material.shown()]).toEqual(["B-2", "B-2", "B-2"]);
  });

  it("sends only the last of the names confirmed on the way, once, and waits for the user when it fails", async () => {
    const material = await openMaterial();
    const answer = Promise.withResolvers<void>();
    const sent = new Promise<void>((resolve) => { material.server.onRename = resolve; });
    material.server.hold = answer.promise;
    material.server.answers = ["taken", "refused"];
    const renames = [material.rename("B")];
    await sent;
    renames.push(material.rename("C"), material.rename("D"));
    await material.save();
    answer.resolve();
    await Promise.all(renames);
    expect(material.server.renames).toEqual(["B", "D"]);
    expect(material.failure()).toBe("D");

    await titles.retrySharedTitle(material.fileId);
    expect(material.server.renames).toEqual(["B", "D", "D"]);
    expect([material.recorded(), material.catalogName(), material.failure()]).toEqual(["D", "D", null]);
  });

  it("does not send a name the user is already typing over", async () => {
    const material = await openMaterial();
    const answer = Promise.withResolvers<void>();
    const sent = new Promise<void>((resolve) => { material.server.onRename = resolve; });
    material.server.hold = answer.promise;
    const first = material.rename("B");
    await sent;
    const second = material.rename("C");
    await material.save();
    material.type("C の続");
    await material.save();
    answer.resolve();
    await Promise.all([first, second]);
    expect(material.server.renames).toEqual(["B"]);
    await material.rename("C の続き");
    expect(material.server.renames).toEqual(["B", "C の続き"]);
    expect([material.recorded(), material.catalogName()]).toEqual(["C の続き", "C の続き"]);
  });

  it("retries with the name the body has now, not the one that failed", async () => {
    const material = await openMaterial();
    material.server.answers = ["lost"];
    await material.rename("B");
    material.server.unreadable = false;
    material.type("A");
    await material.save();
    await titles.retrySharedTitle(material.fileId);
    expect([material.recorded(), material.catalogName(), material.failure()]).toEqual(["A", "A", null]);
  });

  it.each([
    ["can no longer be renamed", (material: Awaited<ReturnType<typeof openMaterial>>) => {
      const { capabilities } = [...material.server.nodes.values()].at(-1)!;
      material.replaceNode({ capabilities: { ...capabilities, rename: false } });
    }],
    ["is gone", (material: Awaited<ReturnType<typeof openMaterial>>) => { material.server.revision++; material.server.nodes.clear(); }],
  ])("drops a failed name when the material %s", async (_condition, end) => {
    const material = await openMaterial();
    material.server.answers = ["refused"];
    await material.rename("B");
    expect(material.failure()).toBe("B");
    end(material);
    await titles.retrySharedTitle(material.fileId);
    expect(material.server.renames).toEqual(["B"]);
    expect(material.failure()).toBeNull();
  });

  it("numbers a material shared on its own by what the library shows next to it", async () => {
    const material = await openMaterial({ alone: true });
    // Shared on its own too, but listed in another place.
    const elsewhere = material.addSibling("B");
    material.server.nodes.set(elsewhere.id, { ...elsewhere, ownerId: "someone" });
    await material.rename("B");
    expect([material.recorded(), material.catalogName()]).toEqual(["B", "B"]);
    // A private material in the same place.
    await material.rename("ローカルの教材");
    expect([material.recorded(), material.catalogName()]).toEqual(["ローカルの教材-2", "ローカルの教材-2"]);
  });
});

/**
 * Every combination of what can happen to a rename. Whatever it is, the catalog ends on the name the body has on this
 * device, or the window says it does not and a retry gets it there.
 */
describe.each([
  { names: ["B"], order: "A→B" },
  { names: ["B", "A"], order: "A→B→A while B is on its way" },
  { names: ["B", "C", "D"], order: "A→B→C→D while B is on its way" },
])("$order", ({ names }) => {
  const cases = (["saved", "late", "never"] as const).flatMap((write) =>
    [["taken", "taken"], ["refused", "taken"], ["lost", "taken"], ["taken", "refused"], ["taken", "lost"], ["refused", "refused"], ["lost", "lost"]]
      .filter(([, last]) => names.length > 1 || last === "taken")
      .flatMap(([first, last]) => [false, true].map((taken) => ({ write, first: first as Answer, last: last as Answer, taken }))));

  it.each(cases)("last name $write in the journal, first request $first, next $last, name taken by another material: $taken", async ({ write, first, last, taken }) => {
    const material = await openMaterial();
    const { server } = material;
    const final = names.at(-1)!;
    const answer = Promise.withResolvers<void>();
    server.answers = [first, last];
    server.hold = answer.promise;
    if (taken) material.addSibling(final);
    // Each name is in the journal when it is sent.
    const unrecorded: string[] = [];
    let onWay = () => {};
    server.onRename = () => { if (server.renames.at(-1) !== material.recorded()) unrecorded.push(server.renames.at(-1)!); onWay(); };

    const renames: Promise<void>[] = [];
    for (const [index, name] of names.entries()) {
      if (index === names.length - 1) material.setWrite(write);
      const sent = new Promise<void>((resolve) => { onWay = resolve; });
      renames.push(material.rename(name));
      if (index === 0 && names.length > 1) await sent;
    }
    await material.save().catch(() => {});
    answer.resolve();
    // A name that is not in the journal has no answer yet.
    await Promise.all(write === "saved" ? renames : renames.slice(0, -1));
    if (write !== "saved") await material.settled();

    const check = (body: string) => {
      expect(material.recorded()).toBe(body);
      expect(server.mostAtOnce).toBeLessThanOrEqual(1);
      expect(unrecorded).toEqual([]);
      if (material.failure() === null) expect(material.catalogName()).toBe(body);
      else expect(material.failure()).toBe(body);
    };
    const settledName = (name: string) => [name, `${name}-2`].find((option) => option === material.recorded())!;
    const previous = names.length > 1 ? "B" : "A";
    // D never reached the journal: C did.
    const lastRecorded = names.length > 2 ? "C" : previous;
    check(write === "saved" ? settledName(final) : settledName(lastRecorded));

    if (write === "late") {
      material.setWrite("saved");
      await material.save();
      await Promise.all(renames);
      check(settledName(final));
    }
    // No name goes a second time on its own.
    expect(new Set(server.renames).size).toBe(server.renames.length);

    server.unreadable = false;
    server.answers = [];
    if (material.failure() !== null) await titles.retrySharedTitle(material.fileId);
    expect(material.failure()).toBeNull();
    expect(material.catalogName()).toBe(material.recorded());
    // The other material may have had the name A all along, but no rename takes a name that is in use.
    if (material.catalogName() !== "A") expect(new Set([...server.nodes.values()].map((item) => item.name)).size).toBe(server.nodes.size);
  });
});
