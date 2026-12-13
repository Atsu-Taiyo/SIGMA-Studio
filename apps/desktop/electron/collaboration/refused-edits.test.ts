import { afterEach, describe, expect, it, vi } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import { createServer, type Server } from "node:http";
import os from "node:os";
import path from "node:path";
import { createBlankDocument } from "@/lib/blank-document";
import { SharedDocument } from "../../src/features/collaboration/model/shared-document";
import { fromBase64, MAX_UPDATE_BYTES, toBase64, type MemberRole } from "../../src/features/collaboration/model/protocol";
import type { CollaborationEvent } from "../../src/features/collaboration/model/bridge";
import type { ObjectValue } from "../../src/features/collaboration/model/value";
import { LocalSigmaDocStore } from "../local-sigma-doc-store";
import { mergeOperationUpdates } from "./asset-repair";
import { SharedDocumentJournal } from "./journal";
import { CollaborationSessions } from "./sessions";

vi.mock("electron", () => ({ safeStorage: {} }));

// MISS.md R21: a server whose rules differ from this app's refuses the unsent edits of a shared document
// (`INVALID_REQUEST`). They were resent every minute, forever, and the document could not sync again.
// These cases run the real sessions against a server that applies each operation to its document and
// refuses a document breaking its rule, naming the refused operation as the deployed server does.
const RULE = "規則にない部品";
const REASON = "custom@content.#.children";
const actor = "55555555-5555-4555-8555-555555555555";
const directories: string[] = [];
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await Promise.all(directories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});

class FixtureServer {
  remote = new SharedDocument();
  readonly receipts = new Map<string, { hash: string; seq: number }>();
  readonly requests: string[] = [];
  /** What `/health` names as the deployment (none: an older server, or none at all). */
  revision: string | undefined;
  /** Answers the next snapshot request with a server error (an interrupted call). */
  failNextSnapshot = false;
  /** The code and reason it gives for a refused edit. */
  code = "INVALID_REQUEST";
  reason = REASON;
  /** The role it gives this account. */
  role: MemberRole = "editor";
  /** The document's epoch: a restore starts the next one, and a request of another epoch is refused. */
  epoch = 1;
  /** Runs once a snapshot was answered (what happens on the server right after). */
  afterSnapshot?: () => void;
  /** Checks a batch as one document first, and one by one when that is refused, as the deployed server does since. */
  checksTogether = false;
  /** Runs when a request with edits arrives, before they are read (what another device sent just before). */
  beforeUpdates?: () => void;
  /** Drops the connection instead of answering, once it has taken the edits of this many requests and one more. */
  loseAnswerIn: number | undefined;
  seq = 0;
  private url?: string;
  constructor(readonly sharedId: string) {}
  updateCount(): number {
    return this.requests.filter((request) => request.endsWith("/updates")).length;
  }
  text(): string {
    return JSON.stringify(this.remote.project());
  }
  /** Another device restored a version: the document starts over, in the next epoch. */
  restore(text: string): void {
    const document = JSON.parse(JSON.stringify(createBlankDocument())) as ObjectValue;
    withParagraph(document, "p_shared", text);
    const restored = new SharedDocument();
    restored.initialize(document, { sharedDocumentId: this.sharedId, epoch: ++this.epoch });
    this.remote.destroy();
    this.remote = restored;
  }
  async listen(): Promise<string> {
    if (this.url) return this.url;
    const server: Server = createServer(async (request, response) => {
      const json = (value: unknown, status = 200) => response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));
      this.requests.push(`${request.method} ${request.url}`);
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      if (request.url === "/health") return json({ protocol: 1, ...(this.revision ? { revision: this.revision } : {}) });
      const prefix = `/documents/${this.sharedId}`;
      if (!request.url?.startsWith(prefix)) return json({ error: "NOT_FOUND" }, 404);
      const action = request.url.slice(prefix.length + 1);
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown> : {};
      if ((action === "sync" || action === "updates") && body.epoch !== this.epoch) return json({ error: "EPOCH_CHANGED" }, 409);
      if (action === "sync")
        return json({ update: toBase64(this.remote.difference(fromBase64(String(body.vector)))), role: this.role, epoch: this.epoch, protocol: 1 });
      if (action === "snapshot") {
        if (this.failNextSnapshot) { this.failNextSnapshot = false; return json({ error: "UNAVAILABLE" }, 503); }
        json({ state: toBase64(this.remote.snapshot()), role: this.role, epoch: this.epoch, protocol: 1 });
        this.afterSnapshot?.();
        return;
      }
      if (action === "updates") {
        this.beforeUpdates?.();
        const acks: { operationId: string; seq: number }[] = [];
        const operations = (body.operations as { operationId: string; update: string }[]).map(({ operationId, update }) => {
          const bytes = fromBase64(update);
          return { operationId, update: bytes, hash: createHash("sha256").update(bytes).digest("hex") };
        });
        const validate = (document: ObjectValue) => {
          if (JSON.stringify(document).includes(RULE)) throw new Error("RULE");
        };
        let together = false;
        if (this.checksTogether && operations.length > 1) {
          // Applied in order, not merged: Yjs tidies the formats of a text after each update.
          const candidate = new SharedDocument(this.remote.snapshot());
          try {
            operations.forEach(({ update }) => candidate.applyUpdate(update));
            validate(candidate.project());
            together = mergeOperationUpdates(operations.map(({ update }) => update)).byteLength <= MAX_UPDATE_BYTES;
          } catch { /* One by one. */ } finally { candidate.destroy(); }
        }
        for (const { operationId, update, hash } of operations) {
          const receipt = this.receipts.get(operationId);
          if (receipt) {
            if (receipt.hash !== hash) return json({ error: "OPERATION_REUSED", operationId }, 409);
            acks.push({ operationId, seq: receipt.seq });
            continue;
          }
          // The operations before a refused one stay applied, as on the deployed server.
          try {
            if (!together) this.remote.prepareUpdate(update, validate).destroy();
          } catch (error) {
            const { message } = error as Error;
            return json({ error: this.code, reason: message === "RULE" ? this.reason : message, operationId }, 400);
          }
          this.remote.applyUpdate(update);
          this.receipts.set(operationId, { hash, seq: ++this.seq });
          acks.push({ operationId, seq: this.seq });
        }
        if (this.loseAnswerIn !== undefined && this.loseAnswerIn-- === 0) {
          this.loseAnswerIn = undefined;
          return request.socket.destroy();
        }
        return json({ acks });
      }
      json({ error: "NOT_FOUND" }, 404);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    cleanups.push(() => this.remote.destroy());
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("FIXTURE_PORT_REQUIRED");
    this.url = `http://127.0.0.1:${address.port}`;
    return this.url;
  }
}

function withParagraph(document: ObjectValue, id: string, text: string): void {
  const content = document.content as ObjectValue[];
  const paragraph = { type: "paragraph", id, children: [{ type: "text", text }] };
  const index = content.findIndex((block) => block.id === id);
  if (index >= 0) content.splice(index, 1, paragraph);
  else content.push(paragraph);
}
function withoutParagraph(document: ObjectValue, id: string): void {
  document.content = (document.content as ObjectValue[]).filter((block) => block.id !== id);
}
/** An editor replica: each edit returns its update, as the renderer sends it to main. */
function replica(state: Uint8Array) {
  const document = new SharedDocument(state);
  cleanups.push(() => document.destroy());
  return (change: (value: ObjectValue) => void): Uint8Array => {
    const before = document.project(), after = structuredClone(before), vector = document.vector();
    change(after);
    document.change(before, after);
    return document.difference(vector);
  };
}
function sharedServer(): FixtureServer {
  const server = new FixtureServer(randomUUID());
  const document = JSON.parse(JSON.stringify(createBlankDocument())) as ObjectValue;
  withParagraph(document, "p_shared", "共有教材の本文");
  server.remote.initialize(document, { sharedDocumentId: server.sharedId, epoch: 1 });
  return server;
}

