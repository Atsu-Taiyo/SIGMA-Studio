import { afterEach, describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";
import type { SigmaBlock, SigmaDocument } from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";
import { removeSheet } from "@/lib/notebook";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { CollaborationHttpError } from "../client/transport";
import { isSuppliedPage } from "../model/first-page";
import { SharedDocument } from "../model/shared-document";
import { fromBase64, toBase64 } from "../model/protocol";
import type { ObjectValue } from "../model/value";
import { RendererDocumentSession } from "../renderer/session";
import { BrowserSharedClient, webLinks, type SharedSocketLike } from "./client";
import type { BrowserSharedRecord, SharedBrowserStore } from "./journal";

const id = "00000000-0000-4000-8000-000000000001";
function store() {
  const records = new Map<string, BrowserSharedRecord>();
  return { records, get: async (actor: string, id: string) => structuredClone(records.get(`${actor}/${id}`)),
    put: async (record: BrowserSharedRecord) => { records.set(`${record.actorId}/${record.sharedDocumentId}`, structuredClone(record)); } } satisfies SharedBrowserStore & { records: typeof records };
}
const paragraph = (id: string, text = id): SigmaBlock => ({ id, type: "paragraph", children: [{ type: "text", text }] });
function fixture(content = [paragraph("paragraph", "Original")], version: SigmaDocument["version"] = "2.0") {
  const original = { ...createBlankDocument("Shared fixture"), version, content };
  const start = (document: SigmaDocument, epoch: number) => {
    const shared = new SharedDocument();
    shared.initialize(JSON.parse(JSON.stringify(document)) as ObjectValue, { sharedDocumentId: id, epoch });
    return shared;
  };
  let server = start(original, 1), offline = false, role = "editor", seq = 0;
  const acknowledged = new Map<string, number>();
  /** The service refuses an edit after which it could not read the document. */
  const check = ({ operationId, update }: { operationId: string; update: string }) => {
    const candidate = new SharedDocument(server.snapshot());
    try {
      candidate.applyUpdate(fromBase64(update));
      parseSigmaDocument(candidate.project());
    } catch (error) {
      throw new CollaborationHttpError("INVALID_REQUEST", 400, 0, { operationId, reason: error instanceof ZodError ? "custom@content.#" : (error as Error).message });
    } finally { candidate.destroy(); }
  };
  const request = async <T>(route: string, body?: unknown): Promise<T> => {
    if (offline) throw new Error("offline");
    const input = body as { epoch: number; vector: string; operations: { update: string; operationId: string }[] };
    if (input && input.epoch !== server.identity().epoch) throw new CollaborationHttpError("EPOCH_CHANGED", 409);
    if (route.endsWith("/snapshot")) return { state: toBase64(server.snapshot()), epoch: server.identity().epoch, role } as T;
    if (route.endsWith("/sync")) return { update: toBase64(server.difference(fromBase64(input.vector))), role, epoch: server.identity().epoch } as T;
    if (route.endsWith("/updates")) {
      if (role === "viewer") throw new Error("READ_ONLY");
      return { acks: input.operations.map(operation => {
        if (!acknowledged.has(operation.operationId)) { check(operation); server.applyUpdate(fromBase64(operation.update)); acknowledged.set(operation.operationId, ++seq); }
        return { operationId: operation.operationId, seq: acknowledged.get(operation.operationId) };
      }) } as T;
    }
    throw new Error("Unexpected route");
  };
  /** Someone put an earlier version back: from now on the service refuses every request of the former one. */
  const restore = (text: string) => { server = start({ ...original, content: [paragraph("paragraph", text)] }, server.identity().epoch + 1); };
  /** Someone moved it to a later format. The text keeps its Yjs history, as it does when a version is put back: an edit of the new version fits the former one too. */
  const moveOn = () => { server.doc.getMap("header").set("epoch", server.identity().epoch + 1); };
  /** What another person writes. It returns what everyone who is connected is told of it. `whole`: with all that was ever deleted, as the desktop app sends a new name from its list. */
  const elsewhere = (change: (document: ObjectValue) => void, whole = false) => {
    const other = new SharedDocument(server.snapshot()), vector = other.vector(), before = other.project(), after = structuredClone(before);
    let update: Uint8Array | undefined;
    other.doc.on("update", (bytes: Uint8Array) => { update = bytes; });
    change(after); other.change(before, after);
    if (whole) update = other.difference(vector);
    other.destroy(); server.applyUpdate(update!);
    return { type: "update", update: toBase64(update!), identity: { operationId: crypto.randomUUID(), actorId: "bob", kind: "manual" } };
  };
  /** Its first word on a connection. */
  const greeting = () => ({ type: "ready", clientId: "alice-1", role, epoch: server.identity().epoch, protocol: 1 });
  return { original, get server() { return server; }, request, restore, moveOn, elsewhere, greeting, setOffline: (value: boolean) => { offline = value; }, setRole: (value: string) => { role = value; } };
}
function edit(session: RendererDocumentSession, text: string) {
  const before = session.project(), next = structuredClone(before);
  next.content = [{ id: "paragraph", type: "paragraph", children: [{ type: "text", text }] }];
  session.change(before, next);
}

describe("Web connection to the existing shared-document protocol", () => {
  it("retains unsent edits when another tab attempts to open the same journal and releases ownership on leaving", async () => {
    const remote = fixture(), journal = store();
    const owned = new Set<string>();
    const exclusive = { ...journal, acquire: async (actor: string, id: string) => {
      const key = `${actor}/${id}`;
      if (owned.has(key)) throw new Error("DOCUMENT_ALREADY_OPEN");
      owned.add(key); return () => { owned.delete(key); };
    } };
    const first = new BrowserSharedClient({ actorId: "alice" }, exclusive, remote.request);
    const second = new BrowserSharedClient({ actorId: "alice" }, exclusive, remote.request);
    const info = await first.open(id), renderer = new RendererDocumentSession(info, first.bridge);
    remote.setOffline(true); edit(renderer, "Unsent in the first tab"); await renderer.flush();
    await expect(second.open(id)).rejects.toThrow("DOCUMENT_ALREADY_OPEN");
    expect(journal.records.get(`alice/${id}`)?.outbox).toHaveLength(1);
    renderer.destroy(); await first.release(info.binding.localFileId);
    remote.setOffline(false);
    const restored = await second.open(id);
    expect(second.document(restored)).toMatchObject({ content: [{ children: [{ text: "Unsent in the first tab" }] }] });
    await second.flush(restored.binding.localFileId, true);
    expect(remote.server.project()).toMatchObject({ content: [{ children: [{ text: "Unsent in the first tab" }] }] });
    await first.close(); await second.close(); remote.server.destroy();
    expect(owned.size).toBe(0);
  });
  it("sends granular Yjs edits to the same document while preserving an Electron-side change", async () => {
    const remote = fixture(), journal = store();
    const client = new BrowserSharedClient({ actorId: "alice" }, journal, remote.request);
    const info = await client.open(id), renderer = new RendererDocumentSession(info, client.bridge);
    const unsubscribe = client.bridge.onEvent(event => renderer.receive(event));
    const before = remote.server.project(), changed = structuredClone(before);
    (changed.metadata as ObjectValue).title = "Edited by Electron";
    remote.server.change(before, changed);
    edit(renderer, "Edited by Web");
    await renderer.flush(); await client.flush(info.binding.localFileId, true);
    expect(remote.server.project()).toMatchObject({ metadata: { title: "Edited by Electron" }, content: [{ children: [{ text: "Edited by Web" }] }] });
    expect(renderer.project().metadata.title).toBe("Edited by Electron");
    expect(journal.records.get(`alice/${id}`)?.outbox).toEqual([]);
    unsubscribe(); renderer.destroy(); await client.close(); remote.server.destroy();
  });
  it("tells the others what is chosen once over each connection, and keeps the connection while it stays the same", async () => {
    const remote = fixture(), sent: string[][] = [], pings: number[] = [];
    const sockets: SharedSocketLike[] = [];
    const socket = () => {
      const at = sockets.length; sent.push([]); pings.push(0);
      sockets.push({ readyState: 1, send: data => { sent[at].push(data); }, ping: () => { pings[at]++; }, close() {}, onopen: null, onmessage: null, onclose: null, onerror: null });
      return sockets[at];
    };
    const client = new BrowserSharedClient({ actorId: "alice" }, store(), remote.request, { ...webLinks("alice"), socket });
    const file = (await client.open(id)).binding.localFileId, chosen = { overlay: { selectedShapeIds: ["figure"] } };
    client.visible(file);
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    const told = (state: object | null) => JSON.stringify({ type: "awareness", state });
    for (const state of [null, null, chosen, chosen, chosen, null]) await client.bridge.presence(file, state);
    expect(sent[0]).toEqual([told(null), told(chosen), told(null)]);
    expect(pings[0]).toBe(3);
    // Another connection knows of nothing yet. A socket of a web page has no ping, and says the same again.
    client.visible(null); client.visible(file);
    await vi.waitFor(() => expect(sockets).toHaveLength(2));
    await client.bridge.presence(file, null);
    sockets[1].ping = undefined;
    await client.bridge.presence(file, null);
    expect([sent[1], pings[1]]).toEqual([[told(null), told(null)], 0]);
    await client.close(); remote.server.destroy();
  });
  it("knows of nobody once the connection has ended", async () => {
    const remote = fixture(), rosters: string[][] = [];
    let end!: SharedSocketLike;
    const client = new BrowserSharedClient({ actorId: "alice" }, store(), remote.request, { ...webLinks("alice"),
      socket: () => end = { readyState: 1, send() {}, close() {}, onopen: null, onmessage: null, onclose: null, onerror: null } });
    client.bridge.onEvent(event => { if (event.type === "roster") rosters.push(event.participants.map(({ actorId }) => actorId)); });
    client.visible((await client.open(id)).binding.localFileId);
    await vi.waitFor(() => expect(end).toBeDefined());
    const one = (actorId: string, clientId: string) => ({ actorId, clientId, role: "editor", profile: { actorId }, state: null });
    end.onmessage?.({ data: JSON.stringify({ type: "roster", ownClientId: "1", participants: [one("alice", "1"), one("bob", "2")] }) });
    end.onclose?.({ code: 1006 });
    expect(rosters).toEqual([["alice", "bob"], []]);
    await client.close(); remote.server.destroy();
  });
  it("persists unsent edits across a new browser client and retries with the same operation identity", async () => {
    const remote = fixture(), journal = store();
    let client = new BrowserSharedClient({ actorId: "alice" }, journal, remote.request);
    let info = await client.open(id), renderer = new RendererDocumentSession(info, client.bridge);
    remote.setOffline(true); edit(renderer, "Offline edit"); await renderer.flush();
    const operation = journal.records.get(`alice/${id}`)!.outbox[0].identity.operationId;
    renderer.destroy(); await client.close(); remote.setOffline(false);
    client = new BrowserSharedClient({ actorId: "alice" }, journal, remote.request);
    info = await client.open(id); renderer = new RendererDocumentSession(info, client.bridge);
    expect(renderer.project()).toMatchObject({ content: [{ children: [{ text: "Offline edit" }] }] });
    expect(journal.records.get(`alice/${id}`)!.outbox[0].identity.operationId).toBe(operation);
    await client.flush(info.binding.localFileId, true);
    expect(remote.server.project()).toMatchObject({ content: [{ children: [{ text: "Offline edit" }] }] });
    renderer.destroy(); await client.close(); remote.server.destroy();
  });
  it("goes on with the exchange once the journal can be written again, without an edit made here", async () => {
    const remote = fixture(), journal = store(), { put } = journal, client = new BrowserSharedClient({ actorId: "alice" }, journal, remote.request);
    const info = await client.open(id), file = info.binding.localFileId, renderer = new RendererDocumentSession(info, client.bridge);
    client.bridge.onEvent(event => renderer.receive(event));
    const before = remote.server.project(), changed = structuredClone(before);
    (changed.metadata as ObjectValue).title = "Edited by Electron";
    remote.server.change(before, changed);
    journal.put = async () => { throw new Error("BROWSER_JOURNAL_UNAVAILABLE"); };
    await expect(client.flush(file, true)).rejects.toThrow("BROWSER_JOURNAL_UNAVAILABLE");
    journal.put = put;
    await client.flush(file, true);
    expect([renderer.project().metadata.title, renderer.status]).toEqual(["Edited by Electron", "saved"]);
    renderer.destroy(); await client.close(); remote.server.destroy();
  });
  it("keeps viewer sessions read-only and refuses a direct write as well", async () => {
    const remote = fixture(); remote.setRole("viewer");
    const client = new BrowserSharedClient({ actorId: "viewer" }, store(), remote.request);
    const info = await client.open(id), renderer = new RendererDocumentSession(info, client.bridge);
    expect(renderer.writable).toBe(false);
    expect(() => edit(renderer, "Forbidden")).toThrow("READ_ONLY");
    await expect(client.bridge.update(info.binding.localFileId, toBase64(new Uint8Array([0, 0])), crypto.randomUUID(), "manual", 1)).rejects.toThrow("READ_ONLY");
    renderer.destroy(); await client.close(); remote.server.destroy();
  });
  it("never loads another account's local journal", async () => {
    const remote = fixture(), journal = store();
    const alice = new BrowserSharedClient({ actorId: "alice" }, journal, remote.request);
    const info = await alice.open(id), renderer = new RendererDocumentSession(info, alice.bridge);
    remote.setOffline(true); edit(renderer, "Alice private pending edit"); await renderer.flush(); renderer.destroy(); await alice.close();
    remote.setOffline(false);
    const bob = new BrowserSharedClient({ actorId: "bob" }, journal, remote.request);
    const bobInfo = await bob.open(id);
    expect(bob.document(bobInfo)).toMatchObject({ content: [{ children: [{ text: "Original" }] }] });
    expect(journal.records.get(`alice/${id}`)!.outbox).toHaveLength(1);
    await bob.close(); remote.server.destroy();
  });
  it("looks into a material without opening it or keeping anything of it", async () => {
    const remote = fixture(), journal = store();
    remote.setRole("viewer");
    const client = new BrowserSharedClient({ actorId: "alice" }, journal, remote.request);
    expect(await client.preview(id)).toMatchObject({ docId: remote.original.docId, content: [{ children: [{ text: "Original" }] }] });
    expect(journal.records.size).toBe(0);
    // It can be opened after that as any other.
    const info = await client.open(id);
    expect(client.document(info).docId).toBe(remote.original.docId);
    await client.close();
    await expect(client.preview(id)).rejects.toThrow("ACCOUNT_CHANGED");
    remote.server.destroy();
  });
  it("asks for an image whichever way it is named: by its content when the share began with it, or by a UUID when it was added later", async () => {
    const remote = fixture(), asked: string[] = [];
    vi.stubGlobal("fetch", async (address: string) => { asked.push(address); return new Response("{}", { status: 404 }); });
    const client = new BrowserSharedClient({ actorId: "alice" }, store(), remote.request);
    const info = await client.open(id), file = info.binding.localFileId;
    const names = ["9f".repeat(32), "00000000-0000-4000-8000-00000000000a"];
    for (const name of names) await expect(client.bridge.asset(file, name)).rejects.not.toThrow("INVALID_ASSET_ID");
    expect(asked).toEqual(names.map(name => `/api/collaboration/documents/${id}/assets/${name}`));
    for (const name of ["a/b", "..", ""]) await expect(client.bridge.asset(file, name)).rejects.toThrow("INVALID_ASSET_ID");
    expect(asked).toHaveLength(2);
    vi.unstubAllGlobals(); await client.close(); remote.server.destroy();
  });
  it("finishes persisting an accepted edit when the client closes immediately", async () => {
    const remote = fixture(), journal = store();
    const client = new BrowserSharedClient({ actorId: "alice" }, journal, remote.request);
    const info = await client.open(id), draft = new SharedDocument(fromBase64(info.state));
    const before = draft.project(), after = structuredClone(before);
    (after.metadata as ObjectValue).title = "Pending when closing";
    draft.change(before, after);
    remote.setOffline(true);
    const accepted = client.bridge.update(info.binding.localFileId, toBase64(draft.snapshot()), crypto.randomUUID(), "manual", 1);
    const closing = client.close();
    await accepted; await closing;
    const saved = journal.records.get(`alice/${id}`)!;
    expect(saved.outbox).toHaveLength(1);
    const recovered = new SharedDocument(fromBase64(saved.state));
    expect(recovered.project()).toMatchObject({ metadata: { title: "Pending when closing" } });
    recovered.destroy(); draft.destroy(); remote.server.destroy();
  });
});

describe("Web edits which cannot be read together with those of another person", () => {
  const page = (id: string): SigmaBlock => ({ id, type: "pageSection" });
  const edits = {
    write: (document: SigmaDocument) => ({ ...document, content: document.content.flatMap(block => block.id === "a" ? [block, paragraph("x")] : [block]) }),
    remove: (document: SigmaDocument) => removeSheet(document, "1"),
  };
  const refused = (error: unknown) => error instanceof CollaborationHttpError;
  /** The body with a bar behind each page. `+` is a page that was supplied. */
  const textOf = (shared: SharedDocument) => (shared.project() as unknown as SigmaDocument).content
    .map(({ id, type }) => type === "pageSection" ? isSuppliedPage(shared, id) ? "+|" : `${id}|` : id).join(" ");

  it.each(["write", "remove"] as const)("are saved with the first page that they need, whoever the other person is: %s", async own => {
    const others = own === "write" ? edits.remove : edits.write;
    for (const when of ["without a connection", "without a connection, and the app was closed", "at the same moment"]) {
      const remote = fixture([page("1"), paragraph("a"), page("2"), paragraph("c")], "2.1"), journal = store();
      const meet = () => {
        const before = remote.server.project();
        remote.server.change(before, JSON.parse(JSON.stringify(others(before as unknown as SigmaDocument))) as ObjectValue);
      };
      let refusals = 0, atOnce = when === "at the same moment";
      const connect = async () => {
        const client = new BrowserSharedClient({ actorId: "alice" }, journal, async <T>(route: string, body?: unknown) => {
          if (route.endsWith("/updates") && atOnce) { atOnce = false; meet(); }
          return remote.request<T>(route, body).catch(error => { if (refused(error)) refusals += 1; throw error; });
        });
        const info = await client.open(id), renderer = new RendererDocumentSession(info, client.bridge);
        const unsubscribe = client.bridge.onEvent(event => renderer.receive(event));
        return { client, info, renderer, file: info.binding.localFileId, close: async () => { unsubscribe(); renderer.destroy(); await client.close(); } };
      };
      let device = await connect();
      remote.setOffline(!atOnce);
      const before = device.renderer.project();
      device.renderer.change(before, edits[own](before));
      await device.renderer.flush();
      if (when !== "at the same moment") {
        meet();
        // What a version without this left on the device: it could not read the two, and kept its own edit alone.
        if (when.endsWith("closed")) { await device.close(); remote.setOffline(false); device = await connect(); }
        remote.setOffline(false);
      }
      await device.client.flush(device.file, true);
      expect(textOf(remote.server), when).toBe("+| x 2| c");
      expect(device.renderer.project().content, when).toEqual((remote.server.project() as unknown as SigmaDocument).content);
      expect(device.info.status, when).toBe("saved");
      expect(refusals, when).toBe(1);
      const saved = journal.records.get(`alice/${id}`)!, kept = new SharedDocument(fromBase64(saved.state));
      expect(saved.outbox, when).toEqual([]);
      expect(kept.project(), when).toEqual(remote.server.project());
      kept.destroy(); await device.close(); remote.server.destroy();
    }
  });

  it("are refused, and kept, when the service still does not take them", async () => {
    const remote = fixture([page("1"), paragraph("a")], "2.1"), journal = store(), sent: string[] = [];
    const client = new BrowserSharedClient({ actorId: "alice" }, journal, async <T>(route: string, body?: unknown) => {
      if (!route.endsWith("/updates")) return remote.request<T>(route, body);
      const [{ operationId }] = (body as { operations: { operationId: string }[] }).operations;
      sent.push(operationId);
      throw new CollaborationHttpError("INVALID_REQUEST", 400, 0, { operationId, reason: "custom@content.#" });
    });
    const info = await client.open(id), renderer = new RendererDocumentSession(info, client.bridge), before = renderer.project();
    renderer.change(before, edits.write(before));
    await renderer.flush();
    expect(info.status).toBe("sync-rejected");
    // Once as it is, and three times with what it could need, each under an id of its own.
    expect(new Set(sent).size).toBe(4);
    expect(sent).toHaveLength(4);
    expect(journal.records.get(`alice/${id}`)!.outbox.map(({ identity }) => identity.operationId)).toEqual([sent[0]]);
    renderer.destroy(); await client.close(); remote.server.destroy();
  });
});

// The browser can finish /sync before its socket has joined the room. No edit or
// tab switch should be needed to see a change accepted in that gap.
describe("Web socket catch-up", () => {
  afterEach(() => vi.unstubAllGlobals());
  function delayedConnection() {
    const sockets: DelayedSocket[] = [];
    class DelayedSocket {
      onopen?: () => void;
      onerror?: () => void;
      onclose?: (event: { code: number }) => void;
      close() {}
      constructor() { sockets.push(this); }
    }
    vi.stubGlobal("location", { origin: "https://sigma.example.test" });
    vi.stubGlobal("WebSocket", DelayedSocket);
    return sockets;
  }

  it.each(["before response", "after response", "hide and return"])("catches the peer edit: %s", async timing => {
    const sockets = delayedConnection();
    const remote = fixture(), journal = store();
    const cut = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
    let syncs = 0;
    const client = new BrowserSharedClient({ actorId: "alice" }, journal, async <T>(route: string, body?: unknown) => {
      const response = await remote.request<T>(route, body);
      if (route.endsWith("/sync") && ++syncs === 1) { cut.resolve(); await resume.promise; }
      return response;
    });
    const info = await client.open(id), file = info.binding.localFileId;
    const renderer = new RendererDocumentSession(info, client.bridge);
    const unsubscribe = client.bridge.onEvent(event => renderer.receive(event));
    try {
      client.visible(file);
      await cut.promise;
      const before = remote.server.project(), next = structuredClone(before);
      (next.metadata as ObjectValue).title = "Peer edit during handshake";
      remote.server.change(before, next);
      if (timing === "hide and return") {
        client.visible(null);
        client.visible(file);
        await vi.waitFor(() => expect(sockets).toHaveLength(2));
      }
      if (timing !== "after response") sockets.at(-1)!.onopen?.();
      resume.resolve();
      await vi.waitFor(() => expect(info.status).toBe("saved"));
      if (timing === "after response") sockets[0].onopen?.();
      await vi.waitFor(() => expect(renderer.project().metadata.title).toBe("Peer edit during handshake"));
      if (timing === "hide and return") {
        // A late event from the discarded socket must not sync or mark the new one offline.
        await sockets[0].onopen?.();
        sockets[0].onerror?.();
        expect(info.status).toBe("saved");
      }
      expect(syncs).toBe(2);
      expect(sockets).toHaveLength(timing === "hide and return" ? 2 : 1);
      const saved = new SharedDocument(fromBase64(journal.records.get(`alice/${id}`)!.state));
      try { expect(saved.title()).toBe("Peer edit during handshake"); }
      finally { saved.destroy(); }
    } finally {
      resume.resolve(); unsubscribe(); renderer.destroy(); await client.close(); remote.server.destroy();
    }
  });

  it.each([1, 2])("does not make a restored epoch writable when sync #%i returns late", async hold => {
    const sockets = delayedConnection();
    const remote = fixture(), journal = store();
    const cut = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
    let syncs = 0;
    const client = new BrowserSharedClient({ actorId: "alice" }, journal, async <T>(route: string, body?: unknown) => {
      const response = await remote.request<T>(route, body);
      if (route.endsWith("/sync") && ++syncs === hold) { cut.resolve(); await resume.promise; }
      return response;
    });
    const info = await client.open(id), file = info.binding.localFileId;
    const renderer = new RendererDocumentSession(info, client.bridge);
    const unsubscribe = client.bridge.onEvent(event => renderer.receive(event));
    try {
      client.visible(file);
      await vi.waitFor(() => expect(sockets).toHaveLength(1));
      if (hold === 2) sockets[0].onopen?.();
      await cut.promise;
      sockets[0].onclose?.({ code: 4409 });
      expect(renderer.writable).toBe(false);
      resume.resolve();
      await expect(client.flush(file, true)).rejects.toThrow("EPOCH_CHANGED");
      expect(info.status).toBe("epoch-error");
      expect(renderer.writable).toBe(false);
      expect(syncs).toBe(hold);
      await client.release(file);
      const reopened = await client.open(id);
      expect(reopened).not.toBe(info);
      expect(reopened.status).toBe("saved");
    } finally {
      resume.resolve(); unsubscribe(); renderer.destroy(); await client.close(); remote.server.destroy();
    }
  });
});

describe("a shared material which goes on to another version", () => {
  afterEach(() => vi.unstubAllGlobals());
  const words = (document: unknown) => (document as SigmaDocument).content.map(block => "children" in block ? (block.children as { text?: string }[]).map(child => child.text).join("") : "").join("|");
  /** A browser whose copies are in a list. `full`: it has no room for another one. */
  function browser() {
    const journal = store(), copies: SigmaDocument[] = [], room = { full: false };
    return { ...journal, copies, room, record: () => journal.records.get(`alice/${id}`)!, keepCopy: async (document: SigmaDocument) => {
      if (room.full) throw new DOMException("No room", "QuotaExceededError");
      copies.push(structuredClone(document));
    } };
  }
  type Browser = ReturnType<typeof browser>;
  /** What the Web before this version leaves of an edit that was not sent. It could not open the material from then on. */
  function leaveUnsent(kept: Browser, remote: ReturnType<typeof fixture>, text: string, assets: BrowserSharedRecord["assets"] = {}, change = (document: SigmaDocument) => document) {
    const shared = new SharedDocument(remote.server.snapshot()), vector = shared.vector(), before = shared.project();
    const after = change({ ...structuredClone(before) as unknown as SigmaDocument, content: [paragraph("paragraph", text)] });
    shared.change(before, JSON.parse(JSON.stringify(after)) as ObjectValue);
    kept.records.set(`alice/${id}`, { actorId: "alice", sharedDocumentId: id, epoch: 1, state: toBase64(shared.snapshot()), role: "editor", assets,
      outbox: [{ update: toBase64(shared.difference(vector)), identity: { actorId: "alice", operationId: crypto.randomUUID(), kind: "manual" } }] });
    shared.destroy();
  }
  const links = (images: Record<string, string> = {}) => ({ ...webLinks("alice"), getAsset: async (_: string, asset: string) => {
    if (!images[asset]) throw new CollaborationHttpError("ASSET_NOT_FOUND", 404);
    return images[asset];
  } });
  /** The page of the Web: a client, and the editor's session of what it shows. */
  async function page(kept: Browser, remote: ReturnType<typeof fixture>, images?: Record<string, string>) {
    class Socket {
      closed = false;
      onopen?: () => void; onmessage?: (event: { data: string }) => void; onclose?: (event: { code: number }) => void;
      constructor() { sockets.push(this); }
      close() { this.closed = true; }
      tell(...messages: object[]) { for (const message of messages) this.onmessage?.({ data: JSON.stringify(message) }); }
    }
    const sockets: Socket[] = [];
    vi.stubGlobal("location", { origin: "https://sigma.example.test" });
    vi.stubGlobal("WebSocket", Socket);
    const client = new BrowserSharedClient({ actorId: "alice" }, kept, remote.request, links(images));
    const info = await client.open(id), file = info.binding.localFileId;
    let session = new RendererDocumentSession(info, client.bridge);
    client.bridge.onEvent(event => session.receive(event));
    return {
      client, file, get session() { return session; }, sockets,
      async follow() {
        const next = await client.follow(file);
        session.destroy(); session = new RendererDocumentSession(next, client.bridge);
        client.visible(file);
        return next;
      },
      close: async () => { session.destroy(); await client.close(); },
    };
  }

  it("opens in a browser which could not open it any more, with what was not sent in a copy", async () => {
    const remote = fixture(), kept = browser();
    leaveUnsent(kept, remote, "Never sent");
    remote.restore("Put back");
    for (const visit of [1, 2]) {
      const web = await page(kept, remote);
      expect(words(web.session.project()), `${visit}`).toBe("Put back");
      expect(web.session.writable).toBe(true);
      expect(kept.copies.map(words)).toEqual(["Never sent"]);
      expect(kept.record()).toMatchObject({ epoch: 2, outbox: [] });
      await web.close();
    }
    const web = await page(kept, remote);
    edit(web.session, "Written on");
    await web.session.flush(); await web.client.flush(web.file, true);
    expect(words(remote.server.project())).toBe("Written on");
    await web.close(); remote.server.destroy();
  });

  it.each(["the copy", "the new version"])("leaves what was not sent as it is when the browser cannot store %s", async what => {
    const remote = fixture(), kept = browser(), { put } = kept;
    leaveUnsent(kept, remote, "Never sent");
    remote.restore("Put back");
    const before = structuredClone(kept.record());
    if (what === "the copy") kept.room.full = true;
    else kept.put = async () => { throw new Error("BROWSER_JOURNAL_UNAVAILABLE"); };
    await expect(page(kept, remote)).rejects.toThrow(what === "the copy" ? "No room" : "BROWSER_JOURNAL_UNAVAILABLE");
    expect(kept.record()).toEqual(before);
    kept.room.full = false; kept.put = put;
    const web = await page(kept, remote);
    expect(words(web.session.project())).toBe("Put back");
    expect(new Set(kept.copies.map(words))).toEqual(new Set(["Never sent"]));
    await web.close(); remote.server.destroy();
  });

  it("does not open on a host which has no place for a copy", async () => {
    const remote = fixture(), kept = browser();
    leaveUnsent(kept, remote, "Never sent");
    remote.restore("Put back");
    await expect(page({ ...kept, keepCopy: undefined } as unknown as Browser, remote)).rejects.toThrow("EPOCH_CHANGED");
    expect(kept.record()).toMatchObject({ epoch: 1, outbox: [{}] });
    remote.server.destroy();
  });

  it.each(["is told by the connection", "is refused"])("keeps what was written until the version changed, also in that very moment: the browser %s", async how => {
    const remote = fixture(), kept = browser(), web = await page(kept, remote);
    web.client.visible(web.file);
    await web.client.flush(web.file, true);
    remote.setOffline(true);
    edit(web.session, "Without a connection"); await web.session.flush();
    remote.setOffline(false); remote.restore("Put back");
    // The write of this one is on its way when the news comes.
    edit(web.session, "Without a connection, and in that moment");
    if (how === "is refused") await expect(web.client.flush(web.file, true)).rejects.toThrow("EPOCH_CHANGED");
    else web.sockets.at(-1)!.onclose?.({ code: 4409 });
    expect(web.session.writable).toBe(false);
    expect(await web.session.writesSaved()).toBe(true);
    expect(web.session.status).toBe("epoch-error");
    expect(web.session.syncDetail).toMatchObject({ pendingOperations: 2 });
    // Showing the page again asks for nothing more, and tells nothing else.
    const states: string[] = [], stop = web.session.subscribeStatus(() => { states.push(web.session.status); });
    web.client.visible(null); web.client.visible(web.file);
    await web.client.flush(web.file);
    expect(new Set(states)).toEqual(new Set(["epoch-error"])); stop();
    expect((await web.follow()).binding.epoch).toBe(2);
    expect(kept.copies.map(words)).toEqual(["Without a connection, and in that moment"]);
    expect(words(web.session.project())).toBe("Put back");
    edit(web.session, "Written on");
    await web.session.flush(); await web.client.flush(web.file, true);
    expect(words(remote.server.project())).toBe("Written on");
    expect(web.session.status).toBe("saved");
    await web.close(); remote.server.destroy();
  });

  it.each([
    ["before the service's first word", false], ["before the service's first word", true], ["after it", false], ["after it", true],
  ])("takes nothing of the new version into the former one when that comes %s (with all that was ever deleted: %s)", async (when, whole) => {
    const remote = fixture([paragraph("paragraph", "First"), paragraph("second", "Second")]), kept = browser(), answer = Promise.withResolvers<void>();
    let back = false;
    const web = await page(kept, { ...remote, request: async <T>(route: string, body?: unknown) => {
      if (back && route.endsWith("/sync")) await answer.promise;
      return remote.request<T>(route, body);
    } });
    web.client.visible(web.file);
    await web.client.flush(web.file, true);
    remote.setOffline(true);
    const before = web.session.project();
    web.session.change(before, { ...before, content: [before.content[0]!, paragraph("second", "Second, and what was not sent")] });
    await web.session.flush();
    remote.setOffline(false); web.client.visible(null);
    remote.moveOn(); back = true;
    web.client.visible(web.file);
    await vi.waitFor(() => expect(web.sockets).toHaveLength(2));
    const socket = web.sockets[1]!, greeting = remote.greeting(), removed = remote.elsewhere(document => { (document.content as ObjectValue[]).pop(); }, whole);
    socket.onopen?.();
    for (const message of when === "after it" ? [greeting, removed] : [removed, greeting]) {
      socket.tell(message);
      // It has been dealt with when the next one comes.
      await new Promise(resolve => setTimeout(resolve));
    }
    // It is over with that word: the answer to what the browser had asked for by then is not waited for.
    expect([web.session.status, web.session.writable, socket.closed]).toEqual(["epoch-error", false, true]);
    answer.resolve();
    await web.client.flush(web.file);
    expect(words(web.session.project())).toBe("First|Second, and what was not sent");
    expect((await web.follow()).binding.epoch).toBe(2);
    expect(kept.copies.map(words)).toEqual(["First|Second, and what was not sent"]);
    expect(words(web.session.project())).toBe("First");
    await web.client.release(web.file);
    await web.close(); remote.server.destroy();
  });

  it("waits for what is on its way into the journal, takes nothing after that, and is one step however often it is asked for", async () => {
    const remote = fixture(), kept = browser(), web = await page(kept, remote), { put } = kept, disk = Promise.withResolvers<void>();
    web.client.visible(web.file);
    await web.client.flush(web.file, true);
    kept.put = async record => { await disk.promise; await put(record); };
    edit(web.session, "On its way");
    remote.restore("Put back");
    web.sockets.at(-1)!.onclose?.({ code: 4409 });
    const following = [web.client.follow(web.file), web.client.follow(web.file)];
    // It would be in neither the copy nor the new version.
    await expect(web.client.bridge.update(web.file, "", crypto.randomUUID(), "manual", 1)).rejects.toThrow("EPOCH_CHANGED");
    disk.resolve();
    const [first, second] = await Promise.all(following);
    expect(second).toBe(first);
    expect(kept.copies.map(words)).toEqual(["On its way"]);
    expect(kept.record()).toMatchObject({ epoch: 2, outbox: [] });
    await web.close(); remote.server.destroy();
  });

  it("stays as it was when the new version cannot be had, and goes on at the next try", async () => {
    const remote = fixture(), kept = browser(), web = await page(kept, remote);
    remote.setOffline(true);
    edit(web.session, "Never sent"); await web.session.flush();
    remote.restore("Put back"); remote.setOffline(false);
    await expect(web.client.flush(web.file, true)).rejects.toThrow("EPOCH_CHANGED");
    remote.setOffline(true);
    await expect(web.follow()).rejects.toThrow("offline");
    expect([kept.copies, words(web.session.project()), web.session.status]).toEqual([[], "Never sent", "epoch-error"]);
    expect(kept.record()).toMatchObject({ epoch: 1, outbox: [{}] });
    remote.setOffline(false);
    await web.follow();
    expect([kept.copies.map(words), words(web.session.project())]).toEqual([["Never sent"], "Put back"]);
    await web.close(); remote.server.destroy();
  });

  // The page of the Web waits for the person, and says why. The app of the iPad tries again and again.
  it.each([false, true])("goes on without a place for the new version only on a host which would keep the same again each time (%s)", async repeats => {
    const remote = fixture(), kept = browser(), web = await page(kept, remote);
    remote.setOffline(true);
    edit(web.session, "Never sent"); await web.session.flush();
    remote.restore("Put back"); remote.setOffline(false);
    await expect(web.client.flush(web.file, true)).rejects.toThrow("EPOCH_CHANGED");
    const { put } = kept;
    kept.put = async () => { throw new Error("BROWSER_JOURNAL_UNAVAILABLE"); };
    const going = web.client.follow(web.file, { repeats });
    if (repeats) await expect(going).resolves.toMatchObject({ binding: { epoch: 2 } });
    else await expect(going).rejects.toThrow("BROWSER_JOURNAL_UNAVAILABLE");
    expect(kept.copies.map(words)).toEqual(["Never sent"]);
    expect(kept.record()).toMatchObject({ epoch: 1, outbox: [{}] });
    kept.put = put;
    if (repeats) await web.client.flush(web.file, true); else await web.follow();
    expect(kept.record()).toMatchObject({ epoch: 2, outbox: [] });
    await web.close(); remote.server.destroy();
  });

  it("sends what it has when the connection was ended without another version", async () => {
    const remote = fixture(), kept = browser(), web = await page(kept, remote);
    web.client.visible(web.file);
    await web.client.flush(web.file, true);
    remote.setOffline(true);
    edit(web.session, "Not sent yet"); await web.session.flush();
    remote.setOffline(false);
    web.sockets.at(-1)!.onclose?.({ code: 4409 });
    expect(web.session.status).toBe("epoch-error");
    expect((await web.follow()).binding.epoch).toBe(1);
    await web.client.flush(web.file, true);
    expect([kept.copies, words(web.session.project()), words(remote.server.project())]).toEqual([[], "Not sent yet", "Not sent yet"]);
    await web.close(); remote.server.destroy();
  });

  it("takes an edit as it comes once the service has said that the version is the one it has, and asks for what came before that", async () => {
    const remote = fixture(), kept = browser(), asked: string[] = [];
    const web = await page(kept, { ...remote, request: async <T>(route: string, body?: unknown) => { asked.push(route.split("/").at(-1)!); return remote.request<T>(route, body); } });
    const written = (title: string) => remote.elsewhere(document => { (document.metadata as ObjectValue).title = title; });
    web.client.visible(web.file);
    await web.client.flush(web.file, true);
    for (const [title, greeted] of [["Before it", false], ["After it", true]] as const) {
      asked.length = 0;
      if (greeted) web.sockets[0]!.tell(remote.greeting());
      web.sockets[0]!.tell(written(title));
      await vi.waitFor(() => expect(web.session.project().metadata.title).toBe(title));
      await vi.waitFor(() => expect(web.session.status).toBe("saved"));
      expect(asked).toEqual(greeted ? [] : ["sync"]);
    }
    await web.close(); remote.server.destroy();
  });

  it("catches edits and a new epoch without socket messages or local input, only while visible", async () => {
    const remote = fixture(), kept = browser(), web = await page(kept, remote);
    vi.useFakeTimers();
    try {
      web.client.visible(web.file);
      await web.client.flush(web.file, true);
      web.sockets[0].tell(remote.greeting());
      const change = (text: string) => remote.elsewhere(doc => { doc.content = [paragraph("paragraph", text)] as unknown as ObjectValue[]; });
      change("PC で変更");
      await vi.advanceTimersByTimeAsync(60_000);
      expect(words(web.session.project())).toBe("PC で変更");
      web.client.visible(null);
      change("別のタブを表示中");
      await vi.advanceTimersByTimeAsync(120_000);
      expect(words(web.session.project())).toBe("PC で変更");
      web.client.visible(web.file);
      await web.client.flush(web.file, true);
      expect(words(web.session.project())).toBe("別のタブを表示中");
      remote.restore("復元後");
      await vi.advanceTimersByTimeAsync(60_000);
      expect(web.session.status).toBe("epoch-error");
      expect(web.session.writable).toBe(false);
    } finally {
      await web.close(); remote.server.destroy(); vi.useRealTimers();
    }
  });

  it("goes on after an edit which it cannot read, and can be left", async () => {
    const remote = fixture(), kept = browser(), web = await page(kept, remote);
    web.client.visible(web.file);
    await web.client.flush(web.file, true);
    const unreadable = (title: string) => ({ ...remote.elsewhere(document => { (document.metadata as ObjectValue).title = title; }), update: "" });
    web.sockets[0]!.tell(remote.greeting(), unreadable("Written there"));
    await vi.waitFor(() => expect(web.session.status).toBe("save-error"));
    await web.client.flush(web.file, true);
    expect([web.session.project().metadata.title, web.session.status]).toEqual(["Written there", "saved"]);
    web.sockets[0]!.tell(unreadable("Written once more"));
    await vi.waitFor(() => expect(web.session.status).toBe("save-error"));
    await web.client.release(web.file);
    await web.close(); remote.server.destroy();
  });

  it("puts the images into the copy, and does not send one which belongs to it", async () => {
    const remote = fixture(), kept = browser(), picture = (name: string) => `data:image/png;base64,${btoa(name)}`;
    const image = (name: string, src: string) => ({ id: name, type: "image", props: { w: 20, h: 10, name, isAnimated: false, mimeType: "image/png", fileSize: 8, src } });
    leaveUnsent(kept, remote, "Never sent", { mine: { source: picture("mine"), pending: true }, seen: { source: picture("seen"), pending: false } }, document => {
      const overlay = document.pageLayout!.overlay ??= { overlaySnapshot: { version: 1, shapes: [], assets: {} } };
      for (const name of ["mine", "seen", "theirs", "gone"]) {
        overlay.overlaySnapshot!.shapes.push({ id: `shape-${name}`, type: "image", x: 10, y: 20, props: { assetId: name, w: 20, h: 10 } } as never);
        overlay.overlaySnapshot!.assets[name] = image(name, `sigma-doc-storage://${name}`) as never;
      }
      return document;
    });
    // The person may only look at it from now on: an image that is sent would be refused, and stop everything else.
    remote.restore("Put back"); remote.setRole("viewer");
    const sent: string[] = [];
    vi.stubGlobal("fetch", async (address: string) => { sent.push(address); return new Response("{}", { status: 403 }); });
    const web = await page(kept, remote, { theirs: picture("theirs") });
    const assets = kept.copies[0]!.pageLayout!.overlay!.overlaySnapshot!.assets;
    expect(Object.fromEntries(Object.entries(assets).map(([name, asset]) => [name, (asset.props as { src: string }).src]))).toEqual({
      mine: picture("mine"), seen: picture("seen"), theirs: picture("theirs"), gone: "sigma-doc-storage://gone",
    });
    expect(Object.keys(kept.record().assets)).toEqual(["seen"]);
    await web.client.flush(web.file, true);
    expect([sent, web.session.status]).toEqual([[], "saved"]);
    await web.close(); remote.server.destroy();
  });

  it.each(["while the new one is stored", "after that"])("does not bring the former version back into the journal with an image which arrives %s", async when => {
    const remote = fixture(), kept = browser(), late = Promise.withResolvers<string>(), web = await page(kept, remote), picture = "data:image/png;base64,AAAA";
    web.client.visible(web.file);
    await web.client.flush(web.file, true);
    vi.spyOn((web.client as unknown as { links: ReturnType<typeof links> }).links, "getAsset").mockReturnValueOnce(late.promise);
    const image = web.client.bridge.asset(web.file, "picture");
    remote.restore("Put back");
    await expect(web.client.flush(web.file, true)).rejects.toThrow("EPOCH_CHANGED");
    // The browser writes in the order in which it was asked to.
    const { put } = kept, disk = Promise.withResolvers<void>(), asked: number[] = [];
    let writes = disk.promise;
    kept.put = record => { asked.push(record.epoch); return writes = writes.then(() => put(record)); };
    const following = web.follow();
    await vi.waitFor(() => expect(asked).toEqual([2]));
    if (when === "after that") {
      disk.resolve(); await following;
      // The connection is another one too, and what the new version writes by itself is written.
      expect(web.sockets.map(socket => socket.closed)).toEqual([true, false]);
      await web.client.flush(web.file, true);
    }
    late.resolve(picture);
    await new Promise(resolve => setTimeout(resolve));
    disk.resolve(); await following;
    await expect(image).resolves.toBe(picture);
    expect(new Set(asked)).toEqual(new Set([2]));
    expect(kept.record()).toMatchObject({ epoch: 2, outbox: [] });
    await web.close(); remote.server.destroy();
  });
});
