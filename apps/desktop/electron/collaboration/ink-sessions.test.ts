import { afterEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { normalizeOverlaySnapshot, mergeOverlaySnapshot, type OverlayShape, type InkStroke, type SigmaDocument } from "@/features/document";
import { RendererDocumentSession } from "@/features/collaboration/renderer/session";
import { foldFigureLayer } from "@/components/editor/notebook/figures";
import { openInkOverlay } from "@/components/editor/overlay-canvas/ink-overlay";
import { inkShapes, withBodyShapes } from "@/lib/notebook-ink";
import type { CollaborationBridge, CollaborationEvent } from "@/features/collaboration/model/bridge";
import {
  emptiedInkChunks, inkIntentOf, prepareInkCommit, readSharedNotebook, splitInkEdit, type InkCommitRequest,
} from "@/features/collaboration/model/ink-commit";
import { openUpgraded, type UpgradeRequest } from "@/features/collaboration/model/upgrade";
import { sharedTextPositions, splitInkForSharing } from "@/features/collaboration/model/ink-units";
import { fromBase64, MAX_DOCUMENT_BYTES } from "@/features/collaboration/model/protocol";
import { SharedDocument } from "@/features/collaboration/model/shared-document";
import type { ObjectValue } from "@/features/collaboration/model/value";
import { createBlankDocument } from "@/lib/blank-document";
import { removeSheet, settleMergedNotebook, settleNotebookEdit } from "@/lib/notebook";
import { addInkStrokes, allInkStrokes, createInkStroke } from "@/lib/notebook-ink";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { InkServer } from "../../tests/helpers/ink-server-role";
import { LocalSigmaDocStore } from "../local-sigma-doc-store";
import { SharedDocumentJournal } from "./journal";
import { CollaborationSessions } from "./sessions";

vi.mock("electron", () => ({ safeStorage: {} }));

/**
 * 共有の 2.1 の教材の手書きを、本物の `CollaborationSessions` で送る (docs/sigmadoc-21-server-changes.md「3」)。
 * サーバーは HTTP の役 (`InkServer` に sync・updates・chunks・ink/commit をつないだもの)。
 */
const actor = "55555555-5555-4555-8555-555555555555";
const directories: string[] = [];
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await Promise.all(directories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});

const p = (id: string, text = id) => ({ type: "paragraph", id, children: [{ type: "text", text }] });
const S = (id: string) => ({ type: "pageSection", id });
const material = () => parseSigmaDocument({ ...createBlankDocument("手書き"), docId: "doc_ink_sessions", version: "2.1", content: [S("s0"), p("a"), S("s1"), p("b")] });
const at = (id: string, section: string, dx: number): InkStroke => ({
  ...createInkStroke(Array.from({ length: 8 }, (_, k) => ({ x: k * 2, y: k, pressure: 0.5, time: k * 8 })), "pen", "#222222", 2,
    { type: "sheet", sectionId: section, leaf: 0, dx, dy: 40 }), id,
});
const json = (value: unknown): ObjectValue => JSON.parse(JSON.stringify(value)) as ObjectValue;
const ids = (document: SigmaDocument) => allInkStrokes(document).map((stroke) => stroke.id).sort();

