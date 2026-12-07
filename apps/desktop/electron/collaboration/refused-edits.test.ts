import { afterEach, describe, expect, it, vi } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import { createServer, type Server } from "node:http";
import os from "node:os";
import path from "node:path";
import { createBlankDocument } from "@/lib/blank-document";
import { SharedDocument } from "../../src/features/collaboration/model/shared-document";
import { fromBase64, toBase64 } from "../../src/features/collaboration/model/protocol";
import type { CollaborationEvent } from "../../src/features/collaboration/model/bridge";
import type { ObjectValue } from "../../src/features/collaboration/model/value";
import { LocalSigmaDocStore } from "../local-sigma-doc-store";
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
  /** The reason it gives for a refused edit. */
  reason = REASON;
  seq = 0;
  private url?: string;
  constructor(readonly sharedId: string) {}
  updateCount(): number {
    return this.requests.filter((request) => request.endsWith("/updates")).length;
  }
  text(): string {
    return JSON.stringify(this.remote.project());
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
      if (action === "sync")
        return json({ update: toBase64(this.remote.difference(fromBase64(String(body.vector)))), role: "editor", epoch: 1, protocol: 1 });
      if (action === "snapshot") {
        if (this.failNextSnapshot) { this.failNextSnapshot = false; return json({ error: "UNAVAILABLE" }, 503); }
        return json({ state: toBase64(this.remote.snapshot()), role: "editor", epoch: 1, protocol: 1 });
      }
      if (action === "updates") {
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
            this.remote.prepareUpdate(update, (document) => {
              if (JSON.stringify(document).includes(RULE)) throw new Error("RULE");
            }).destroy();
          } catch {
            return json({ error: "INVALID_REQUEST", reason: this.reason, operationId: operation.operationId }, 400);
          }
          this.remote.applyUpdate(update);
          this.receipts.set(operation.operationId, { hash, seq: ++this.seq });
          acks.push({ operationId: operation.operationId, seq: this.seq });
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
async function start(server: FixtureServer, options: { pending?: Uint8Array[]; directory?: string; appVersion?: string } = {}) {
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
  const sessions = new CollaborationSessions(directory, local, (event) => events.push(event), options.appVersion ?? "0.548.0");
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

    // The shared document is the server's version now, and syncs. An edit made on the previous record is
    // not written into the new one.
    const session = app.internal.sessions.get("file")!;
    expect(session.journal.directory).not.toBe(before);
    expect(app.sessions.describe("file").journal).toBe(path.basename(session.journal.directory));
    await expect(app.sessions.update("file", toBase64(edit((document) => withParagraph(document, "p_x", "前の記録での編集"))), randomUUID(), "manual", 1, path.basename(before)))
      .rejects.toThrow("EPOCH_CHANGED");
    expect(session.journal.outbox()).toEqual([]);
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
    expect(old.outbox().map((item) => item.identity.operationId)).toEqual(app.pendingIds);
    old.document.destroy();
    expect(app.internal.registry.retiredJournals).toContain(path.basename(before));
    expect(JSON.parse(await fs.readFile(path.join(before, "retired.json"), "utf8"))).toMatchObject({ localFileId: "file", copyFileId: copy.fileId });
    expect((await app.ledger()).filter((entry) => entry.event === "shared-document-followed-server")).toEqual([
      expect.objectContaining({ fileId: "file", copyFileId: copy.fileId, pending: 3, retiredJournal: path.basename(before) }),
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
    await expect(app.sessions.keepCopyAndFollowServer("file", "共有教材 のコピー")).rejects.toThrow("UNAVAILABLE");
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

  it.each(["rename", "directory sync"])("reuses the saved copy after a registry %s failure", async (failure) => {
    const server = sharedServer();
    const edit = replica(server.remote.snapshot());
    const app = await start(server, { pending: [edit((document) => withParagraph(document, "p_b", RULE))] });
    await expect(app.sessions.flush("file", true)).rejects.toThrow("INVALID_REQUEST");
    const registryPath = path.join(app.directory, "collaboration-v1", "registry.json");
    const oldRegistry = await fs.readFile(registryPath, "utf8");
    const oldJournal = app.internal.sessions.get("file")!.journal;
    const rename = fs.rename.bind(fs);
    const open = fs.open.bind(fs);
    let registryWriteFailed = false;
    let registryRenamed = false;
    const writeError = () => Object.assign(new Error("registry replacement failed"), { code: "ENOSPC" });
    vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      if (to === registryPath && failure === "rename" && !registryWriteFailed) {
        registryWriteFailed = true;
        throw writeError();
      }
      await rename(from, to);
      if (to === registryPath) registryRenamed = true;
    });
    vi.spyOn(fs, "open").mockImplementation(async (file, flags, mode) => {
      if (file === path.dirname(registryPath) && registryRenamed && failure === "directory sync" && !registryWriteFailed) {
        registryWriteFailed = true;
        throw writeError();
      }
      return open(file, flags, mode);
    });
    const copyTitle = "共有教材 のコピー";
    const copies = async () => (await app.local.withLocalLibrary(() => app.local.listFiles())).filter((file) => file.title === copyTitle);

    await expect(app.sessions.keepCopyAndFollowServer("file", copyTitle)).rejects.toThrow("registry replacement failed");
    expect(registryWriteFailed).toBe(true);
    expect(await fs.readFile(registryPath, "utf8")).toBe(oldRegistry);
    expect(app.internal.sessions.get("file")!.journal).toBe(oldJournal);
    expect(oldJournal.outbox()).toHaveLength(1);
    const [savedCopy] = await copies();
    expect(savedCopy).toBeDefined();

    const recovered = await app.sessions.keepCopyAndFollowServer("file", copyTitle);
    expect(recovered.fileId).toBe(savedCopy.fileId);
    expect(await copies()).toHaveLength(1);
    expect(JSON.stringify(await app.local.withLocalLibrary(() => app.local.loadDocument(recovered.fileId)))).toContain(RULE);
    expect(app.internal.registry.retiredJournals).toContain(path.basename(oldJournal.directory));
  });

  it("finishes an interrupted follow by calling again, making the copy once, or again with the edits made since", async () => {
    const server = sharedServer();
    const edit = replica(server.remote.snapshot());
    const app = await start(server, { pending: [edit((document) => withParagraph(document, "p_b", RULE))] });
    await expect(app.sessions.flush("file", true)).rejects.toThrow("INVALID_REQUEST");
    const copies = async () => (await app.local.withLocalLibrary(() => app.local.listFiles())).filter((file) => file.title.startsWith("共有教材 のコピー"));

    server.failNextSnapshot = true;
    await expect(app.sessions.keepCopyAndFollowServer("file", "共有教材 のコピー")).rejects.toThrow("UNAVAILABLE");
    expect(await copies()).toHaveLength(1);
    // Nothing switched: the edits still wait, and still say why.
    expect(app.internal.sessions.get("file")!.journal.outbox()).toHaveLength(1);
    expect(app.internal.sessions.get("file")!.status).toBe("sync-rejected");

    // Again, with nothing edited since: the same copy.
    server.failNextSnapshot = true;
    await expect(app.sessions.keepCopyAndFollowServer("file", "共有教材 のコピー")).rejects.toThrow("UNAVAILABLE");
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
