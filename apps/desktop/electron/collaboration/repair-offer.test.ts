import { afterEach, expect, it, vi } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import { createServer, type Server } from "node:http";
import os from "node:os";
import path from "node:path";
import { createBlankDocument } from "@/lib/blank-document";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import type { SigmaDocument } from "@/features/document";
import { SharedDocument } from "../../src/features/collaboration/model/shared-document";
import { MAX_DOCUMENT_BYTES, fromBase64, toBase64 } from "../../src/features/collaboration/model/protocol";
import type { CollaborationBridge, CollaborationEvent } from "../../src/features/collaboration/model/bridge";
import type { ObjectValue } from "../../src/features/collaboration/model/value";
import { RendererDocumentSession } from "../../src/features/collaboration/renderer/session";
import { SharedDocument as SharedDocument0547 } from "../../tests/fixtures/collaboration-v0.547.0/shared-document";
import { LocalSigmaDocStore } from "../local-sigma-doc-store";
import { SharedDocumentJournal } from "./journal";
import { CollaborationSessions } from "./sessions";

vi.mock("electron", () => ({ safeStorage: {} }));

/**
 * The repair of a shape lost with its container (MISS.md R34) is the device's own write on top of its
 * edits, but its edits never build on it. Before, the window wrote it into its document and sent it
 * after the edit; when the server refused it (another device's edit the device had not received left
 * the server alone near the size limit), the device's next edits built on it and could not be sent,
 * alone or with it: they stayed in the journal (review of cf26625b).
 */
const actor = "66666666-6666-4666-8666-666666666666";
const sharedId = "77777777-7777-4777-8777-777777777777";
/** This device's window, and the other device on the public 0.547.0. */
const DEVICE = 10;
const OTHER = 30;
const directories: string[] = [];
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await Promise.all(directories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});