/** `InkServer` を HTTP でつなぐ。`log` は届いた順の要求 (本文の更新の operationId と、まとめた書き込み)。 */
const upgradeReceipts = new WeakMap<InkServer, Map<string, number>>();
async function listen(server: InkServer) {
  const log: string[] = [];
  const upgrades = upgradeReceipts.get(server) ?? new Map<string, number>();
  upgradeReceipts.set(server, upgrades);
  const state = { upgradeFault: "", requests: [] as UpgradeRequest[], bytes: { body: 0, ink: 0 }, down: false, viewer: false, refuseOnce: false, versions: ["2.0", "2.1"], dropFirstCommit: false, dropUpgradeReply: false };
  const http = createServer(async (request, response) => {
    const reply = (value: unknown, status = 200) => response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));
    const parts: Buffer[] = [];
    for await (const part of request) parts.push(Buffer.from(part));
    if (request.url === "/health") return reply({ protocol: 1 });
    if (request.url === "/contract") return reply({ sigmaDocVersions: state.versions });
    const prefix = `/documents/${server.id}/`;
    if (!request.url?.startsWith(prefix)) return reply({ error: "NOT_FOUND" }, 404);
    const action = request.url.slice(prefix.length);
    const body = parts.length ? JSON.parse(Buffer.concat(parts).toString()) as Record<string, unknown> : {};
    if (action === "snapshot") return reply({
      epoch: server.epoch, revision: server.bodySeq, state: Buffer.from(server.body.snapshot()).toString("base64"), role: "editor",
    });
    if (action === "upgrade") {
      const request = body as unknown as UpgradeRequest;
      log.push("upgrade " + request.operationId);
      state.requests.push(request);
      const accepted = upgrades.get(request.operationId);
      if (accepted) return reply({ epoch: accepted, revision: 0 });
      if (request.epoch !== server.epoch + 1) return reply({ error: "EPOCH_CHANGED" }, 409);
      if (request.fromRevision !== server.bodySeq) return reply({ error: "REVISION_MISMATCH" }, 409);
      const fault = state.upgradeFault;
      state.upgradeFault = "";
      if (fault === "INVALID_REQUEST") return reply({ error: fault }, 400);
      if (fault === "REVISION_MISMATCH") {
        server.bodySeq++;
        return reply({ error: fault }, 409);
      }
      if (server.body.project().version === "2.1") {
        if (!("version" in request) || request.version !== "2.2" || "state" in request || "chunks" in request)
          return reply({ error: "INVALID_REQUEST" }, 400);
        // The server alone owns this conversion. Keep the accepted strokes in their original chunks.
        const note = { ...readSharedNotebook(server.fetch()), version: "2.2" as const };
        const next = new SharedDocument();
        next.initialize(json(splitInkForSharing(note).document), { sharedDocumentId: server.id, epoch: request.epoch });
        const { units } = splitInkForSharing(note, sharedTextPositions(next));
        server.body = next;
        server.units = new Map(units.map(unit => {
          const doc = new SharedDocument();
          doc.initialize(json(unit), { sharedDocumentId: server.id + ":" + unit.id, epoch: request.epoch });
          return [unit.id, { doc, seq: 0 }];
        }));
      } else {
        if ("version" in request) return reply({ error: "INVALID_REQUEST" }, 400);
        const { body: next, units } = openUpgraded(request);
        server.body = next;
        server.units = new Map([...units].map(([id, doc]) => [id, { doc, seq: 0 }]));
      }
      server.epoch = request.epoch;
      server.bodySeq = 0;
      if (fault === "ALREADY_UPGRADED" || fault === "EPOCH_CHANGED") return reply({ error: fault }, 409);
      upgrades.set(request.operationId, server.epoch);
      if (state.dropUpgradeReply) return response.destroy();
      return reply({ epoch: server.epoch, revision: 0 });
    }
    if (action === "initialize") {
      if (!server.units.size) {
        server.body = new SharedDocument(fromBase64(String(body.state), MAX_DOCUMENT_BYTES));
        if (server.placed().length || server.body.project().ink) return reply({ error: "INVALID_DOCUMENT" }, 400);
      }
      return reply({});
    }
    if (action === "sync")
      return reply({ update: Buffer.from(server.body.difference(fromBase64(String(body.vector), MAX_DOCUMENT_BYTES))).toString("base64"), role: state.viewer ? "viewer" : "editor", epoch: server.epoch, protocol: 1 });
    if (action === "chunks") return reply(server.chunks(body as Parameters<InkServer["chunks"]>[0]));
    if (action === "updates") {
      state.bytes.body += Buffer.concat(parts).length;
      const acks: { operationId: string; seq: number }[] = [];
      for (const operation of body.operations as { operationId: string; update: string }[]) {
        log.push(`updates ${operation.operationId}`);
        if (state.refuseOnce) {
          state.refuseOnce = false;
          return reply({ error: "INVALID_REQUEST", reason: "SHARED_DOCUMENT_INVALID", operationId: operation.operationId }, 400);
        }
        const refusal = server.updates(fromBase64(operation.update, MAX_DOCUMENT_BYTES));
        if (refusal) return reply({ error: "INVALID_REQUEST", reason: refusal.error, operationId: operation.operationId }, 400);
        acks.push({ operationId: operation.operationId, seq: server.bodySeq });
      }
      return reply({ acks });
    }
    if (action === "ink/commit") {
      state.bytes.ink += Buffer.concat(parts).length;
      if (state.down) return reply({ error: "UNAVAILABLE" }, 503);
      const commit = body as unknown as InkCommitRequest;
      log.push(`commit ${commit.operationId}`);
      const answer = server.commit(commit);
      if (answer.status === "ok" && state.dropFirstCommit) {
        state.dropFirstCommit = false;
        return reply({ error: "UNAVAILABLE" }, 503);
      }
      if (answer.status === "ok") return reply(answer.accepted);
      if (answer.status === "refused") return reply({ error: answer.error, operationId: commit.operationId, ...(answer.chunkIds ? { chunkIds: answer.chunkIds } : {}) }, 409);
    }
    reply({ error: "NOT_FOUND" }, 404);
  });
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise<void>((resolve) => http.close(() => resolve())));
  const address = http.address() as { port: number };
  return { url: `http://127.0.0.1:${address.port}`, log, state };
}

