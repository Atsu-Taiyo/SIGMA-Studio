// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { createBlankDocument } from "@/lib/blank-document";
import { convertToSections } from "@/lib/notebook";
import { createInkLine, inkShapes, withInkShapes } from "@/lib/notebook-ink";
import { addSheet } from "@/lib/notebook-pages";
import type { OverlayShape, SigmaDocument } from "@/features/document";
import { DocumentChangeRefused } from "@/features/document-session/contracts";
import { SharedDocument } from "@/features/collaboration/model/shared-document";
import { fromBase64, toBase64 } from "@/features/collaboration/model/protocol";
import type { ObjectValue } from "@/features/collaboration/model/value";
import { RendererDocumentSession } from "@/features/collaboration/renderer/session";
import { BrowserSharedClient } from "@/features/collaboration/browser/client";
import { hasAllOf } from "@/features/collaboration/client/has-all-of";
import { callNative, nativeLinks, nativeRequest, nativeStore } from "../../shared/native";
import { draftKeeper, draftWith, withDraft } from "../../shared/draft";
import { materialSession } from "../../shared/session";

// Run from apps/desktop: pnpm exec vitest run --root ../ipad --config vitest.config.ts tests/unit
const id = "00000000-0000-4000-8000-000000000001";
const assetId = "00000000-0000-4000-8000-0000000000f1";
const alice = "00000000-0000-4000-8000-0000000000a1", bob = "00000000-0000-4000-8000-0000000000b2";
const paragraph = (text: string) => [{ id: "paragraph", type: "paragraph" as const, children: [{ type: "text" as const, text }] }];

/**
 * What the iPad's native side does (`SharedBridge.swift`), over a shared server like the one of `client.test.ts`:
 * it answers for the signed-in account only, keeps journals per account, and relays the socket as events.
 */
function nativeSide() {
  const original = createBlankDocument("Shared fixture");
  original.content = paragraph("Original");
  const server = new SharedDocument();
  server.initialize(JSON.parse(JSON.stringify(original)) as ObjectValue, { sharedDocumentId: id, epoch: 1 });
  const journals = new Map<string, string>(), held = new Set<string>(), sent: Record<string, unknown>[] = [];
  const assets = new Map<string, string>([[assetId, btoa("png-bytes")]]);
  const acknowledged = new Set<string>();
  let user: string | null = alice, offline = false, sockets = 0;
  const json = (value: unknown) => ({ status: 200, type: "application/json", body: JSON.stringify(value) });
  const channel = {
    async postMessage(message: Record<string, unknown>): Promise<unknown> {
      sent.push(message);
      const actor = message.actorId as string, method = message.method as string;
      if (["request", "asset", "socketOpen", "journalGet", "journalPut", "journalList", "journalAcquire"].includes(method) && actor !== user)
        throw new Error(user ? "ACCOUNT_CHANGED" : "AUTH_REQUIRED");
      const key = `${actor}/${message.id}`;
      switch (method) {
        case "journalGet": return journals.get(key) ?? null;
        case "journalPut": journals.set(key, message.json as string); return null;
        case "journalList": return [...journals.keys()].filter(item => item.startsWith(actor + "/")).map(item => item.slice(actor.length + 1));
        case "journalAcquire": if (held.has(key)) throw new Error("DOCUMENT_ALREADY_OPEN"); held.add(key); return null;
        case "journalRelease": held.delete(key); return null;
        case "socketOpen": return `socket-${++sockets}`;
        case "asset": {
          if (offline) throw new Error("NETWORK_UNAVAILABLE");
          const asset = (message.route as string).split("/").pop()!;
          if (message.data) { assets.set(asset, message.data as string); return { status: 200, type: "application/json", body: "{}" }; }
          return assets.has(asset) ? { status: 200, type: "image/png", data: assets.get(asset) } : { status: 404, type: "application/json", body: '{"error":"NOT_FOUND"}' };
        }
        case "request": {
          if (offline) throw new Error("NETWORK_UNAVAILABLE");
          const route = message.route as string, body = message.body ? JSON.parse(message.body as string) : undefined;
          if (route === "/catalog/delta") return json({ cursor: 1, nodes: [] });
          if (route.endsWith("/snapshot")) return json({ state: toBase64(server.snapshot()), epoch: 1, role: "editor" });
          if (route.endsWith("/sync")) return json({ update: toBase64(server.difference(fromBase64(body.vector))), role: "editor", epoch: 1 });
          if (route.endsWith("/updates")) return json({ acks: body.operations.map((operation: { operationId: string; update: string }, seq: number) => {
            if (!acknowledged.has(operation.operationId)) { server.applyUpdate(fromBase64(operation.update)); acknowledged.add(operation.operationId); }
            return { operationId: operation.operationId, seq: seq + 1 };
          }) });
          if (route.endsWith("/members")) return json([{ user_id: bob, email: "bob@example.com", role: "editor" }]);
          return { status: 403, type: "application/json", body: '{"error":"ROUTE_NOT_PERMITTED"}' };
        }
      }
      throw new Error("INVALID_REQUEST");
    },
  };
  return { server, channel, journals, sent, assets,
    signIn: (next: string | null) => { user = next; }, setOffline: (value: boolean) => { offline = value; } };
}
const clientFor = (side: ReturnType<typeof nativeSide>, actor: string) =>
  new BrowserSharedClient({ actorId: actor }, nativeStore(side.channel), nativeRequest(actor, side.channel), nativeLinks(actor, side.channel));
