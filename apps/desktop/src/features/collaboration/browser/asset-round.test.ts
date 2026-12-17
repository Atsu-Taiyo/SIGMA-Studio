import { afterEach, expect, it, vi } from "vitest";
import { createBlankDocument } from "@/lib/blank-document";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { CollaborationHttpError } from "../client/transport";
import { fromBase64, toBase64 } from "../model/protocol";
import { SharedDocument } from "../model/shared-document";
import { RendererDocumentSession } from "../renderer/session";
import { BrowserSharedClient } from "./client";
import type { BrowserSharedRecord } from "./journal";

const room = "00000000-0000-4000-8000-000000000001";
const image = (i: number) => `data:image/png;base64,${btoa("fixture" + i)}`;
afterEach(() => vi.unstubAllGlobals());

function paste(session: RendererDocumentSession, i: number) {
  const before = session.project(), after = structuredClone(before);
  const layer = after.pageLayout!.overlay ??= { overlaySnapshot: { version: 1, shapes: [], assets: {} } };
  const { shapes, assets } = layer.overlaySnapshot!;
  shapes.push({ id: "picture" + i, type: "image", x: 10, y: 20, props: { assetId: "asset" + i, w: 20, h: 10 } });
  assets["asset" + i] = { id: "asset" + i, type: "image", props: {
    w: 20, h: 10, name: "picture.png", isAnimated: false, mimeType: "image/png", fileSize: 8, src: image(i),
  } };
  session.change(before, after);
}