async function start(server: InkServer, directory?: string) {
  vi.stubEnv("SIGMA_COLLABORATION_URL", "");
  if (!directory) {
    directory = await fs.mkdtemp(path.join(os.tmpdir(), "sigma-ink-sessions-"));
    directories.push(directory);
    const root = path.join(directory, "collaboration-v1");
    const shared = new SharedDocument(server.body.snapshot());
    const journal = await SharedDocumentJournal.create(path.join(root, "documents", server.id), {
      sharedDocumentId: server.id, epoch: 1, protocol: 1, localFileId: "file", docId: shared.project().docId as string,
    }, shared);
    await journal.flush();
    shared.destroy();
    await fs.writeFile(path.join(root, "registry.json"), JSON.stringify({ version: 1, files: {
      file: { sharedDocumentId: server.id, actorId: actor, role: "editor", operationId: randomUUID(), initialized: true },
    } }));
  }
  const { url, log, state } = await listen(server);
  const events: CollaborationEvent[] = [];
  const sessions = new CollaborationSessions(directory, new LocalSigmaDocStore(directory), (event) => events.push(event), "0.548.0");
  Object.defineProperty(sessions, "auth", { value: {
    initialize: async () => {}, user: () => ({ id: actor }), cancelSignIn: () => {},
    accountSignal: () => new AbortController().signal, authorization: async () => "Bearer fixture", config: { apiUrl: url },
  } });
  await sessions.initialize();
  sessions.restrictCatalog(new Map([[server.id, "editor" as const]]));
  cleanups.push(() => sessions.close());
  const internal = sessions as unknown as { sessions: Map<string, { journal: SharedDocumentJournal }> };
  const journal = () => internal.sessions.get("file")!.journal;
  /** 画面が本文に書いた更新 (送信待ち)。 */
  const write = async (change: (value: SigmaDocument) => SigmaDocument) => {
    const document = journal().document;
    const vector = document.vector();
    document.change(document.project(), json(change(document.project() as unknown as SigmaDocument)));
    const operationId = randomUUID();
    await journal().append(document.difference(vector), { operationId, actorId: actor, kind: "manual" }, true);
    return operationId;
  };
  return { sessions, directory, events, log, journal, write, state };
}

/** 受け付けられた状態の教材 (`inkState` と本文から)。 */
async function shown(app: Awaited<ReturnType<typeof start>>) {
  const state = (await app.sessions.inkState("file"))!;
  const units = new Map(state.chunks.map((chunk) => [chunk.id, new SharedDocument(fromBase64(chunk.state, MAX_DOCUMENT_BYTES))]));
  return settleMergedNotebook(readSharedNotebook({ body: app.journal().document, units }));
}
const typed = (text: string) => (value: SigmaDocument): SigmaDocument => ({ ...value, content: value.content.map((block) => (block.id === "a" ? p("a", text) : block)) as SigmaDocument["content"] });