function edit(session: RendererDocumentSession, text: string) {
  const before = session.project(), next = structuredClone(before);
  next.content = paragraph(text);
  session.change(before, next);
}
const textOf = (doc: unknown) => (doc as SigmaDocument).content[0] && JSON.stringify((doc as SigmaDocument).content[0]);

describe("the iPad reaches the shared service through its native side", () => {
  const clients: BrowserSharedClient[] = [];
  afterEach(async () => { await Promise.all(clients.splice(0).map(client => client.close())); });

  it("keeps an offline edit in the account's journal, also across a restart, and sends it once connected", async () => {
    const side = nativeSide();
    const first = clientFor(side, alice); clients.push(first);
    const info = await first.open(id), renderer = new RendererDocumentSession(info, first.bridge);
    side.setOffline(true);
    edit(renderer, "Written in flight mode");
    await renderer.flush();
    await first.flush(info.binding.localFileId).catch(() => {});
    const journal = JSON.parse(side.journals.get(`${alice}/${id}`)!);
    expect(journal.outbox).toHaveLength(1);
    expect(textOf(side.server.project())).toContain("Original");
    // The app is killed: nothing but the journal is left.
    renderer.destroy(); await first.release(info.binding.localFileId);
    side.setOffline(false);
    const second = clientFor(side, alice); clients.push(second);
    const reopened = await second.open(id);
    expect(textOf(second.document(reopened))).toContain("Written in flight mode");
    await second.flush(reopened.binding.localFileId, true);
    expect(textOf(side.server.project())).toContain("Written in flight mode");
    expect(JSON.parse(side.journals.get(`${alice}/${id}`)!).outbox).toHaveLength(0);
  });

  it("merges concurrent edits of the same material from the desktop and the iPad", async () => {
    const side = nativeSide();
    const client = clientFor(side, alice); clients.push(client);
    const info = await client.open(id), renderer = new RendererDocumentSession(info, client.bridge);
    const unsubscribe = client.bridge.onEvent(event => renderer.receive(event));
    const before = side.server.project(), changed = structuredClone(before);
    (changed.metadata as ObjectValue).title = "Edited on the desktop";
    side.server.change(before, changed);
    edit(renderer, "Edited on the iPad");
    await renderer.flush(); await client.flush(info.binding.localFileId, true);
    expect(side.server.project()).toMatchObject({ metadata: { title: "Edited on the desktop" }, content: [{ children: [{ text: "Edited on the iPad" }] }] });
    expect(renderer.project().metadata.title).toBe("Edited on the desktop");
    unsubscribe(); renderer.destroy();
  });

  it("shows another account neither the previous account's materials nor its unsent edits, and sends them when it returns", async () => {
    const side = nativeSide();
    const client = clientFor(side, alice); clients.push(client);
    const info = await client.open(id), renderer = new RendererDocumentSession(info, client.bridge);
    side.setOffline(true);
    edit(renderer, "Alice, unsent"); await renderer.flush();
    renderer.destroy(); await client.release(info.binding.localFileId);
    side.signIn(bob); side.setOffline(false);
    // The previous account's client is refused at once, before any request.
    await expect(client.open(id)).rejects.toThrow("ACCOUNT_CHANGED");
    expect(await callNative<string[]>("journalList", { actorId: bob }, side.channel)).toEqual([]);
    const other = clientFor(side, bob); clients.push(other);
    const bobs = await other.open(id);
    expect(textOf(other.document(bobs))).toContain("Original");
    await other.release(bobs.binding.localFileId);
    side.signIn(alice);
    const back = clientFor(side, alice); clients.push(back);
    expect(await callNative<string[]>("journalList", { actorId: alice }, side.channel)).toEqual([id]);
    const again = await back.open(id);
    await back.flush(again.binding.localFileId, true);
    expect(textOf(side.server.project())).toContain("Alice, unsent");
  });

  it("lets one window write a material's journal", async () => {
    const side = nativeSide();
    const first = clientFor(side, alice), second = clientFor(side, alice); clients.push(first, second);
    const info = await first.open(id);
    await expect(second.open(id)).rejects.toThrow("DOCUMENT_ALREADY_OPEN");
    await first.release(info.binding.localFileId);
    await expect(second.open(id)).resolves.toBeTruthy();
  });

  it("fetches images through the native side and says when one is ready", async () => {
    const side = nativeSide();
    const client = clientFor(side, alice); clients.push(client);
    const info = await client.open(id);
    const ready = new Promise(resolve => client.bridge.onEvent(event => { if (event.type === "asset-ready") resolve(event); }));
    expect(client.bridge.assetUrl!(info.binding.localFileId, assetId)).toBe("");
    expect(client.bridge.assetUrl!(info.binding.localFileId, assetId)).toBe("");
    await expect(ready).resolves.toMatchObject({ assetId });
    expect(client.bridge.assetUrl!(info.binding.localFileId, assetId)).toBe(`data:image/png;base64,${btoa("png-bytes")}`);
    expect(side.sent.filter(message => message.method === "asset")).toHaveLength(1);
  });

  it("relays the socket opened natively, and stops on a restored version", async () => {
    const side = nativeSide();
    const client = clientFor(side, alice); clients.push(client);
    const info = await client.open(id), file = info.binding.localFileId;
    const statuses: string[] = [];
    client.bridge.onEvent(event => { if (event.type === "status") statuses.push(event.status); });
    client.visible(file);
    await new Promise(resolve => setTimeout(resolve, 10));
    const socketId = side.sent.find(message => message.method === "socketOpen") && "socket-1";
    expect(socketId).toBe("socket-1");
    window.dispatchEvent(new CustomEvent("sigma-shared-socket", { detail: { id: socketId, event: "open" } }));
    window.dispatchEvent(new CustomEvent("sigma-shared-socket", { detail: { id: socketId, event: "close", code: 4409 } }));
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(statuses.at(-1)).toBe("epoch-error");
    client.visible(null);
  });

  it("never puts a credential into a message to the native side", async () => {
    const side = nativeSide();
    const client = clientFor(side, alice); clients.push(client);
    const info = await client.open(id);
    await client.flush(info.binding.localFileId, true);
    expect(JSON.stringify(side.sent)).not.toMatch(/authorization|bearer|access_token|refresh_token|apikey/i);
  });
});