/** Starts the app on `directory`; the first start writes the journal with `pending` unsent edits. */
async function start(server: FixtureServer, options: { pending?: Uint8Array[]; directory?: string; appVersion?: string; onEvent?: (event: CollaborationEvent) => void } = {}) {
  vi.stubEnv("SIGMA_COLLABORATION_URL", "");
  let directory = options.directory;
  const pendingIds: string[] = [];
  if (!directory) {
    directory = await fs.mkdtemp(path.join(os.tmpdir(), "sigma-refused-edits-"));
    directories.push(directory);
    const root = path.join(directory, "collaboration-v1");
    const shared = new SharedDocument(server.remote.snapshot());
    const journal = await SharedDocumentJournal.create(path.join(root, "documents", server.sharedId), {
      sharedDocumentId: server.sharedId, epoch: 1, protocol: 1, localFileId: "file", docId: shared.project().docId as string,
    }, shared);
    for (const update of options.pending ?? []) {
      const operationId = randomUUID();
      pendingIds.push(operationId);
      await journal.append(update, { operationId, actorId: actor, kind: "manual" }, true);
    }
    shared.destroy();
    await fs.writeFile(path.join(root, "registry.json"), JSON.stringify({ version: 1, files: {
      file: { sharedDocumentId: server.sharedId, actorId: actor, role: "editor", operationId: randomUUID(), initialized: true },
    } }));
  }
  const apiUrl = await server.listen();
  const events: CollaborationEvent[] = [];
  const local = new LocalSigmaDocStore(directory);
  const sessions = new CollaborationSessions(directory, local, (event) => { events.push(event); options.onEvent?.(event); }, options.appVersion ?? "0.548.0");
  Object.defineProperty(sessions, "auth", { value: {
    initialize: async () => {}, user: () => ({ id: actor }), cancelSignIn: () => {},
    accountSignal: () => new AbortController().signal, authorization: async () => "Bearer fixture", config: { apiUrl },
  } });
  await sessions.initialize();
  sessions.restrictCatalog(new Map([[server.sharedId, "editor" as const]]));
  let closed = false;
  const close = async () => { if (!closed) { closed = true; await sessions.close(); } };
  cleanups.push(close);
  const internal = sessions as unknown as {
    sessions: Map<string, { journal: SharedDocumentJournal; status: string }>;
    registry: { files: Record<string, { journalDirectory?: string }>; retiredJournals?: string[] };
  };
  const ledger = async () => (await fs.readFile(path.join(directory!, "data", "logs", "ledger.log"), "utf8").catch(() => ""))
    .split("\n").filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);
  const lastStatus = () => events.filter((event) => event.type === "status").at(-1);
  return { sessions, directory, events, internal, ledger, local, close, pendingIds, lastStatus };
}