describe("the ink of a shared 2.1 material in the sessions", () => {
  it.each(["2.0", "2.1"] as const)("upgrades %s to a 2.2 epoch only when advertised, and opens the accepted ink", async version => {
    const initial = version === "2.0" ? createBlankDocument() : material();
    const server = new InkServer(initial);
    if (version === "2.1") {
      const added = addInkStrokes(initial, [at("original", "s0", 20)]);
      expect(server.commit(prepareInkCommit(server.fetch(), initial, added).request).status).toBe("ok");
    }
    const app = await start(server);
    await app.sessions.flush("file", true);
    await expect(app.sessions.upgradePaper("file")).rejects.toThrow("NEWER_FORMAT_NOT_SHAREABLE");
    expect(app.log).toEqual([]);
    expect(server.epoch).toBe(1);
    app.state.versions.push("2.2");
    await app.sessions.upgradePaper("file");
    expect(app.log).toEqual([expect.stringMatching(/^upgrade /)]);
    expect(server.body.project().version).toBe("2.2");
    expect(app.journal().binding.epoch).toBe(2);
    const note = await shown(app);
    expect(ids(note)).toEqual(version === "2.1" ? ["original"] : []);
    const view = new RendererDocumentSession(app.sessions.describe("file"), app.sessions as unknown as CollaborationBridge);
    cleanups.push(() => view.destroy());
    await vi.waitFor(() => expect(ids(view.project())).toEqual(ids(note)));
    const before = view.project();
    view.change(before, { ...before, pageLayout: { ...before.pageLayout!, background: "staff" } });
    expect(await view.writesSaved()).toBe(true);
    await app.sessions.flush("file", true);
    expect(server.body.project().pageLayout).toMatchObject({ background: "staff" });
    expect(ids(await shown(app))).toEqual(ids(note));
  }, 30_000);

  it("keeps unsent ink when going offline during flush and only upgrades once it is accepted", async () => {
    const server = new InkServer(material());
    const app = await start(server);
    app.state.versions.push("2.2");
    await app.sessions.flush("file", true);
    const before = await shown(app);
    app.state.down = true;
    await app.sessions.queueInk("file", inkIntentOf(before, addInkStrokes(before, [at("offline", "s0", 40)])));
    await expect(app.sessions.upgradePaper("file")).rejects.toThrow();
    expect(app.state.requests).toEqual([]);
    expect(ids(app.sessions.project("file")!)).toEqual(["offline"]);
    expect(app.journal().binding.epoch).toBe(1);
    await app.sessions.close();
    const again = await start(server, app.directory);
    again.state.versions.push("2.2");
    await again.sessions.upgradePaper("file");
    expect(ids(await shown(again))).toEqual(["offline"]);
    expect(again.journal().binding.epoch).toBe(2);
  }, 30_000);

  it("drains text and ink, then retries the same 2.2 request after a lost reply and a restart", async () => {
    const server = new InkServer(material());
    const app = await start(server);
    await app.sessions.flush("file", true);
    app.state.versions.push("2.2");
    const operation = await app.write(typed("未送信"));
    const read = await shown(app);
    await app.sessions.queueInk("file", inkIntentOf(read, addInkStrokes(read, [at("mine", "s0", 30)])));
    expect((await app.sessions.inkState("file"))!.pending).toHaveLength(1);
    app.state.dropUpgradeReply = true;
    await expect(app.sessions.upgradePaper("file")).rejects.toThrow();
    expect(app.log).toEqual([`updates ${operation}`, expect.stringMatching(/^commit /), expect.stringMatching(/^upgrade /)]);
    expect(server.epoch).toBe(2);
    expect(app.journal().binding.epoch).toBe(1);
    const check = (doc: SigmaDocument) => {
      expect(ids(doc)).toEqual(["mine"]);
      expect(doc.content.find(block => block.id === "a")).toMatchObject({ children: [{ text: "未送信" }] });
    };
    check(app.sessions.project("file")!);
    check(readSharedNotebook(server.fetch()));
    await app.sessions.close();
    const again = await start(server, app.directory);
    again.state.versions.push("2.2");
    await again.sessions.upgradePaper("file");
    expect(again.state.requests).toEqual(app.state.requests);
    expect(again.journal().binding.epoch).toBe(2);
    check(await shown(again));
  }, 30_000);

  it.each(["ALREADY_UPGRADED", "EPOCH_CHANGED", "REVISION_MISMATCH", "INVALID_REQUEST"])("handles %s during 2.2 migration", async error => {
    const server = new InkServer(material());
    const app = await start(server);
    app.state.versions.push("2.2");
    app.state.upgradeFault = error;
    if (error === "INVALID_REQUEST") {
      await expect(app.sessions.upgradePaper("file")).rejects.toThrow(error);
      expect(app.journal().binding.epoch).toBe(1);
      expect(server.body.project().version).toBe("2.1");
      expect(app.sessions.describe("file").inputPaused).toBeFalsy();
    } else {
      await app.sessions.upgradePaper("file");
      expect(app.journal().binding.epoch).toBe(2);
      expect((await shown(app)).version).toBe("2.2");
    }
    const requests = app.state.requests;
    expect(requests).toHaveLength(error === "REVISION_MISMATCH" ? 2 : 1);
    if (error === "REVISION_MISMATCH") {
      expect(requests[1].fromRevision).toBe(requests[0].fromRevision + 1);
      expect(requests[1].operationId).not.toBe(requests[0].operationId);
    }
  }, 30_000);

  it("moves and undoes one figure without sending ink or disturbing a concurrent stroke", async () => {
    const box = { id: "box", type: "geo", x: 10, y: 20, props: { geo: "rectangle", w: 40, h: 30, fill: "none", color: "#111111", labelColor: "#111111", dash: "solid", size: "m" } } as OverlayShape;
    const initial = withBodyShapes(material(), [box]);
    const server = new InkServer(initial);
    const strokes = Array.from({ length: 100 }, (_, i) => at("k" + i, "s0", i));
    const seed = prepareInkCommit(server.fetch(), initial, addInkStrokes(initial, strokes));
    expect(server.commit(seed.request).status).toBe("ok");
    const local = await start(server), peer = await start(server);
    const sync = async () => {
      await local.sessions.flush("file", true);
      await peer.sessions.flush("file", true);
      const view = new RendererDocumentSession(peer.sessions.describe("file"), peer.sessions as unknown as CollaborationBridge);
      cleanups.push(() => view.destroy());
      const accepted = await shown(peer);
      await vi.waitFor(() => expect(ids(view.project())).toEqual(ids(accepted)));
      return view.project();
    };
    await sync();
    const renderer = new RendererDocumentSession(local.sessions.describe("file"), local.sessions as unknown as CollaborationBridge);
    cleanups.push(() => renderer.destroy());
    await vi.waitFor(() => expect(ids(renderer.project())).toHaveLength(100));
    const before = renderer.project();
    const held = normalizeOverlaySnapshot(openInkOverlay(before.pageLayout!.overlay!, before.ink).overlaySnapshot!);
    const edited = { ...held, shapes: held.shapes.map(shape => shape.id === "box" ? { ...shape, x: 25 } : shape) };
    const moved = foldFigureLayer(withBodyShapes(before, mergeOverlaySnapshot(held, edited, held).shapes), before);
    // The other writer adds to the same chunk after we have read it.
    const other = await shown(peer);
    await peer.sessions.queueInk("file", inkIntentOf(other, addInkStrokes(other, [at("peer", "s0", 120)])));
    await peer.sessions.flush("file", true);
    renderer.change(before, settleNotebookEdit(moved, before));
    expect(await renderer.writesSaved()).toBe(true);
    const movedPeer = await sync();
    const moveBytes = { ...local.state.bytes };
    renderer.restore("undo");
    expect(await renderer.writesSaved()).toBe(true);
    const undonePeer = await sync();
    const expected = [...ids(before), "peer"].sort();
    for (const [doc, x] of [[movedPeer, 25], [undonePeer, 10]] as const) {
      expect.soft(inkShapes(doc).find(s => s.id === "box")?.x).toBe(x);
      expect.soft(ids(doc)).toEqual(expected);
      expect.soft(doc.ink?.chunks.map(c => c.id)).toEqual(before.ink?.chunks.map(c => c.id));
    }
    expect(moveBytes.ink).toBe(0);
    expect(moveBytes.body).toBeGreaterThan(0);
    expect(local.state.bytes.ink).toBe(0);
  }, 20_000);

  it("checks the notebook capability before creating a shared record and resumes an interrupted start from accepted chunks", async () => {
    const target = Array.from({ length: 65 }, (_, i) => i).reduce(
      (d, i) => addInkStrokes(d, [at("k" + i, "s0", i)], { layer: {} }), material(),
    );
    const server = new InkServer(material());
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "sigma-notebook-start-"));
    directories.push(directory);
    const { url, state, log } = await listen(server);
    const open = async () => {
      const sessions = new CollaborationSessions(directory, new LocalSigmaDocStore(directory), () => {});
      Object.defineProperty(sessions, "auth", { value: {
        initialize: async () => {}, user: () => ({ id: actor }), cancelSignIn: () => {},
        accountSignal: () => new AbortController().signal, authorization: async () => "Bearer fixture", config: { apiUrl: url },
      } });
      await sessions.initialize();
      sessions.restrictCatalog(new Map([[server.id, "editor" as const]]));
      cleanups.push(() => sessions.close());
      return sessions;
    };
    const sessions = await open();
    const initialize = () => sessions.initializeCatalogDocument("file", server.id, randomUUID(), target, true);
    state.versions = ["2.0"];
    await expect(initialize()).rejects.toThrow("NEWER_FORMAT_NOT_SHAREABLE");
    expect(sessions.has("file")).toBe(false);
    state.versions = ["2.0", "2.1"];
    await expect(sessions.initializeCatalogDocument("file", server.id, randomUUID(), { ...target, version: "2.2" }, true))
      .rejects.toThrow("NEWER_FORMAT_NOT_SHAREABLE");
    expect(sessions.has("file")).toBe(false);
    await initialize();
    state.dropFirstCommit = true;
    await expect(sessions.flush("file", true)).rejects.toThrow();
    expect(server.placed()).toHaveLength(64);
    expect(ids(sessions.project("file")!)).toEqual(ids(target));
    await sessions.close();
    const again = await open();
    await again.flush("file", true, true);
    expect(log.filter(line => line.startsWith("commit"))).toHaveLength(2);
    expect(ids(server.check())).toEqual(ids(target));
    expect(ids(again.project("file")!)).toEqual(ids(target));
  }, 20_000);

  it("reads the accepted layer back from the journal and retains a refused ink edit", async () => {
    const server = new InkServer(material());
    const app = await start(server);
    await app.sessions.flush("file", true);
    const read = await shown(app);
    const drawn = addInkStrokes(read, [at("k1", "s0", 0)]);
    await app.sessions.queueInk("file", inkIntentOf(read, drawn));
    await app.sessions.flush("file", true, true);
    expect(ids(app.sessions.project("file")!)).toEqual(["k1"]);
    const refuse = vi.spyOn(server, "commit").mockReturnValue({ status: "refused", error: "EARLIER_UPDATE_MISSING" });
    await app.sessions.queueInk("file", inkIntentOf(drawn, read));
    await expect(app.sessions.flush("file", true, true)).rejects.toThrow("EARLIER_UPDATE_MISSING");
    expect((await app.sessions.inkState("file"))!.pending).toHaveLength(1);
    expect(app.events).toContainEqual(expect.objectContaining({ type: "status", status: "sync-rejected", detail: expect.objectContaining({ pendingOperations: 1 }) }));
    refuse.mockRestore();
  });

  it("records the refused replacement request and its position without losing the stroke", async () => {
    const server = new InkServer(material());
    const app = await start(server);
    await app.sessions.flush("file", true);
    const read = await shown(app);
    const refuse = vi.spyOn(server, "commit")
      .mockReturnValueOnce({ status: "refused", error: "INK_CHUNK_CHANGED" })
      .mockReturnValue({ status: "refused", error: "READ_ONLY" });
    try {
      await app.sessions.queueInk("file", inkIntentOf(read, addInkStrokes(read, [at("mine", "s0", 0)])));
      await app.write(typed("later body edit"));
      await expect(app.sessions.flush("file", true)).rejects.toThrow("READ_ONLY");
      const posted = app.log.filter(line => line.startsWith("commit ")).map(line => line.slice("commit ".length));
      expect(posted).toHaveLength(2);
      expect(posted[1]).not.toBe(posted[0]);
      const refusal = JSON.parse(await fs.readFile(path.join(app.journal().directory, "refused.json"), "utf8"));
      expect(refusal).toMatchObject({ operationId: posted[1], position: 1 });
      expect((await app.sessions.inkState("file"))!.pending).toHaveLength(1);
      expect(ids(app.sessions.project("file")!)).toEqual(["mine"]);
      expect(ids(server.check())).toEqual([]);
    } finally {
      refuse.mockRestore();
    }
    await app.sessions.flush("file", true, true);
    expect(ids(server.check())).toEqual(["mine"]);
    expect(server.check().content.find(block => block.id === "a")).toMatchObject({ children: [{ text: "later body edit" }] });
    expect((await app.sessions.inkState("file"))!.pending).toEqual([]);
  });

  it.each(["INK_CHUNK_CHANGED", "READ_ONLY"] as const)("refreshes a held %s ink refusal when the writer becomes a viewer", async (initialError) => {
    const server = new InkServer(material());
    const app = await start(server);
    await app.sessions.flush("file", true);
    const read = await shown(app);
    const refuse = vi.spyOn(server, "commit").mockReturnValue({ status: "refused", error: initialError });
    try {
      await app.sessions.queueInk("file", inkIntentOf(read, addInkStrokes(read, [at("mine", "s0", 0)])));
      await expect(app.sessions.flush("file", true)).rejects.toThrow(initialError);
      const refusalFile = path.join(app.journal().directory, "refused.json");
      const held = JSON.parse(await fs.readFile(refusalFile, "utf8"));
      expect(held).toMatchObject({ code: initialError, status: 400, position: 1 });
      expect(held.operationId).toBe(app.log.at(-1)!.slice("commit ".length));
      app.state.viewer = true;
      await expect(app.sessions.flush("file", true)).rejects.toThrow("READ_ONLY");
      const current = JSON.parse(await fs.readFile(refusalFile, "utf8"));
      expect(current).toMatchObject({ code: "READ_ONLY", status: 403, operationId: held.operationId, position: 1 });
      expect(app.events.at(-1)).toMatchObject({ type: "status", role: "viewer", status: "sync-rejected" });
      expect(ids(app.sessions.project("file")!)).toEqual(["mine"]);
      app.state.viewer = false;
      refuse.mockReturnValue({ status: "refused", error: "EARLIER_UPDATE_MISSING" });
      await expect(app.sessions.flush("file", true)).rejects.toThrow("EARLIER_UPDATE_MISSING");
      const restored = JSON.parse(await fs.readFile(refusalFile, "utf8"));
      expect(restored).toMatchObject({ code: "EARLIER_UPDATE_MISSING", operationId: held.operationId, position: 1 });
      expect(app.events.at(-1)).toMatchObject({ type: "status", role: "editor", status: "sync-rejected" });
      expect(ids(app.sessions.project("file")!)).toEqual(["mine"]);
    } finally {
      refuse.mockRestore();
    }
    await app.sessions.flush("file", true, true);
    expect(ids(server.check())).toEqual(["mine"]);
  });

  it("sends body edits and ink writes in the order they were made, and tells the window", async () => {
    const server = new InkServer(material());
    const app = await start(server);
    await app.sessions.flush("file", true);
    expect(await app.sessions.inkState("file")).toEqual({ chunks: [], pending: [], stash: [] });
    // 本文を書き、手書きを足し、また本文を書く (送信を止めた間)。
    const first = await app.write(typed("a 1"));
    const read = await shown(app);
    await app.sessions.queueInk("file", inkIntentOf(read, addInkStrokes(read, [at("k1", "s0", 0)])));
    const second = await app.write(typed("a 1 2"));
    expect((await app.sessions.inkState("file"))!.pending).toHaveLength(1);
    await app.sessions.flush("file", true, true);
    const commit = app.log.find((line) => line.startsWith("commit"))!;
    expect(app.log.filter((line) => line !== commit && line.startsWith("updates"))).toEqual([`updates ${first}`, `updates ${second}`]);
    expect(app.log.indexOf(`updates ${first}`)).toBeLessThan(app.log.indexOf(commit));
    expect(app.log.indexOf(commit)).toBeLessThan(app.log.indexOf(`updates ${second}`));
    const document = server.check();
    expect(ids(document)).toEqual(["k1"]);
    expect(document.content.find((block) => block.id === "a")).toMatchObject({ children: [{ text: "a 1 2" }] });
    expect(server.body.doc.store.pendingStructs).toBeNull();
    expect(ids(await shown(app))).toEqual(["k1"]);
    expect((await app.sessions.inkState("file"))!.pending).toEqual([]);
    expect(app.events.some((event) => event.type === "ink")).toBe(true);
  });

  it("merges refused edits only up to the next ink write, then drains the rest in order", async () => {
    const server = new InkServer(material());
    const app = await start(server);
    await app.sessions.flush("file", true);
    const first = await app.write(typed("one"));
    await app.write(typed("two"));
    const read = await shown(app);
    app.state.refuseOnce = true;
    await app.sessions.queueInk("file", inkIntentOf(read, addInkStrokes(read, [at("k1", "s0", 0)])));
    const last = await app.write(typed("three"));
    await app.sessions.flush("file", true, true);
    expect(app.log).toEqual(["updates " + first, expect.stringMatching(/^updates /), expect.stringMatching(/^commit /), "updates " + last]);
    expect(ids(server.check())).toEqual(["k1"]);
    expect(server.check().content.find((block) => block.id === "a")).toMatchObject({ children: [{ text: "three" }] });
    expect((await app.sessions.inkState("file"))!.pending).toEqual([]);
  });

  it("reopens a complete notebook offline before the next sync, with its unsent ink", async () => {
    const server = new InkServer(material());
    const app = await start(server);
    await app.sessions.flush("file", true);
    const empty = await shown(app);
    await app.sessions.queueInk("file", inkIntentOf(empty, addInkStrokes(empty, [at("sent", "s0", 0)])));
    await app.sessions.flush("file", true, true);
    const read = await shown(app);
    app.state.down = true;
    await app.sessions.queueInk("file", inkIntentOf(read, addInkStrokes(read, [at("waiting", "s0", 20)])));
    await app.sessions.flush("file", true, true).catch(() => {});
    await app.sessions.close();
    const reopened = await start(server, app.directory);
    const local = await reopened.sessions.read("file");
    expect(ids(local!)).toEqual(["sent", "waiting"]);
    expect((await reopened.sessions.inkState("file"))!.pending).toHaveLength(1);
    expect(reopened.log).toEqual([]);
  });

  it("retains pending ink as a refused edit when the writer becomes a viewer", async () => {
    const server = new InkServer(material());
    const app = await start(server);
    await app.sessions.flush("file", true);
    const read = await shown(app);
    app.state.viewer = true;
    await app.sessions.queueInk("file", inkIntentOf(read, addInkStrokes(read, [at("mine", "s0", 0)])));
    await expect(app.sessions.flush("file", true, true)).rejects.toThrow("READ_ONLY");
    expect(app.events).toContainEqual(expect.objectContaining({
      type: "status", role: "viewer", status: "sync-rejected",
      detail: expect.objectContaining({ pendingOperations: 1, refusal: expect.objectContaining({ position: 1 }) }),
    }));
    expect(server.placed()).toEqual([]);
    expect(ids(app.sessions.project("file")!)).toEqual(["mine"]);
    await app.sessions.close();
    const again = await start(server, app.directory);
    await again.sessions.flush("file", true, true);
    expect(ids(server.check())).toEqual(["mine"]);
    expect((await again.sessions.inkState("file"))!.pending).toEqual([]);
  });

  it("sends a kept ink write again after a restart", async () => {
    const server = new InkServer(material());
    const app = await start(server);
    await app.sessions.flush("file", true);
    const read = await shown(app);
    // サーバーが答えない間に描き、送れないまま閉じる。
    app.state.down = true;
    await app.sessions.queueInk("file", inkIntentOf(read, addInkStrokes(read, [at("k1", "s0", 0)])));
    await app.sessions.flush("file", true, true).catch(() => undefined);
    expect(server.placed()).toEqual([]);
    expect((await app.sessions.inkState("file"))!.pending).toHaveLength(1);
    await app.sessions.close();
    const again = await start(server, app.directory);
    await again.sessions.flush("file", true);
    expect(ids(server.check())).toEqual(["k1"]);
    expect((await again.sessions.inkState("file"))!.pending).toEqual([]);
  });

  it("cannot send a page removal while the queue-ink IPC is still in transit", async () => {
    const server = new InkServer(material());
    const app = await start(server);
    await app.sessions.flush("file", true);
    const initial = await shown(app);
    await app.sessions.queueInk("file", inkIntentOf(initial, addInkStrokes(initial, [at("k1", "s1", 0)])));
    await app.sessions.flush("file", true, true);
    const read = await shown(app);
    const next = settleNotebookEdit(removeSheet(read, "s1"), read);
    const { intent, body } = splitInkEdit(read, next, { unplace: emptiedInkChunks(read, next), revisions: server.fetch().revisions });
    const writer = new SharedDocument(app.journal().document.snapshot());
    const vector = writer.vector();
    writer.change(writer.project(), json(splitInkForSharing(body).document));
    const pairedBody = randomUUID();
    const update = Buffer.from(writer.difference(vector)).toString("base64");
    writer.destroy();
    await app.sessions.update("file", update, pairedBody, "manual", 1, undefined, intent);
    await app.sessions.flush("file", true, true);
    await app.sessions.queueInk("file", intent, { pairedBody });
    await app.sessions.flush("file", true, true);
    expect(app.log.map(line => line.split(" ")[0])).toEqual(["commit", "commit", "updates"]);
    expect(ids(server.check())).toEqual([]);
  });

  it("puts a page's layer back when the page removal is refused after the layer came off", async () => {
    const server = new InkServer(material());
    const app = await start(server);
    await app.sessions.flush("file", true);
    let read = await shown(app);
    await app.sessions.queueInk("file", inkIntentOf(read, addInkStrokes(read, [at("k1", "s1", 0), at("k2", "s0", 0)])));
    await app.sessions.flush("file", true, true);
    const order = server.placed();
    read = await shown(app);
    const next = settleNotebookEdit(removeSheet(read, "s1"), read);
    const { intent, body } = splitInkEdit(read, next, { unplace: emptiedInkChunks(read, next), revisions: new Map(server.placed().map((id) => [id, server.units.get(id)!.seq])) });
    const pairedBody = await app.write(() => splitInkForSharing(body).document);
    await app.sessions.queueInk("file", intent, { pairedBody });
    server.refuseUpdates = "SHARED_DOCUMENT_INVALID";
    await expect(app.sessions.flush("file", true, true)).rejects.toThrow("INVALID_REQUEST");
    // 層を外したまとめた書き込みは先に通り、本文は断られたので、層と線を戻した。
    expect(app.log.filter((line) => line.startsWith("commit"))).toHaveLength(3);
    expect(server.placed()).toEqual(order);
    expect(server.check().content.some((block) => block.id === "s1")).toBe(true);
    expect(allInkStrokes(server.check())).toHaveLength(2);
  });
});