// Gates stop ordinary requests at a known point, not at an assumed retry delay.
// Like a shared room, refuse a document referring to an image that isn't on the server.
it.each(["text POST", "image PUT", "image POST", "lost reply"] as const)(
  "uploads images pasted during %s before publishing their edits, also after reopen", async timing => {
    const base = createBlankDocument("material");
    const server = new SharedDocument();
    server.initialize(JSON.parse(JSON.stringify(base)), { sharedDocumentId: room, epoch: 1 });
    const cut = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
    const bytes = new Map<string, string>(), puts: string[] = [], posts: string[] = [], rejected: string[] = [];
    const committed = new Map<string, number>();
    let awaiting = true;
    const gate = async () => { if (awaiting) { awaiting = false; cut.resolve(); await resume.promise; } };
    const fetch = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url.startsWith("data:")) return fetch(url);
      expect(init?.method).toBe("PUT");
      if (timing === "image PUT") await gate();
      const id = url.split("/").at(-1)!;
      bytes.set(id, await (init!.body as Blob).text()); puts.push(id);
      return new Response(null, { status: 204, headers: { "x-sigma-actor": "alice" } });
    });
    const request = async <T>(path: string, body?: unknown): Promise<T> => {
      const input = body as { vector: string; operations: { operationId: string; update: string }[] };
      if (path.endsWith("/snapshot")) return { epoch: 1, role: "editor", state: toBase64(server.snapshot()) } as T;
      if (path.endsWith("/sync")) return { epoch: 1, role: "editor", update: toBase64(server.difference(fromBase64(input.vector))) } as T;
      expect(path).toMatch(/\/updates$/);
      const [op] = input.operations; posts.push(op.operationId);
      const acknowledgements = () => ({ acks: [{ operationId: op.operationId, seq: committed.get(op.operationId) }] });
      if (committed.has(op.operationId)) return acknowledgements() as T;
      if (timing !== "image PUT" && timing !== "lost reply") await gate();
      const update = fromBase64(op.update);
      const candidate = server.prepareUpdate(update, value => {
        const assets = parseSigmaDocument(value).pageLayout?.overlay?.overlaySnapshot?.assets ?? {};
        for (const asset of Object.values(assets)) if (asset.type === "image") {
          const ref = asset.props.src.replace("sigma-doc-storage://", "");
          if (!bytes.has(ref)) { rejected.push(ref); throw new CollaborationHttpError("MISSING_ASSET", 400); }
        }
      });
      candidate.destroy();
      server.applyUpdate(update); committed.set(op.operationId, committed.size + 1);
      if (timing === "lost reply" && awaiting) { await gate(); throw new Error("connection lost after save"); }
      return acknowledgements() as T;
    };
    const records = new Map<string, BrowserSharedRecord>();
    const store = {
      get: async (actor: string) => structuredClone(records.get(actor)),
      put: async (row: BrowserSharedRecord) => { records.set(row.actorId, structuredClone(row)); },
    };
    const clients: BrowserSharedClient[] = [], sessions: RendererDocumentSession[] = [];
    const open = async (actor: string) => {
      const client = new BrowserSharedClient({ actorId: actor }, store, request); clients.push(client);
      const info = await client.open(room);
      const session = new RendererDocumentSession(info, client.bridge); sessions.push(session);
      client.bridge.onEvent(event => session.receive(event));
      return { client, session, file: info.binding.localFileId };
    };
    try {
      let alice = await open("alice");
      if (timing === "text POST" || timing === "lost reply") {
        const before = alice.session.project(), after = structuredClone(before);
        after.metadata.title = "edited title"; alice.session.change(before, after);
      } else paste(alice.session, 0);
      await cut.promise;
      // Bob edits independently while Alice's earlier request is on the wire.
      const bob = await open("bob");
      const before = bob.session.project(), after = structuredClone(before);
      after.content.push({ type: "paragraph", id: "peer", children: [{ type: "text", text: "peer text" }] });
      bob.session.change(before, after);
      await bob.session.flush(); await bob.client.flush(bob.file, true);
      paste(alice.session, 1); paste(alice.session, 2);
      expect(await alice.session.writesSaved()).toBe(true);
      const expected = records.get("alice")!.outbox.map(o => o.identity.operationId);
      expect(expected).toHaveLength(3);
      const saved = alice.client.flush(alice.file, true);
      resume.resolve();
      if (timing === "lost reply") {
        await expect(saved).rejects.toThrow("connection lost after save");
        // Neither a lost response nor a new client may allocate a second identity for that operation.
        alice.session.destroy(); await alice.client.close();
        alice = await open("alice");
        expect(records.get("alice")!.outbox.map(o => o.identity.operationId)).toEqual(expected);
        await alice.client.flush(alice.file, true);
        expect(posts.filter(id => id === expected[0])).toHaveLength(2);
      } else await saved;
      expect(rejected).toEqual([]);
      expect(records.get("alice")!.outbox).toHaveLength(0);
      expect(Object.values(records.get("alice")!.assets).every(a => !a.pending)).toBe(true);
      const imageCount = timing === "image PUT" || timing === "image POST" ? 3 : 2;
      expect(puts).toHaveLength(imageCount); expect(bytes.size).toBe(imageCount);
      expect(committed.size).toBe(4); // Three Alice operations plus Bob's paragraph, each exactly once.
      const reopened = await open("new-peer");
      const result = reopened.session.project();
      expect(result.content).toContainEqual(expect.objectContaining({ id: "peer" }));
      if (imageCount === 2) expect(result.metadata.title).toBe("edited title");
      const shapes = result.pageLayout!.overlay!.overlaySnapshot!;
      expect(shapes.shapes.map(shape => shape.id)).toEqual(imageCount === 3 ? ["picture0", "picture1", "picture2"] : ["picture1", "picture2"]);
      for (const [key, asset] of Object.entries(shapes.assets)) {
        expect(asset.type).toBe("image");
        if (asset.type === "image") expect(bytes.get(asset.props.src.split("://")[1])).toBe("fixture" + key.substring(5));
      }
    } finally {
      resume.resolve(); for (const s of sessions) s.destroy();
      await Promise.all(clients.map(c => c.close())); server.destroy();
    }
  }, 8000);