describe("unsent edits the server refuses for its own rules (MISS.md R21)", () => {
  it("sends them once as one update, then stops resending them and says why, also after a restart", async () => {
    const server = sharedServer();
    const edit = replica(server.remote.snapshot());
    const pending = [
      edit((document) => withParagraph(document, "p_a", "オフラインで書いた本文")),
      edit((document) => withParagraph(document, "p_b", RULE)),
      edit((document) => withParagraph(document, "p_c", "その後に書いた本文")),
    ];
    const app = await start(server, { pending });
    await expect(app.sessions.flush("file", true)).rejects.toThrow("INVALID_REQUEST");
    // The edits one by one (the first is applied, the second refused), then all three as one update.
    expect(server.updateCount()).toBe(2);
    const session = app.internal.sessions.get("file")!;
    expect(session.status).toBe("sync-rejected");
    expect(session.journal.outbox()).toHaveLength(3);
    expect(app.lastStatus()).toMatchObject({ status: "sync-rejected", detail: {
      pendingOperations: 3, refusal: { code: "INVALID_REQUEST", reason: REASON, position: 2 },
    } });
    expect(server.text()).toContain("オフラインで書いた本文");
    expect(server.text()).not.toContain(RULE);

    // Background retries pull remote changes but do not send the refused edits again.
    await expect(app.sessions.flush("file", true)).rejects.toThrow("INVALID_REQUEST");
    await expect(app.sessions.flush("file", true)).rejects.toThrow("INVALID_REQUEST");
    expect(server.updateCount()).toBe(2);
    expect(server.requests.filter((request) => request.endsWith("/sync")).length).toBe(3);
    for (const text of ["オフラインで書いた本文", RULE, "その後に書いた本文"])
      expect(JSON.stringify(app.sessions.project("file"))).toContain(text);

    const ledger = await app.ledger();
    expect(ledger.filter((entry) => entry.event === "shared-document-edits-held")).toEqual([
      expect.objectContaining({ fileId: "file", pending: 3, merged: true, position: 2, refusedOperationId: app.pendingIds[1], code: "INVALID_REQUEST", status: 400, reason: REASON }),
    ]);
    // One failure is logged once, not on every retry.
    expect(ledger.filter((entry) => entry.event === "shared-document-sync-failed")).toHaveLength(1);
    expect(JSON.stringify(ledger)).not.toContain("オフライン");

    // Restarted with the same app and server, the edits still wait, and still say why.
    await app.close();
    const restarted = await start(server, { directory: app.directory });
    await expect(restarted.sessions.flush("file", true)).rejects.toThrow("INVALID_REQUEST");
    expect(server.updateCount()).toBe(2);
    expect(restarted.lastStatus()).toMatchObject({ status: "sync-rejected", detail: {
      pendingOperations: 3, refusal: { code: "INVALID_REQUEST", reason: REASON, position: 2 },
    } });
  });

  // A reason is the server's text: refused.json, the sharing details and the ledger keep only the words
  // this app knows (`readRefusalReason`), also from a refused.json another build wrote.
  it("keeps and logs only the words of the server's reason this app knows", async () => {
    const PRIVATE = ["hanakoYamada", "TanakaTaro", "taro.tanaka@example.com", "Tanaka"];
    const server = sharedServer();
    server.reason = "invalid_value@content.#.hanakoYamada in TanakaTaro < taro.tanaka@example.com";
    const edit = replica(server.remote.snapshot());
    const app = await start(server, { pending: [edit((document) => withParagraph(document, "p_b", RULE))] });
    await expect(app.sessions.flush("file", true)).rejects.toThrow("INVALID_REQUEST");
    const file = path.join(app.internal.sessions.get("file")!.journal.directory, "refused.json");
    const kept = JSON.parse(await fs.readFile(file, "utf8")) as Record<string, unknown>;
    expect(kept).toMatchObject({ code: "INVALID_REQUEST", reason: "invalid_value@content.#.*" });
    expect(app.lastStatus()).toMatchObject({ detail: { refusal: { code: "INVALID_REQUEST", reason: "invalid_value@content.#.*", position: 1 } } });
    expect((await app.ledger()).filter((entry) => entry.event === "shared-document-edits-held")).toEqual([
      expect.objectContaining({ code: "INVALID_REQUEST", reason: "invalid_value@content.#.*" }),
    ]);
    const written = `${await fs.readFile(file, "utf8")}${JSON.stringify(await app.ledger())}`;
    for (const text of PRIVATE) expect(written).not.toContain(text);

    // A refused.json written by another build, with the server's text as it came.
    await app.close();
    await fs.writeFile(file, JSON.stringify({ ...kept, code: "TANAKA taro", reason: "Tanaka in taro.tanaka@example.com", operationId: "TanakaTaro" }));
    const restarted = await start(server, { directory: app.directory });
    const held = await restarted.sessions.flush("file", true).then(() => undefined, (error: unknown) => error);
    expect(held).toMatchObject({ message: "HTTP_400", details: { action: "updates" } });
    expect(held).not.toHaveProperty("details.reason");
    expect(restarted.lastStatus()).toMatchObject({ detail: { refusal: { code: "HTTP_400" } } });
    expect(restarted.lastStatus()).not.toHaveProperty("detail.refusal.reason");
    expect(restarted.lastStatus()).not.toHaveProperty("detail.refusal.position");
    const later = JSON.stringify(await restarted.ledger());
    for (const text of PRIVATE) expect(later).not.toContain(text);
  });

  it("tries them once more after the app or the server is updated, or when the user retries", async () => {
    const server = sharedServer();
    server.revision = "deploy-1";
    const edit = replica(server.remote.snapshot());
    const pending = [edit((document) => withParagraph(document, "p_b", RULE)), edit((document) => withParagraph(document, "p_c", "その後の本文"))];
    const app = await start(server, { pending, appVersion: "0.548.0" });
    await expect(app.sessions.flush("file", true)).rejects.toThrow("INVALID_REQUEST");
    expect(server.updateCount()).toBe(2);
    await app.close();

    const updated = await start(server, { directory: app.directory, appVersion: "0.549.0" });
    await expect(updated.sessions.flush("file", true)).rejects.toThrow("INVALID_REQUEST");
    // Straight to one merged update: the oldest edit alone would be refused again.
    expect(server.updateCount()).toBe(3);
    await expect(updated.sessions.flush("file", true)).rejects.toThrow("INVALID_REQUEST");
    expect(server.updateCount()).toBe(3);
    await updated.close();

    server.revision = "deploy-2";
    const redeployed = await start(server, { directory: app.directory, appVersion: "0.549.0" });
    await expect(redeployed.sessions.flush("file", true)).rejects.toThrow("INVALID_REQUEST");
    expect(server.updateCount()).toBe(4);
    await expect(redeployed.sessions.flush("file", true)).rejects.toThrow("INVALID_REQUEST");
    expect(server.updateCount()).toBe(4);

    // The retry button.
    await expect(redeployed.sessions.flush("file", true, true)).rejects.toThrow("INVALID_REQUEST");
    expect(server.updateCount()).toBe(5);
    await expect(redeployed.sessions.flush("file", true)).rejects.toThrow("INVALID_REQUEST");
    expect(server.updateCount()).toBe(5);
  });

  it("gets them through as one update when a later edit undid what the server refuses", async () => {
    const server = sharedServer();
    const edit = replica(server.remote.snapshot());
    const pending = [
      edit((document) => withParagraph(document, "p_b", RULE)),
      edit((document) => withoutParagraph(document, "p_b")),
      edit((document) => withParagraph(document, "p_c", "消した後に書いた本文")),
    ];
    const app = await start(server, { pending });
    await app.sessions.flush("file", true);
    expect(server.updateCount()).toBe(2);
    expect(app.internal.sessions.get("file")!.journal.outbox()).toEqual([]);
    expect(app.lastStatus()).toMatchObject({ status: "saved", detail: { pendingOperations: 0 } });
    expect(app.lastStatus()).not.toHaveProperty("detail.refusal");
    expect(server.text()).toContain("消した後に書いた本文");
    expect(server.text()).not.toContain(RULE);
    expect((await app.ledger()).filter((entry) => entry.event === "shared-document-edits-merged")).toEqual([
      expect.objectContaining({ fileId: "file", merged: 3, held: false, code: "INVALID_REQUEST", reason: REASON }),
    ]);
  });

  it("sends held edits again once a new edit removes what the server refuses", async () => {
    const server = sharedServer();
    const edit = replica(server.remote.snapshot());
    const app = await start(server, { pending: [edit((document) => withParagraph(document, "p_b", RULE))] });
    await expect(app.sessions.flush("file", true)).rejects.toThrow("INVALID_REQUEST");
    expect(server.updateCount()).toBe(1);

    await app.sessions.update("file", toBase64(edit((document) => withoutParagraph(document, "p_b"))), randomUUID(), "manual", 1);
    // While it waits for its retry, the document still says its edits are refused.
    expect(app.internal.sessions.get("file")!.status).toBe("sync-rejected");
    await app.sessions.flush("file", true);
    expect(server.updateCount()).toBe(2);
    expect(app.internal.sessions.get("file")!.journal.outbox()).toEqual([]);
    expect(app.lastStatus()).toMatchObject({ status: "saved" });
    expect(await fs.access(path.join(app.internal.sessions.get("file")!.journal.directory, "refused.json")).then(() => true, () => false)).toBe(false);
  });

  it("keeps this device's version as a copy with every unsent edit, then follows the server's version and keeps the old record", async () => {
    const server = sharedServer();
    const edit = replica(server.remote.snapshot());
    const pending = [
      edit((document) => withParagraph(document, "p_a", "オフラインで書いた本文")),
      edit((document) => withParagraph(document, "p_b", RULE)),
      edit((document) => withParagraph(document, "p_c", "その後に書いた本文")),
    ];
    const app = await start(server, { pending });
    await expect(app.sessions.flush("file", true)).rejects.toThrow("INVALID_REQUEST");
    const before = app.internal.sessions.get("file")!.journal.directory;

    const copy = await app.sessions.keepCopyAndFollowServer("file", "共有教材 のコピー");
    expect(copy.title).toBe("共有教材 のコピー");
    const kept = JSON.stringify(await app.local.withLocalLibrary(() => app.local.loadDocument(copy.fileId)));
    for (const text of ["共有教材の本文", "オフラインで書いた本文", RULE, "その後に書いた本文"]) expect(kept).toContain(text);

    // The shared document is the server's version now, and syncs. An edit that still names the previous
    // record (its window had not taken the new one) is kept there and in the copy, never in the new one.
    const session = app.internal.sessions.get("file")!;
    expect(session.journal.directory).not.toBe(before);
    expect(app.sessions.describe("file").journal).toBe(path.basename(session.journal.directory));
    const late = randomUUID();
    await app.sessions.update("file", toBase64(edit((document) => withParagraph(document, "p_x", "前の記録での編集"))), late, "manual", 1, path.basename(before));
    expect(session.journal.outbox()).toEqual([]);
    expect(JSON.stringify(app.sessions.project("file"))).not.toContain("前の記録での編集");
    const copied = JSON.stringify(await app.local.withLocalLibrary(() => app.local.loadDocument(copy.fileId)));
    for (const text of ["オフラインで書いた本文", RULE, "前の記録での編集"]) expect(copied).toContain(text);
    expect(JSON.stringify(app.sessions.project("file"))).not.toContain(RULE);
    expect(JSON.stringify(app.sessions.project("file"))).toContain("オフラインで書いた本文");
    expect(app.events).toContainEqual({ type: "reset", fileId: "file" });
    expect(app.lastStatus()).toMatchObject({ status: "saved", detail: { pendingOperations: 0 } });
    expect(app.lastStatus()).not.toHaveProperty("detail.refusal");
    const updates = server.updateCount();
    await app.sessions.update("file", toBase64(replica(server.remote.snapshot())((document) => withParagraph(document, "p_d", "戻した後の本文"))), randomUUID(), "manual", 1);
    await app.sessions.flush("file", true);
    expect(server.updateCount()).toBe(updates + 1);
    expect(server.text()).toContain("戻した後の本文");

    // The old record stays on disk with every unsent edit, and is never opened or sent again.
    const old = await SharedDocumentJournal.open(before);
    expect(old.outbox().map((item) => item.identity.operationId)).toEqual([...app.pendingIds, late]);
    old.document.destroy();
    expect(app.internal.registry.retiredJournals).toContain(path.basename(before));
    expect(JSON.parse(await fs.readFile(path.join(before, "retired.json"), "utf8"))).toMatchObject({ localFileId: "file", copyFileId: copy.fileId });
    expect((await app.ledger()).filter((entry) => entry.event === "shared-document-followed-server")).toEqual([
      expect.objectContaining({ fileId: "file", copyFileId: copy.fileId, pending: 3, retiredJournal: path.basename(before) }),
    ]);
    expect((await app.ledger()).filter((entry) => entry.event === "shared-document-followed-edit-kept")).toEqual([
      expect.objectContaining({ fileId: "file", copyFileId: copy.fileId, operationId: late, retiredJournal: path.basename(before) }),
    ]);
    await expect(fs.access(path.join(app.directory, "collaboration-v1", "follow-server-file.json"))).rejects.toThrow();

    await app.close();
    const restarted = await start(server, { directory: app.directory });
    await restarted.sessions.flush("file", true);
    expect(server.updateCount()).toBe(updates + 1);
    expect(JSON.stringify(restarted.sessions.project("file"))).toContain("戻した後の本文");
    expect(restarted.internal.sessions.get("file")!.journal.directory).toBe(session.journal.directory);
    await expect(fs.access(before)).resolves.toBeUndefined();
  });

  // Review of #574: an interrupted call left a copy; someone removed the unsent paragraph from it; calling
  // again used that copy and retired the old record, so the paragraph was only in the retired journal.
  it("does not use a copy an interrupted call left once it no longer holds the unsent edits", async () => {
    const server = sharedServer();
    const edit = replica(server.remote.snapshot());
    const app = await start(server, { pending: [
      edit((document) => withParagraph(document, "p_b", RULE)),
      edit((document) => withParagraph(document, "p_c", "未同期の段落")),
    ] });
    await expect(app.sessions.flush("file", true)).rejects.toThrow("INVALID_REQUEST");
    const copies = async () => (await app.local.withLocalLibrary(() => app.local.listFiles())).filter((file) => file.title.startsWith("共有教材 のコピー"));
    const load = (fileId: string) => app.local.withLocalLibrary(() => app.local.loadDocument(fileId));

    server.failNextSnapshot = true;
    await expect(app.sessions.keepCopyAndFollowServer("file", "共有教材 のコピー")).rejects.toThrow("HTTP_503");
    const [left] = await copies();
    // The unsent paragraph is removed from the copy before calling again.
    const document = (await load(left.fileId))!;
    const saved = await app.local.withLocalLibrary(() => app.local.saveDocument(left.fileId, {
      ...document, content: document.content.filter((block) => block.id !== "p_c"),
    }, { expectedRevision: left.revision }));
    expect(saved.ok).toBe(true);

    const copy = await app.sessions.keepCopyAndFollowServer("file", "共有教材 のコピー");
    // A new copy holds every unsent edit; the one that was changed is left as it is.
    expect(copy.fileId).not.toBe(left.fileId);
    expect(await copies()).toHaveLength(2);
    const kept = JSON.stringify(await load(copy.fileId));
    expect(kept).toContain("未同期の段落");
    expect(kept).toContain(RULE);
    expect(JSON.stringify(await load(left.fileId))).not.toContain("未同期の段落");
    expect((await app.ledger()).filter((entry) => entry.event === "shared-document-followed-server"))
      .toEqual([expect.objectContaining({ copyFileId: copy.fileId })]);
  });

  it("finishes an interrupted follow by calling again, making the copy once, or again with the edits made since", async () => {
    const server = sharedServer();
    const edit = replica(server.remote.snapshot());
    const app = await start(server, { pending: [edit((document) => withParagraph(document, "p_b", RULE))] });
    await expect(app.sessions.flush("file", true)).rejects.toThrow("INVALID_REQUEST");
    const copies = async () => (await app.local.withLocalLibrary(() => app.local.listFiles())).filter((file) => file.title.startsWith("共有教材 のコピー"));

    server.failNextSnapshot = true;
    await expect(app.sessions.keepCopyAndFollowServer("file", "共有教材 のコピー")).rejects.toThrow("HTTP_503");
    expect(await copies()).toHaveLength(1);
    // Nothing switched: the edits still wait, and still say why.
    expect(app.internal.sessions.get("file")!.journal.outbox()).toHaveLength(1);
    expect(app.internal.sessions.get("file")!.status).toBe("sync-rejected");

    // Again, with nothing edited since: the same copy.
    server.failNextSnapshot = true;
    await expect(app.sessions.keepCopyAndFollowServer("file", "共有教材 のコピー")).rejects.toThrow("HTTP_503");
    expect(await copies()).toHaveLength(1);

    // An edit made since is not in that copy: the next call makes one that has it.
    await app.sessions.update("file", toBase64(edit((document) => withParagraph(document, "p_e", "中断の後に書いた本文"))), randomUUID(), "manual", 1);
    const copy = await app.sessions.keepCopyAndFollowServer("file", "共有教材 のコピー");
    const all = await copies();
    expect(all).toHaveLength(2);
    expect(JSON.stringify(await app.local.withLocalLibrary(() => app.local.loadDocument(copy.fileId)))).toContain("中断の後に書いた本文");
    expect(JSON.stringify(app.sessions.project("file"))).not.toContain(RULE);
  });
});

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
/**
 * Holds the registry write (the moment the record is switched) until the returned `proceed`, and says when
 * it is reached. What the test does meanwhile runs from the test, as an editor's call would, not inside the switch.
 */