/** The server in use: 0.547.0's copy (no repair), its checks, and the refusals as `room.ts` words them. */
class Server0547 {
  readonly receipts = new Map<string, { hash: string; seq: number }>();
  seq = 0;
  constructor(readonly remote: SharedDocument0547) {}
  async listen(): Promise<string> {
    const server: Server = createServer(async (request, response) => {
      const json = (value: unknown, status = 200) => response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      if (request.url === "/health") return json({ protocol: 1 });
      const prefix = `/documents/${sharedId}/`;
      const action = request.url?.startsWith(prefix) ? request.url.slice(prefix.length) : "";
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown> : {};
      if (action === "sync")
        return json({ update: toBase64(this.remote.difference(fromBase64(String(body.vector)))), role: "editor", epoch: 1, protocol: 1 });
      if (action !== "updates") return json({ error: "NOT_FOUND" }, 404);
      const acks: { operationId: string; seq: number }[] = [];
      for (const operation of body.operations as { operationId: string; update: string }[]) {
        const update = fromBase64(operation.update);
        const hash = createHash("sha256").update(update).digest("hex");
        const receipt = this.receipts.get(operation.operationId);
        if (receipt) {
          if (receipt.hash !== hash) return json({ error: "OPERATION_REUSED" }, 409);
          acks.push({ operationId: operation.operationId, seq: receipt.seq });
          continue;
        }
        // The operations before a refused one stay applied, as on the deployed server.
        try {
          this.remote.prepareUpdate(update, (document) => { parseSigmaDocument(document); }).destroy();
        } catch (error) {
          const code = error instanceof Error && ["PAYLOAD_LIMIT", "DOCUMENT_LIMIT"].includes(error.message) ? error.message : "INVALID_REQUEST";
          return json({ error: code, operationId: operation.operationId }, 400);
        }
        this.remote.applyUpdate(update);
        this.receipts.set(operation.operationId, { hash, seq: ++this.seq });
        acks.push({ operationId: operation.operationId, seq: this.seq });
      }
      json({ acks });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("FIXTURE_PORT_REQUIRED");
    return `http://127.0.0.1:${address.port}`;
  }
}

const shapeIds = (document: { pageLayout?: unknown }) =>
  (((document.pageLayout as ObjectValue | undefined)?.overlay as ObjectValue | undefined)?.overlaySnapshot as { shapes?: { id: string }[] } | undefined)
    ?.shapes?.map((shape) => shape.id).sort() ?? [];
const textOf = (document: { content?: unknown }, id: string) =>
  (((document.content as ObjectValue[]).find((block) => block.id === id)!.children as ObjectValue[])[0]?.text as string | undefined) ?? "";
function withText(document: ObjectValue, id: string, text: string): ObjectValue {
  const next = structuredClone(document);
  (next.content as ObjectValue[]).find((block) => block.id === id)!.children = [{ type: "text", text }];
  return next;
}

/**
 * A material with this device's paragraph, the other device's and `filler` characters, on which two
 * devices of this version added the first shape at once: "shape_2" is no longer shown.
 */
function material(filler: number): Uint8Array {
  const paragraph = (id: string, text: string) => ({ type: "paragraph", id, children: [{ type: "text", text }] });
  const document = JSON.parse(JSON.stringify(createBlankDocument())) as ObjectValue;
  document.content = [paragraph("p_mine", "本文"), paragraph("p_other", "相手の段落"), paragraph("p_filler", "x".repeat(filler))];
  const origin = new SharedDocument();
  origin.doc.clientID = 1;
  origin.initialize(document, { sharedDocumentId: sharedId, epoch: 1 });
  const seed = origin.snapshot();
  for (const clientID of [2, 3]) {
    const device = new SharedDocument(seed);
    device.doc.clientID = clientID;
    const before = device.project();
    const after = structuredClone(before);
    (after.pageLayout as ObjectValue).overlay = { overlaySnapshot: { version: 1, assets: {}, shapes: [{
      id: `shape_${clientID}`, type: "geo", x: clientID * 100, y: 20, rotation: 0,
      props: { w: 100, h: 60, geo: "rectangle", fill: "none", color: "black", labelColor: "black", dash: "solid", size: "m" },
    }] } };
    device.change(before, after);
    origin.applyUpdate(device.difference(origin.vector()));
    device.destroy();
  }
  expect(shapeIds(origin.project())).toEqual(["shape_3"]);
  const state = origin.snapshot();
  origin.destroy();
  return state;
}
/** The other device writes a long line in its paragraph: on the server only, until this device syncs. */
function otherWrites(server: SharedDocument0547, text: string) {
  const other = new SharedDocument0547(server.snapshot());
  other.doc.clientID = OTHER;
  const before = other.project();
  other.change(before, withText(before, "p_other", text));
  server.applyUpdate(other.difference(server.vector()));
  other.destroy();
}
const LONG_LINE = "相手の段落".concat("。".repeat(300));
const appended = (count: number) => `本文${"。".repeat(count)}`;
/** The server's room after the first append. */
const ROOM = 40;

/**
 * The material's size after the other device's line and this device's `appends` appends, written by
 * 0.547.0's code (no repair): what the server holds then.
 */
function serverBytesAfter(filler: number, appends: number): number {
  const state = material(filler);
  const server = new SharedDocument0547(state);
  otherWrites(server, LONG_LINE);
  const device = new SharedDocument0547(state);
  device.doc.clientID = DEVICE;
  for (let count = 1; count <= appends; count++) {
    const before = device.project();
    device.change(before, withText(before, "p_mine", appended(count)));
    server.applyUpdate(device.difference(server.vector()));
  }
  const bytes = server.snapshot().byteLength;
  server.destroy();
  device.destroy();
  return bytes;
}

/** Main's sessions on a journal of `state`, with the window's renderer session wired to them as in the app. */
async function start(state: Uint8Array, server: Server0547) {
  vi.stubEnv("SIGMA_COLLABORATION_URL", "");
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "sigma-repair-offer-"));
  directories.push(directory);
  const root = path.join(directory, "collaboration-v1");
  const shared = new SharedDocument(state);
  const binding = { sharedDocumentId: sharedId, epoch: 1, protocol: 1 as const, localFileId: "file", docId: shared.project().docId as string };
  await SharedDocumentJournal.create(path.join(root, "documents", sharedId), binding, shared);
  shared.destroy();
  await fs.writeFile(path.join(root, "registry.json"), JSON.stringify({ version: 1, files: {
    file: { sharedDocumentId: sharedId, actorId: actor, role: "editor", operationId: randomUUID(), initialized: true },
  } }));
  const apiUrl = await server.listen();
  /** What main sends the windows (`main.ts`). */
  const windows: RendererDocumentSession[] = [];
  const sessions = new CollaborationSessions(directory, new LocalSigmaDocStore(directory), (event: CollaborationEvent) => windows.forEach((window) => window.receive(event)), "0.548.0");
  Object.defineProperty(sessions, "auth", { value: {
    initialize: async () => {}, user: () => ({ id: actor }), cancelSignIn: () => {},
    accountSignal: () => new AbortController().signal, authorization: async () => "Bearer fixture", config: { apiUrl },
  } });
  await sessions.initialize();
  sessions.restrictCatalog(new Map([[sharedId, "editor" as const]]));
  cleanups.push(() => sessions.close());
  // As preload.ts and ipc.ts pass the window's calls on to main.
  const bridge = {
    update: (fileId: string, update: string, operationId: string, kind: "manual" | "undo" | "redo", epoch: number, journal?: string) =>
      sessions.update(fileId, update, operationId, kind, epoch, journal),
    repair: (fileId: string, update: string, operationId: string, epoch: number, journal?: string) =>
      sessions.repair(fileId, update, operationId, epoch, journal),
    presence: async () => {},
    flush: (fileId: string) => sessions.flush(fileId, true),
  } as unknown as CollaborationBridge;
  const window = new RendererDocumentSession({ binding, state: toBase64(state), role: "editor", status: "saved", actorId: actor, assets: {} }, bridge);
  cleanups.push(() => window.destroy());
  (window as unknown as { shared: SharedDocument }).shared.doc.clientID = DEVICE;
  windows.push(window);
  const internal = sessions as unknown as { sessions: Map<string, { journal: SharedDocumentJournal; status: string; refusal?: unknown }> };
  const ledger = async () => (await fs.readFile(path.join(directory, "data", "logs", "ledger.log"), "utf8").catch(() => ""))
    .split("\n").filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);
  /** The user types in the window; main saves and syncs it (a refusal shows in the state, as in the app). */
  const type = async (text: string) => {
    const before = window.project();
    window.change(before, withText(before as unknown as ObjectValue, "p_mine", text) as unknown as SigmaDocument);
    expect(await window.writesSaved()).toBe(true);
    // The first call may join a sync already running when the window's writes arrived.
    for (let round = 0; round < 2; round++) await sessions.flush("file", true).catch(() => {});
  };
  return { sessions, window, internal, ledger, type, directory };
}

