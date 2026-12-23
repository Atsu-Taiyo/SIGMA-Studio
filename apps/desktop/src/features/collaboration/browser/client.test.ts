import { afterEach, describe, expect, it, vi } from "vitest";
import { createBlankDocument } from "@/lib/blank-document";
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
function fixture() {
  const original = createBlankDocument("Shared fixture");
  original.content = [{ id: "paragraph", type: "paragraph", children: [{ type: "text", text: "Original" }] }];
  const server = new SharedDocument();
  server.initialize(JSON.parse(JSON.stringify(original)) as ObjectValue, { sharedDocumentId: id, epoch: 1 });
  let offline = false, role = "editor", seq = 0;
  const acknowledged = new Map<string, number>();
  const request = async <T>(route: string, body?: unknown): Promise<T> => {
    if (offline) throw new Error("offline");
    const input = body as { epoch: number; vector: string; operations: { update: string; operationId: string }[] };
    if (route.endsWith("/snapshot")) return { state: toBase64(server.snapshot()), epoch: server.identity().epoch, role } as T;
    if (route.endsWith("/sync")) return { update: toBase64(server.difference(fromBase64(input.vector))), role, epoch: server.identity().epoch } as T;
    if (route.endsWith("/updates")) {
      if (role === "viewer") throw new Error("READ_ONLY");
      return { acks: input.operations.map(operation => {
        if (!acknowledged.has(operation.operationId)) { server.applyUpdate(fromBase64(operation.update)); acknowledged.set(operation.operationId, ++seq); }
        return { operationId: operation.operationId, seq: acknowledged.get(operation.operationId) };
      }) } as T;
    }
    throw new Error("Unexpected route");
  };
  return { original, server, request, setOffline: (value: boolean) => { offline = value; }, setRole: (value: string) => { role = value; } };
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