function holdRegistryWrite(onReach: () => void | Promise<void> = () => {}) {
  const open = fs.open.bind(fs);
  let reached!: () => void;
  const reachedAt = new Promise<void>((resolve) => { reached = resolve; });
  let proceed!: () => void;
  const proceeding = new Promise<void>((resolve) => { proceed = resolve; });
  let held = false;
  vi.spyOn(fs, "open").mockImplementation(async (...args: Parameters<typeof fs.open>) => {
    if (!held && typeof args[0] === "string" && /registry\.json\.[^/]+\.tmp$/.test(args[0])) {
      held = true;
      reached();
      await onReach();
      await proceeding;
    }
    return open(...args);
  });
  return { reached: reachedAt, proceed };
}

type RegistryFailure = "temporary file" | "rename" | "directory sync";
/**
 * Makes the next writes of the registry fail at `points`, one each, as a full disk does (ENOSPC): before the
 * new registry is in place (its temporary file, the rename), or after (the folder's sync).
 */
function failRegistryWrites(registry: string, points: RegistryFailure[]) {
  const open = fs.open.bind(fs);
  const rename = fs.rename.bind(fs);
  const left = [...points];
  let renamed = false;
  const fail = (point: RegistryFailure) => {
    if (left[0] !== point) return;
    left.shift();
    throw Object.assign(new Error(`ENOSPC: no space left on device (${point})`), { code: "ENOSPC" });
  };
  vi.spyOn(fs, "open").mockImplementation(async (...args: Parameters<typeof fs.open>) => {
    const [file] = args;
    if (typeof file === "string" && file.startsWith(`${registry}.`) && file.endsWith(".tmp")) fail("temporary file");
    if (renamed && file === path.dirname(registry)) { renamed = false; fail("directory sync"); }
    return open(...args);
  });
  vi.spyOn(fs, "rename").mockImplementation(async (...args: Parameters<typeof fs.rename>) => {
    if (args[1] === registry) fail("rename");
    await rename(...args);
    if (args[1] === registry) renamed = true;
  });
  return { done: () => left.length === 0 };
}