it("syncs every later edit when the server refuses the repair it sent after an edit, and leaves nothing waiting (MISS.md R34)", async () => {
  // After the other device's line and the first append here, the server is 40 bytes under the limit:
  // room for a few more characters, not for the repair (about 70 bytes; the review's material had 72).
  const measured = 3_000_000;
  const filler = measured + MAX_DOCUMENT_BYTES - ROOM - serverBytesAfter(measured, 1);
  expect(serverBytesAfter(filler, 1)).toBe(MAX_DOCUMENT_BYTES - ROOM);
  const state = material(filler);
  const server = new Server0547(new SharedDocument0547(state));
  cleanups.push(() => server.remote.destroy());
  const app = await start(state, server);
  // The other device's line reaches the server; this device has not received it yet.
  otherWrites(server.remote, LONG_LINE);

  // The first append is taken. The repair after it fits this device's copy, not the server's.
  await app.type(appended(1));
  expect(textOf(server.remote.project(), "p_mine")).toBe(appended(1));
  expect(server.remote.snapshot().byteLength).toBe(MAX_DOCUMENT_BYTES - ROOM);
  // The next append and the one after it are taken too, as by 0.547.0's code.
  await app.type(appended(2));
  expect(textOf(server.remote.project(), "p_mine")).toBe(appended(2));
  await app.type(appended(3));
  expect(textOf(server.remote.project(), "p_mine")).toBe(appended(3));
  expect(server.remote.snapshot().byteLength).toBe(serverBytesAfter(filler, 3));

  // Nothing waits on this device: no unsent edit, no held refusal, the state is saved.
  const session = app.internal.sessions.get("file")!;
  expect(session.journal.outbox()).toEqual([]);
  expect(session.journal.pendingCount()).toBe(0);
  expect(session.refusal).toBeUndefined();
  expect(session.status).toBe("saved");
  await expect(fs.access(path.join(session.journal.directory, "refused.json"))).rejects.toThrow();
  const ledger = await app.ledger();
  expect(ledger.map((entry) => entry.event)).not.toContain("shared-document-edits-held");
  // The server refused the repair once, and it was dropped.
  expect(ledger.filter((entry) => entry.event === "shared-document-repair-dropped")).toEqual([
    expect.objectContaining({ fileId: "file", code: "DOCUMENT_LIMIT", status: 400 }),
  ]);
  // The window, main and the server read the same material; the shape waits for room.
  expect(app.window.project()).toEqual(parseSigmaDocument(server.remote.project()));
  expect(app.sessions.project("file")).toEqual(parseSigmaDocument(server.remote.project()));
  expect(shapeIds(app.window.project())).toEqual(["shape_3"]);

  // The other device shortens its line. Once this device has it, its next edit puts the shape back.
  otherWrites(server.remote, "相手の段落");
  await app.type(appended(4));
  await app.type(appended(5));
  for (const document of [app.window.project(), server.remote.project()]) {
    expect(shapeIds(document)).toEqual(["shape_2", "shape_3"]);
    expect(textOf(document, "p_mine")).toBe(appended(5));
  }
  expect(app.sessions.project("file")).toEqual(parseSigmaDocument(server.remote.project()));
  expect(session.journal.outbox()).toEqual([]);
  // Taken, the repair is kept like the server's update; only the refused one was dropped.
  expect((await app.ledger()).filter((entry) => entry.event === "shared-document-repair-dropped")).toHaveLength(1);
}, 180_000);