describe("handwriting on a shared material of 2.0", () => {
  const material = () => { const doc = createBlankDocument("Lecture"); doc.content = paragraph("Body"); return { ...doc, version: "2.0" as const }; };
  const stroke = (id: string) => ({ ...createInkLine([{ x: 10, y: 10 }, { x: 40, y: 30 }], "pen", "#111111", 2), id });
  const written = (doc: SigmaDocument, ids: string[]) => withInkShapes(doc, [...inkShapes(doc), ...ids.map(stroke)]);
  const draftFile = () => {
    const files = new Map<string, string>(), writes: string[] = [];
    return { files, writes, read: async () => files.get("draft") ?? null, write: async (json: string) => { writes.push(json); files.set("draft", json); },
      asset: async () => "data:image/png;base64,AAAA" };
  };

  it("is refused by the material and kept in the draft, stroke after stroke, in one write", async () => {
    const file = draftFile(), keeper = draftKeeper(file, "Lecture (draft)"), changes: SigmaDocument[] = [];
    const session = materialSession({ change: (_before: SigmaDocument, after: SigmaDocument) => { changes.push(after); return after; } } as never,
      change => { void keeper.keep(change); });
    const doc = material();
    expect(() => session.change(doc, written(doc, ["s1"]))).toThrow(DocumentChangeRefused);
    expect(() => session.change(doc, written(doc, ["s2"]))).toThrow(DocumentChangeRefused);
    await expect(keeper.saved()).resolves.toBe(true);
    const draft = JSON.parse(file.files.get("draft")!) as SigmaDocument;
    expect(file.writes).toHaveLength(1);
    expect(draft.version).toBe("2.1");
    expect(draft.docId).not.toBe(doc.docId);
    expect(draft.metadata.title).toBe("Lecture (draft)");
    expect(inkShapes(draft).map(shape => shape.id)).toEqual(["s1", "s2"]);
    expect(changes).toEqual([]);
    // Text still reaches the material.
    const typed = { ...doc, content: paragraph("Edited") };
    expect(session.change(doc, typed)).toBe(typed);
    expect(changes).toEqual([typed]);
  });

  it("gets a new page first as a page break too", () => {
    const changes: [SigmaDocument, SigmaDocument | undefined][] = [];
    const session = materialSession({ change: (_before: SigmaDocument, after: SigmaDocument, options?: { pages?: SigmaDocument }) => { changes.push([after, options?.pages]); return after; } } as never, () => { throw new Error("newer"); });
    const doc = material(), pages = addSheet(convertToSections(doc)), last = pages.content.at(-1)!;
    session.change(doc, { ...pages, content: [...pages.content.slice(0, -1), { ...paragraph("Next")[0], id: last.id }] }, { pages });
    const [[whole, first]] = changes;
    for (const note of [whole, first!]) {
      expect(note.version).toBe("2.0");
      expect(note.content.map(({ id, pagination }) => [id, !!pagination?.break])).toEqual([...doc.content.map(({ id }) => [id, false]), [last.id, true]]);
    }
    expect(first!.content.at(-1)).toMatchObject({ children: [] });
    // Handwriting is refused, and leaves no blank page.
    expect(() => session.change(doc, written(pages, ["s1"]), { pages })).toThrow("newer");
    expect(changes).toHaveLength(1);
  });

  it("replaces a changed stroke in the draft instead of adding it twice", () => {
    const doc = material();
    const first = draftWith(undefined, { before: doc, after: written(doc, ["s1"]) }, "Lecture");
    const moved = withInkShapes(doc, [{ ...stroke("s1"), x: 99 }]);
    const next = draftWith(first, { before: doc, after: moved }, "Lecture");
    expect(inkShapes(next)).toHaveLength(1);
    expect(inkShapes(next)[0]).toMatchObject({ id: "s1", x: 99 });
  });

  it("has the images of the material inside the draft, and says so when it cannot be written", async () => {
    const file = draftFile(), keeper = draftKeeper(file, "Lecture"), doc = material();
    const picture = { id: "picture", type: "image", x: 0, y: 0, props: { w: 10, h: 10, src: `sigma-doc-storage://${assetId}` } } as unknown as OverlayShape;
    const shown = withInkShapes(doc, [picture]);
    await keeper.keep({ before: shown, after: written(shown, ["s1"]) });
    const draft = JSON.parse(file.files.get("draft")!) as SigmaDocument;
    expect(inkShapes(draft).find(shape => shape.id === "picture")).toMatchObject({ props: { src: "data:image/png;base64,AAAA" } });
    // The material names what the draft has inside: nothing of it is new.
    expect(hasAllOf(withDraft({ ...shown, version: "2.1" }, draft), draft)).toBe(true);
    const full = draftKeeper({ ...file, write: async () => { throw new Error("JOURNAL_UNAVAILABLE"); } }, "Lecture");
    await expect(full.keep({ before: doc, after: written(doc, ["s2"]) })).resolves.toBe(false);
    await expect(full.saved()).resolves.toBe(false);
  });
});