// Review of #574: switching to the server's version raced the editor and the copy, and the registry changed
// in memory before it was on disk. Each case below is a step of the review, as a test.
describe("following the server's version while the material is in use (review of #574)", () => {
  async function refused(options: Parameters<typeof start>[1] & { extra?: (document: ObjectValue) => void } = {}) {
    const server = sharedServer();
    const edit = replica(server.remote.snapshot());
    const app = await start(server, { ...options, pending: [
      edit((document) => withParagraph(document, "p_b", RULE)),
      edit((document) => withParagraph(document, "p_c", "未同期の段落")),
    ] });
    await expect(app.sessions.flush("file", true)).rejects.toThrow("INVALID_REQUEST");
    const record = app.internal.sessions.get("file")!.journal.directory;
    const load = (fileId: string) => app.local.withLocalLibrary(() => app.local.loadDocument(fileId));
    const copies = async () => (await app.local.withLocalLibrary(() => app.local.listFiles())).filter((file) => file.title.startsWith("共有教材 のコピー"));
    return { server, edit, app, record, load, copies };
  }

  // 2: the last check of the copy, then (while the registry was written) a save removed the unsent paragraph
  // from the copy, and the switch went on with that copy.
  it("checks the copy and switches as one step: a save of the copy waits until the switch is done", async () => {
    const { app, load, copies } = await refused();
    const write = holdRegistryWrite();
    const switching = app.sessions.keepCopyAndFollowServer("file", "共有教材 のコピー");
    await write.reached;
    // Someone removes the unsent paragraph from the copy while the switch waits for the registry.
    const [made] = await copies();
    const document = (await load(made.fileId))!;
    const saving = app.local.withLocalLibrary(() => app.local.saveDocument(made.fileId, {
      ...document, content: document.content.filter((block) => block.id !== "p_c"),
    }, { expectedRevision: made.revision }));
    await Promise.race([saving, delay(200)]);
    // When the record is switched, the copy still holds every unsent edit.
    const atSwitch = JSON.stringify(await load(made.fileId));
    write.proceed();
    const copy = await switching;
    expect(copy.fileId).toBe(made.fileId);
    expect(atSwitch).toContain("未同期の段落");
    expect(atSwitch).toContain(RULE);
    // The save goes through after the switch: an edit of the copy, made after it held everything.
    expect(await saving).toMatchObject({ ok: true });
  });

  // 3: input went on while the switch was being made; an edit queued behind it was refused (EPOCH_CHANGED)
  // and was in none of the copy, the old record and the new shared material.
  it("stops input in the window and saves what it took before switching: nothing typed meanwhile is lost", async () => {
    let onEvent: (event: CollaborationEvent) => void = () => {};
    const { app, edit, record, load } = await refused({ onEvent: (event) => onEvent(event) });
    // The editor window: it types all along, sending each edit after the last one was saved, as the
    // renderer does, and answers a stop once what it sent has been saved.
    const window = 7;
    app.sessions.addWriter(window);
    let pause: string | undefined;
    let stopped = false;
    onEvent = (event) => {
      if (event.type === "input" && event.fileId === "file") pause = event.paused ? event.pauseId : undefined;
    };
    const typed: string[] = [];
    const refusedEdits: unknown[] = [];
    let answered: string | undefined;
    const typing = (async () => {
      for (let n = 0; !stopped; n++) {
        if (pause) {
          if (answered !== pause) app.sessions.inputPaused(window, "file", answered = pause, true);
        } else {
          const text = `切り替え中の入力${n}`;
          await app.sessions.update("file", toBase64(edit((document) => withParagraph(document, `p_t${n}`, text))), randomUUID(), "manual", 1, path.basename(record))
            .then(() => { typed.push(text); }, (error: unknown) => { refusedEdits.push(error); });
        }
        await delay(1);
      }
    })();
    while (typed.length < 3) await delay(1);
    // The registry write takes a while, as on a slow disk.
    const write = holdRegistryWrite(() => delay(50));
    write.proceed();
    const copy = await app.sessions.keepCopyAndFollowServer("file", "共有教材 のコピー");
    stopped = true;
    await typing;
    expect(refusedEdits).toEqual([]);
    const kept = JSON.stringify(await load(copy.fileId));
    for (const text of typed) expect(kept).toContain(text);
    // Input stopped once, and came back after the switch.
    expect(app.events.filter((event) => event.type === "input")).toEqual([
      { type: "input", fileId: "file", pauseId: answered, paused: true },
      { type: "input", fileId: "file", pauseId: answered, paused: false },
    ]);
  });

  // 3, continued: an edit that still reaches main while the record is being switched (from a window the
  // stop did not reach) is kept in the old record and in the copy.
  it("keeps an edit that reaches main while the record is switched in the copy", async () => {
    const { app, edit, record, load } = await refused();
    const write = holdRegistryWrite();
    const switching = app.sessions.keepCopyAndFollowServer("file", "共有教材 のコピー");
    await write.reached;
    const late = randomUUID();
    const sending = app.sessions.update("file", toBase64(edit((document) => withParagraph(document, "p_late", "切り替えの最中に届いた入力"))), late, "manual", 1, path.basename(record));
    write.proceed();
    const copy = await switching;
    await expect(sending).resolves.toBeUndefined();
    expect(JSON.stringify(await load(copy.fileId))).toContain("切り替えの最中に届いた入力");
    expect(JSON.stringify(app.sessions.project("file"))).not.toContain("切り替えの最中に届いた入力");
    const old = await SharedDocumentJournal.open(record);
    expect(old.outbox().map((item) => item.identity.operationId)).toContain(late);
    old.document.destroy();
  });

  // 4: the registry write failed (ENOSPC) after memory already named the new record; input went on in the
  // old one, a sync wrote the registry, and after a restart the edits were only in the retired record.
  it("leaves the record in use when the registry cannot be written, so nothing written after is lost", async () => {
    const { server, app, edit, record } = await refused();
    // The disk is full when the registry is written to switch the record.
    const failing = failRegistryWrites(path.join(app.directory, "collaboration-v1", "registry.json"), ["temporary file"]);
    // The user is told.
    await expect(app.sessions.keepCopyAndFollowServer("file", "共有教材 のコピー")).rejects.toThrow("ENOSPC");
    expect(failing.done()).toBe(true);
    // Memory still names the record in use, as the disk does.
    expect(app.internal.registry.files.file.journalDirectory ?? server.sharedId).toBe(path.basename(record));
    expect(app.internal.registry.retiredJournals ?? []).not.toContain(path.basename(record));
    expect(app.internal.sessions.get("file")!.journal.directory).toBe(record);

    // Typing goes on, and a sync writes the registry (the server gives another role).
    await app.sessions.update("file", toBase64(edit((document) => withParagraph(document, "p_after", "失敗の後に書いた本文"))), randomUUID(), "manual", 1, path.basename(record));
    server.role = "admin";
    await expect(app.sessions.flush("file", true)).rejects.toThrow("INVALID_REQUEST");
    const written = JSON.parse(await fs.readFile(path.join(app.directory, "collaboration-v1", "registry.json"), "utf8")) as { files: Record<string, { role: string; journalDirectory?: string }>; retiredJournals?: string[] };
    expect(written.files.file.role).toBe("admin");

    await app.close();
    const restarted = await start(server, { directory: app.directory });
    await restarted.sessions.read("file");
    expect(restarted.internal.sessions.get("file")!.journal.directory).toBe(record);
    expect(JSON.stringify(restarted.sessions.project("file"))).toContain("失敗の後に書いた本文");
    expect(JSON.stringify(restarted.sessions.project("file"))).toContain("未同期の段落");
    // Calling again then switches, with a copy that has it.
    const copy = await restarted.sessions.keepCopyAndFollowServer("file", "共有教材 のコピー");
    expect(JSON.stringify(await restarted.local.withLocalLibrary(() => restarted.local.loadDocument(copy.fileId)))).toContain("失敗の後に書いた本文");
  });

  // 4, from the review comment on #574: the write can also fail at the rename, or after it (the folder's
  // sync, with the new registry already in place). Memory and the disk both keep naming the record in use,
  // so calling again in the same run uses the copy already made.
  it.each<RegistryFailure>(["temporary file", "rename", "directory sync"])("keeps the record in use when the registry write fails at its %s, and calling again uses the copy made", async (point) => {
    const { app, record, load, copies } = await refused();
    const registry = path.join(app.directory, "collaboration-v1", "registry.json");
    const before = JSON.parse(await fs.readFile(registry, "utf8")) as unknown;
    const failing = failRegistryWrites(registry, [point]);
    await expect(app.sessions.keepCopyAndFollowServer("file", "共有教材 のコピー")).rejects.toThrow("ENOSPC");
    expect(failing.done()).toBe(true);
    expect(JSON.parse(await fs.readFile(registry, "utf8"))).toEqual(before);
    expect(app.internal.registry.files.file.journalDirectory).toBeUndefined();
    expect(app.internal.registry.retiredJournals ?? []).not.toContain(path.basename(record));
    const session = app.internal.sessions.get("file")!;
    expect(session.journal.directory).toBe(record);
    expect(session.journal.outbox()).toHaveLength(2);
    expect(session.status).not.toBe("save-error");
    const [made] = await copies();

    const copy = await app.sessions.keepCopyAndFollowServer("file", "共有教材 のコピー");
    expect(copy.fileId).toBe(made.fileId);
    expect(await copies()).toHaveLength(1);
    expect(JSON.stringify(await load(copy.fileId))).toContain("未同期の段落");
    expect(app.internal.registry.retiredJournals).toContain(path.basename(record));
  });

  // 4, continued: when the registry cannot be put back either, the disk may name the new record. The old one
  // then takes no more edits (and says so), so none goes only into a record the next start does not open.
  it("stops taking edits on the record when the registry cannot be put back either", async () => {
    const { server, app, edit, record } = await refused();
    const registry = path.join(app.directory, "collaboration-v1", "registry.json");
    const failing = failRegistryWrites(registry, ["directory sync", "temporary file"]);
    await expect(app.sessions.keepCopyAndFollowServer("file", "共有教材 のコピー")).rejects.toThrow("ENOSPC");
    expect(failing.done()).toBe(true);
    expect(app.internal.sessions.get("file")!.status).toBe("save-error");
    expect(app.lastStatus()).toMatchObject({ fileId: "file", status: "save-error" });
    await expect(app.sessions.update("file", toBase64(edit((document) => withParagraph(document, "p_after", "止めた後の入力"))), randomUUID(), "manual", 1, path.basename(record)))
      .rejects.toThrow();
    vi.restoreAllMocks();

    // After a restart the disk decides. Every edit taken before is in the copy.
    await app.close();
    const restarted = await start(server, { directory: app.directory });
    const [made] = (await restarted.local.withLocalLibrary(() => restarted.local.listFiles())).filter((file) => file.title.startsWith("共有教材 のコピー"));
    const kept = JSON.stringify(await restarted.local.withLocalLibrary(() => restarted.local.loadDocument(made.fileId)));
    expect(kept).toContain("未同期の段落");
    expect(kept).toContain(RULE);
  });

  // From the re-review of #574: the registry could not be written, then another device restored the shared
  // document (the server is at epoch 2), and the call was made again. It took the journal the first call
  // prepared (epoch 1), the sync after the switch failed (EPOCH_CHANGED), and the call still said it was done.
  it("a call after the registry could not be written takes the server's version as it is now", async () => {
    const { server, app, record, load, copies } = await refused();
    const root = path.join(app.directory, "collaboration-v1");
    const failing = failRegistryWrites(path.join(root, "registry.json"), ["temporary file"]);
    await expect(app.sessions.keepCopyAndFollowServer("file", "共有教材 のコピー")).rejects.toThrow("ENOSPC");
    expect(failing.done()).toBe(true);
    const intent = JSON.parse(await fs.readFile(path.join(root, "follow-server-file.json"), "utf8")) as { journalDirectory: string };
    const prepared = path.join(root, "documents", intent.journalDirectory);
    expect((await SharedDocumentJournal.inspect(prepared)).binding.epoch).toBe(1);
    server.restore("復元した本文");

    const copy = await app.sessions.keepCopyAndFollowServer("file", "共有教材 のコピー");
    const session = app.internal.sessions.get("file")!;
    expect(session.journal.binding.epoch).toBe(2);
    expect(session.journal.directory).not.toBe(prepared);
    expect(JSON.stringify(app.sessions.project("file"))).toContain("復元した本文");
    expect(session.status).toBe("saved");
    // The copy the first call made is used, with every unsent edit; the record before is retired.
    expect((await copies()).map((file) => file.fileId)).toEqual([copy.fileId]);
    expect(JSON.stringify(await load(copy.fileId))).toContain("未同期の段落");
    expect(app.internal.registry.retiredJournals).toContain(path.basename(record));
    // The journal prepared for epoch 1 stays on disk, marked so that nothing opens it.
    await expect(fs.access(path.join(prepared, "retired.json"))).resolves.toBeUndefined();
    expect(app.internal.registry.files.file.journalDirectory).toBe(path.basename(session.journal.directory));
  });

  // The same re-review: the call said it was done even when the record could not sync after the switch.
  it("says the call failed when the record cannot sync after the switch, and keeps the copy and the switch", async () => {
    const { server, app, record, load, copies } = await refused();
    // Another device restores the document right after this one read the server's version.
    server.afterSnapshot = () => { server.afterSnapshot = undefined; server.restore("その後に復元した本文"); };
    await expect(app.sessions.keepCopyAndFollowServer("file", "共有教材 のコピー")).rejects.toThrow(/EPOCH/);
    expect(app.lastStatus()).toMatchObject({ fileId: "file", status: "epoch-error" });
    const [made] = await copies();
    expect(JSON.stringify(await load(made.fileId))).toContain("未同期の段落");
    expect(app.internal.registry.retiredJournals).toContain(path.basename(record));
  });

  // 5: refused.json kept a code this app does not know and the server's revision as it came.
  it("keeps neither a code it does not know nor the server's revision text in refused.json", async () => {
    const PRIVATE = ["TANAKA", "taro.tanaka"];
    const server = sharedServer();
    server.code = "TANAKA_TARO";
    server.revision = "deploy by taro.tanaka@example.com";
    const edit = replica(server.remote.snapshot());
    const app = await start(server, { pending: [edit((document) => withParagraph(document, "p_b", RULE))] });
    await expect(app.sessions.flush("file", true)).rejects.toThrow("HTTP_400");
    const file = path.join(app.internal.sessions.get("file")!.journal.directory, "refused.json");
    const revisionHash = createHash("sha256").update(server.revision).digest("hex");
    const kept = JSON.parse(await fs.readFile(file, "utf8")) as Record<string, unknown>;
    expect(kept).toMatchObject({ code: "HTTP_400", status: 400, serverRevisionHash: revisionHash });
    expect(kept).not.toHaveProperty("serverRevision");
    for (const text of PRIVATE) expect(JSON.stringify(kept)).not.toContain(text);
    const updates = server.updateCount();

    // A refused.json another build wrote, with the code and the revision as the server sent them.
    await app.close();
    const { serverRevisionHash: _hash, ...rest } = kept;
    void _hash;
    await fs.writeFile(file, JSON.stringify({ ...rest, code: "TANAKA_TARO", serverRevision: server.revision }));
    const restarted = await start(server, { directory: app.directory });
    await expect(restarted.sessions.flush("file", true)).rejects.toThrow("HTTP_400");
    // The same server: the edits are not sent again.
    expect(server.updateCount()).toBe(updates);
    expect(restarted.lastStatus()).toMatchObject({ detail: { refusal: { code: "HTTP_400" } } });
    const rewritten = await fs.readFile(file, "utf8");
    expect(JSON.parse(rewritten)).toMatchObject({ code: "HTTP_400", serverRevisionHash: revisionHash });
    for (const text of PRIVATE) expect(rewritten).not.toContain(text);
  });
});

// Two references to one target differ in a mark (`repeated-references.ts`). Two people who move one reference to
// different places at once give it to both, a document the server refuses and no app can read.
describe("a reference two people moved to different places at once", () => {
  const run = () => ({ type: "text", text: "鉄則1", reference: { kind: "document", id: "catalog_99999999-9999-4999-8999-999999999999#r1" } });
  const move = (id: string) => (document: ObjectValue) => {
    withParagraph(document, "p_shared", "共有教材の本文");
    (document.content as ObjectValue[]).push({ type: "paragraph", id, children: [run()] });
  };
  const withReference = () => {
    const server = sharedServer();
    server.checksTogether = true;
    const written = replica(server.remote.snapshot())((document) => { (document.content as ObjectValue[]).find(({ id }) => id === "p_shared")!.children = [run()]; });
    server.remote.applyUpdate(written);
    return server;
  };
  const references = (document: unknown) => [...JSON.stringify(document).matchAll(/"id":"(catalog_[^"]+)"/g)].map(([, id]) => id);
  const expectBoth = (document: unknown) => {
    const ids = references(document);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    expect(JSON.stringify(document)).toContain("p_mine");
    expect(JSON.stringify(document)).toContain("p_theirs");
  };

  it("reaches the server from an edit that waited on this device, and the journal can be read back", async () => {
    const server = withReference();
    const mine = replica(server.remote.snapshot())(move("p_mine"));
    const theirs = replica(server.remote.snapshot())(move("p_theirs"));
    const app = await start(server, { pending: [mine] });
    server.remote.applyUpdate(theirs);
    await app.sessions.flush("file", true);
    expectBoth(server.remote.project());
    expectBoth(app.sessions.project("file"));
    expect(app.internal.sessions.get("file")!.journal.outbox()).toEqual([]);
    expect(app.lastStatus()).toMatchObject({ status: "saved", detail: { pendingOperations: 0 } });
    await app.close();
    const restarted = await start(server, { directory: app.directory });
    await restarted.sessions.flush("file", true);
    expectBoth(restarted.sessions.project("file"));
    expect(restarted.sessions.project("file")).toEqual(server.remote.project());
  });

  it("is saved when the window made its edit before it heard of the other one", async () => {
    const server = withReference();
    const edit = replica(server.remote.snapshot());
    const theirs = replica(server.remote.snapshot())(move("p_theirs"));
    const app = await start(server);
    server.remote.applyUpdate(theirs);
    await app.sessions.flush("file", true);
    const given = app.events.filter((event) => event.type === "update").length;
    await app.sessions.update("file", toBase64(edit(move("p_mine"))), randomUUID(), "manual", 1);
    expectBoth(app.sessions.project("file"));
    // The window hears of the mark its edit got.
    const [echo] = app.events.filter((event) => event.type === "update").slice(given);
    const window = new SharedDocument(server.remote.snapshot());
    window.applyUpdate(fromBase64(echo.type === "update" ? echo.update : ""));
    expect(window.project()).toEqual(app.sessions.project("file"));
    window.destroy();
    await app.sessions.flush("file", true);
    expect(server.remote.project()).toEqual(app.sessions.project("file"));
    expect(app.lastStatus()).toMatchObject({ status: "saved" });
  });

  // Review of #669: the marks that separate the two wait after every other unsent edit. Edits too large to be sent
  // as one update left the server with the repeat alone, which it refuses, so nothing of this device reached it.
  describe("and more was written offline than one update holds", () => {
    const large = (id: string) => (document: ObjectValue) => withParagraph(document, id, id.repeat(Math.ceil(1_150_000 / id.length)));
    const unsent = (app: Awaited<ReturnType<typeof start>>) => app.internal.sessions.get("file")!.journal.outbox();
    const expectSaved = (app: Awaited<ReturnType<typeof start>>, server: FixtureServer) => {
      expect(app.lastStatus()).toMatchObject({ status: "saved", detail: { pendingOperations: 0 } });
      expect(app.lastStatus()).not.toHaveProperty("detail.refusal");
      expect(unsent(app)).toEqual([]);
      const ids = references(server.remote.project());
      expect(new Set(ids).size).toBe(ids.length);
      expect(app.sessions.project("file")).toEqual(server.remote.project());
    };
    /** Makes `changes` one after another on this device; they are more than one update holds. */
    const writeOffline = (server: FixtureServer, ...changes: ((document: ObjectValue) => void)[]) => {
      const pending = changes.map(replica(server.remote.snapshot()));
      expect(pending.every((update) => update.byteLength <= MAX_UPDATE_BYTES)).toBe(true);
      expect(mergeOperationUpdates(pending).byteLength).toBeGreaterThan(MAX_UPDATE_BYTES);
      return pending;
    };

    it.each([[true, true], [true, false], [false, true]])("is saved (the other person moved it too: %s; the server checks a batch together: %s)", async (conflicts, together) => {
      const server = withReference();
      server.checksTogether = together;
      const theirs = replica(server.remote.snapshot())(move("p_theirs"));
      const app = await start(server, { pending: writeOffline(server, move("p_mine"), large("p_a"), large("p_b")) });
      if (conflicts) server.remote.applyUpdate(theirs);
      await app.sessions.flush("file", true);
      expectSaved(app, server);
      if (conflicts) expectBoth(server.remote.project());
      for (const id of ["p_a", "p_b"]) expect(server.text()).toContain(id);
      // Each edit keeps its own id, except the one that went with its marks.
      expect(app.pendingIds.map((id) => server.receipts.has(id))).toEqual([!conflicts, true, true]);
      expect((await app.ledger()).filter(({ event }) => String(event).startsWith("shared-document-"))).toEqual(conflicts
        ? [expect.objectContaining({ event: "shared-document-edit-separated", fileId: "file", pending: 4, code: "INVALID_REQUEST", reason: "DUPLICATE_ID" })] : []);
    });

    it("is saved when the move was made in the middle, and the reference was typed on later", async () => {
      const server = withReference();
      const theirs = replica(server.remote.snapshot())(move("p_theirs"));
      const typeOn = (text: string) => (document: ObjectValue) => {
        const [first] = (document.content as ObjectValue[]).find(({ id }) => id === "p_mine")!.children as ObjectValue[];
        first.text = text;
      };
      const app = await start(server, { pending: writeOffline(server,
        (document) => withParagraph(document, "p_before", "先に書いた本文"), large("p_a"), move("p_mine"), typeOn("鉄則1の"), large("p_b"), typeOn("⇒鉄則1の")) });
      server.remote.applyUpdate(theirs);
      await app.sessions.flush("file", true);
      expectSaved(app, server);
      expect(server.text()).toContain("先に書いた本文");
      expect(server.text()).toContain("⇒鉄則1の");
      expect(references(server.remote.project()).length).toBeGreaterThanOrEqual(2);
    });

    it.each([0, 1, 2])("is saved once after the answer to request %i with edits was lost, also by the next start", async (lost) => {
      const server = withReference();
      const theirs = replica(server.remote.snapshot())(move("p_theirs"));
      const app = await start(server, { pending: writeOffline(server, large("p_a"), move("p_mine"), large("p_b")) });
      server.remote.applyUpdate(theirs);
      server.loseAnswerIn = lost;
      await expect(app.sessions.flush("file", true)).rejects.toThrow();
      expect(server.loseAnswerIn).toBeUndefined();
      expect(app.lastStatus()).toMatchObject({ status: "offline" });
      expect(unsent(app).length).toBeGreaterThan(0);
      for (const id of ["p_a", "p_mine", "p_b", "p_theirs"]) expect(JSON.stringify(app.sessions.project("file"))).toContain(id);
      await app.close();
      const restarted = await start(server, { directory: app.directory });
      await restarted.sessions.flush("file", true);
      expectSaved(restarted, server);
      expectBoth(server.remote.project());
      expect((server.remote.project().content as ObjectValue[]).map(({ id }) => id).filter((id) => ["p_a", "p_b"].includes(String(id))).sort()).toEqual(["p_a", "p_b"]);
    });

    it.each(["one edit", "two edits"])("is saved when both moved two references, in %s", async (made) => {
      const server = withReference();
      const second = { type: "text", text: "鉄則2", reference: { kind: "document", id: "catalog_88888888-8888-4888-8888-888888888888" } };
      server.remote.applyUpdate(replica(server.remote.snapshot())((document) => {
        withParagraph(document, "p_second", "");
        (document.content as ObjectValue[]).find(({ id }) => id === "p_second")!.children = [structuredClone(second)];
      }));
      const moveSecond = (id: string) => (document: ObjectValue) => {
        withParagraph(document, "p_second", "二つ目のあった段落");
        (document.content as ObjectValue[]).push({ type: "paragraph", id, children: [structuredClone(second)] });
      };
      const both = (first: string, next: string) => (document: ObjectValue) => { move(first)(document); moveSecond(next)(document); };
      const theirs = replica(server.remote.snapshot())(both("p_theirs", "p_theirs_second"));
      const app = await start(server, { pending: made === "one edit"
        ? writeOffline(server, large("p_a"), both("p_mine", "p_mine_second"), large("p_b"))
        : writeOffline(server, move("p_mine"), large("p_a"), moveSecond("p_mine_second"), large("p_b")) });
      server.remote.applyUpdate(theirs);
      await app.sessions.flush("file", true);
      expectSaved(app, server);
      expect(references(server.remote.project())).toHaveLength(4);
      for (const id of ["p_mine", "p_mine_second", "p_theirs", "p_theirs_second"]) expect(server.text()).toContain(`"${id}"`);
    });

    it("is saved when the other person's move reaches the server after this device last heard from it", async () => {
      const server = withReference();
      const theirs = replica(server.remote.snapshot())(move("p_theirs"));
      const app = await start(server, { pending: writeOffline(server, move("p_mine"), large("p_a"), large("p_b")) });
      server.beforeUpdates = () => { server.beforeUpdates = undefined; server.remote.applyUpdate(theirs); };
      await app.sessions.flush("file", true);
      expectBoth(server.remote.project());
      await app.sessions.flush("file", true);
      expectSaved(app, server);
    });

    it("says which edit the server refuses for another rule, after the move got through", async () => {
      const server = withReference();
      const theirs = replica(server.remote.snapshot())(move("p_theirs"));
      const app = await start(server, { pending: writeOffline(server, move("p_mine"), large("p_a"), (document) => withParagraph(document, "p_rule", RULE), large("p_b")) });
      server.remote.applyUpdate(theirs);
      await expect(app.sessions.flush("file", true)).rejects.toThrow("INVALID_REQUEST");
      expectBoth(server.remote.project());
      expect(server.text()).toContain("p_a");
      const index = unsent(app).findIndex(({ identity }) => identity.operationId === app.pendingIds[2]);
      expect(app.lastStatus()).toMatchObject({ status: "sync-rejected", detail: { refusal: { reason: REASON, position: index + 1 } } });
    });

    /** A move with so much text in the same edit that the edit alone leaves about `room` bytes of one update. */
    const moveLeaving = (server: FixtureServer, room: number) => {
      const make = (length: number) => replica(server.remote.snapshot())((document) => {
        move("p_mine")(document);
        withParagraph(document, "p_large", "x".repeat(length));
      });
      const length = MAX_UPDATE_BYTES - 10_000;
      const update = make(length + MAX_UPDATE_BYTES - room - make(length).byteLength);
      // A replica's number is random, and takes a byte more or less each time it is written.
      expect(Math.abs(MAX_UPDATE_BYTES - update.byteLength - room)).toBeLessThan(50);
      return update;
    };

    it("is saved when the move alone is close to what one update holds", async () => {
      const server = withReference();
      const theirs = replica(server.remote.snapshot())(move("p_theirs"));
      const app = await start(server, { pending: [moveLeaving(server, 1_024)] });
      server.remote.applyUpdate(theirs);
      await app.sessions.flush("file", true);
      expectSaved(app, server);
      expectBoth(server.remote.project());
    });

    it("keeps every edit and tells the user when the move and its marks do not fit in one update", async () => {
      const server = withReference();
      const theirs = replica(server.remote.snapshot())(move("p_theirs"));
      const app = await start(server, { pending: [moveLeaving(server, 50)] });
      server.remote.applyUpdate(theirs);
      const expectHeld = (current: typeof app) => {
        expectBoth(current.sessions.project("file"));
        expect(JSON.stringify(current.sessions.project("file"))).toContain("p_large");
        expect(unsent(current)[0].identity.operationId).toBe(app.pendingIds[0]);
        expect(current.lastStatus()).toMatchObject({ status: "sync-rejected", detail: {
          pendingOperations: 2, refusal: { code: "INVALID_REQUEST", reason: "DUPLICATE_ID", position: 1 },
        } });
      };
      await expect(app.sessions.flush("file", true)).rejects.toThrow("INVALID_REQUEST");
      expectHeld(app);
      // The material can still be read while its edits wait (the list of materials shows it).
      expectBoth(await app.sessions.previewCatalogDocument("file", server.sharedId, { assets: false }));
      await expect(app.sessions.flush("file", true, true)).rejects.toThrow("INVALID_REQUEST");
      expectHeld(app);
      await app.close();
      const restarted = await start(server, { directory: app.directory });
      await expect(restarted.sessions.flush("file", true)).rejects.toThrow("INVALID_REQUEST");
      expectHeld(restarted);
      expect(server.text()).not.toContain("p_mine");
      // The way out of every refusal: this device's version becomes a copy, and the material follows the server.
      const copy = await restarted.sessions.keepCopyAndFollowServer("file", "共有教材 のコピー");
      expectBoth(await restarted.local.withLocalLibrary(() => restarted.local.loadDocument(copy.fileId)));
      expect(restarted.sessions.project("file")).toEqual(server.remote.project());
    });
  });
});
