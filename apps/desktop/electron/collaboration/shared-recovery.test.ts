import { afterEach, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createBlankDocument } from "@/lib/blank-document";
import type { SigmaDocument } from "@/features/document";
import type { CollaborationBridge } from "@/features/collaboration/model/bridge";
import type { ObjectValue } from "@/features/collaboration/model/value";
import { RendererDocumentSession } from "@/features/collaboration/renderer/session";
import { FixtureServer, RULE } from "../../tests/helpers/shared-recovery-server";
import { LocalSigmaDocStore } from "../local-sigma-doc-store";
import { SharedDocumentJournal } from "./journal";
import { CollaborationSessions } from "./sessions";

vi.mock("electron", () => ({ safeStorage: {} }));
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

const fileId = "file";
const initial = ["問題", "解説"];
const edits = ["問題・追記A", "解説・追記B"];
type Peer = "A" | "B";
function lines(doc: SigmaDocument | ObjectValue) {
  return (doc as SigmaDocument).content.map(block => {
    if (block.type !== "paragraph") throw new Error("Unexpected block");
    return block.children.map(run => run.type === "text" ? run.text : "").join("");
  });
}

// Small independent model: A writes offline, then restarts. B writes once.
// Explore every interleaving of those two ordered sequences. Only one fault
// is injected at a time, right before restart (lost response) or reconnect.
function interleave(left: string, right: string): string[] {
  if (!left || !right) return [left + right];
  return [
    ...interleave(left.slice(1), right).map(rest => left[0] + rest),
    ...interleave(left, right.slice(1)).map(rest => right[0] + rest),
  ];
}
const faults = ["none", "lost-response", "refused", "restore"] as const;
const schedules = interleave("AR", "B").flatMap(order => faults.map(fault => {
  const decisions: string[] = [];
  for (const step of order) {
    if (step === "B") decisions.push("B:applied");
    if (step === "R" && fault === "lost-response") decisions.push("A:applied");
  }
  if (fault !== "restore") decisions.push("A:" + (fault === "lost-response" ? "replayed" : fault === "refused" ? "refused" : "applied"));
  const model = {
    lines: fault === "restore" ? initial : fault === "refused" ? [initial[0], edits[1]] : edits,
    epoch: fault === "restore" ? 2 : 1, decisions,
  };
  return { name: order + "-" + fault, order, fault, model };
}));

type Decision = FixtureServer["decisions"][number];
function checkApplications(decisions: Decision[], ids: Record<Peer, string[]>, expected: string[]) {
  const observed = decisions.map(row => {
    if (row.kind === "applied" && row.epoch !== 1) throw new Error("stale operation crossed restore");
    const actor = row.operationId === ids.A[0] ? "A" : row.operationId === ids.B[0] ? "B" : "unknown";
    return actor + ":" + row.kind;
  });
  if (observed.length !== expected.length || observed.some((step, i) => step !== expected[i])) {
    throw new Error("wrong application count, identity or order: " + observed.join(", "));
  }
}

it.each(schedules)("replays two isolated sessions: $name", async ({ name, order, fault, model }) => {
  vi.stubEnv("SIGMA_COLLABORATION_URL", "");
  const run = randomUUID();
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "sigma-recovery-probe-"));
  const cleanups: (() => Promise<void> | void)[] = [() => fs.rm(root, { recursive: true, force: true })];
  const server = new FixtureServer(run, cleanups);
  const steps: object[] = [];
  const ids: Record<Peer, string[]> = { A: [], B: [] };
  let passed = false;
  const backupId = randomUUID();
  const control = fault === "restore" ? "stale operation crossed restore" : "wrong application count";
  try {
    const original: SigmaDocument = {
      ...createBlankDocument("同期の検証"),
      content: initial.map((text, i) => ({ type: "paragraph", id: "p" + i, children: [{ type: "text", text }] })),
    };
    const seed = JSON.parse(JSON.stringify(original)) as ObjectValue;
    server.remote.initialize(seed, { sharedDocumentId: run, epoch: 1 });
    server.versions.set(backupId, { id: backupId, document: seed, epoch: 1, created_at: new Date().toISOString() });
    server.revision = run;
    const apiUrl = await server.listen();
    const realFetch = globalThis.fetch;
    let disconnected = false;
    vi.stubGlobal("fetch", async (input: URL, init: RequestInit) => {
      if (input.origin !== apiUrl || input.hostname !== "127.0.0.1" || init.redirect !== "error") throw new Error("Wrong test peer");
      if (disconnected && new Headers(init.headers).get("authorization") === "Bearer fixture-A") throw new TypeError("offline");
      return realFetch(input, init);
    });
    // Match the process-local peer before opening any journals. Never follow a
    // redirect, even to a different runner on the same loopback interface.
    const health = await fetch(new URL("/health", apiUrl), { redirect: "error" });
    expect(await health.json()).toEqual({ revision: run, protocol: 1 });
    steps.push({ action: "verified-local-peer", origin: apiUrl, revision: run });
    const actors = { A: randomUUID(), B: randomUUID() };

    async function start(peer: Peer) {
      const directory = path.join(root, peer);
      const store = new LocalSigmaDocStore(directory);
      let view: RendererDocumentSession | undefined;
      const sessions = new CollaborationSessions(directory, store, event => view?.receive(event));
      Object.defineProperty(sessions, "auth", { value: {
        initialize: async () => {}, cancelSignIn: () => {}, user: () => ({ id: actors[peer] }),
        config: { apiUrl }, accountSignal: () => new AbortController().signal, authorization: async () => "Bearer fixture-" + peer,
      } });
      // Drive flushes at the boundaries below, not on a timer. No presence sockets.
      vi.spyOn(sessions as unknown as { backgroundFlush(file: string): Promise<void> }, "backgroundFlush").mockResolvedValue(undefined);
      let closed = false;
      async function close() {
        if (closed) return;
        closed = true;
        view?.destroy();
        await sessions.close();
      }
      cleanups.push(close);
      await sessions.initialize();
      await sessions.openCatalogDocument(fileId, run);
      const bridge = {
        update: (...args: Parameters<CollaborationBridge["update"]>) => {
          ids[peer].push(args[2]);
          return sessions.update(...args);
        },
        flush: (id: string, online?: boolean) => sessions.flush(id, online),
        restore: (id: string, version: string) => sessions.restore(id, version),
        asset: async () => { throw new Error("No assets in this fixture"); }, presence: async () => {},
      } as unknown as CollaborationBridge;
      function bind() {
        view?.destroy();
        const info = sessions.describe(fileId);
        expect(info.binding.sharedDocumentId).toBe(run);
        expect(info.actorId).toBe(actors[peer]);
        view = new RendererDocumentSession(info, bridge);
        expect(view.project().docId).toBe(original.docId);
      }
      bind();
      const sync = () => sessions.flush(fileId, true);
      const state = () => ({
        lines: lines(view!.project()), epoch: view!.info.binding.epoch, status: view!.status,
        pending: view!.syncDetail?.pendingOperations, writable: view!.writable,
      });
      async function edit(text: string) {
        const before = view!.project();
        const after = structuredClone(before);
        const block = after.content[peer === "A" ? 0 : 1];
        if (block.type !== "paragraph") throw new Error("Unexpected fixture");
        block.children = [{ type: "text", text }];
        view!.change(before, after);
        await view!.flush();
        expect(ids[peer]).toHaveLength(1);
      }
      async function closeAndRead() {
        const folder = sessions.describe(fileId).journal!;
        const expected = state();
        await close();
        const journal = await SharedDocumentJournal.open(path.join(directory, "collaboration-v1", "documents", folder));
        try {
          const recorded = { epoch: journal.binding.epoch, lines: lines(journal.document.project()), pending: journal.outbox().map(o => o.identity.operationId) };
          steps.push({ action: "disk-read", peer, recorded });
          expect(recorded.lines).toEqual(expected.lines);
          expect(recorded.epoch).toBe(expected.epoch);
          return recorded;
        } finally { journal.document.destroy(); }
      }
      async function restore() {
        await view!.versionHistory.restore(backupId);
        bind();
      }
      return { sessions, store, sync, bind, state, edit, restore, closeAndRead };
    }

    let a = await start("A");
    const b = await start("B");
    function checkpoint(action: string) {
      steps.push({ action, A: a.state(), B: b.state(), server: { epoch: server.epoch, lines: lines(server.remote.project()), decisions: server.decisions.length } });
    }
    await a.sync(); await b.sync();
    checkpoint("ready");
    expect(a.state().lines).toEqual(initial);
    expect(b.state().lines).toEqual(initial);
    disconnected = true;
    for (const step of order) {
      if (step === "A") {
        await a.edit(fault === "refused" ? RULE : edits[0]);
        await expect(a.sync()).rejects.toThrow();
        checkpoint("A:offline");
        expect(a.state()).toMatchObject({ status: "offline", pending: 1 });
        expect(lines(server.remote.project())[0]).toBe(initial[0]);
      } else if (step === "B") {
        await b.edit(edits[1]); await b.sync();
        checkpoint("B:sent");
      } else {
        if (fault === "lost-response") {
          disconnected = false;
          server.loseAnswerIn = 0;
          await expect(a.sync()).rejects.toThrow();
          checkpoint("A:ack-lost");
          expect(server.receipts.has(ids.A[0])).toBe(true);
          expect(a.state().pending).toBe(1);
          disconnected = true;
        }
        const recorded = await a.closeAndRead();
        expect(recorded.pending).toEqual(ids.A);
        a = await start("A");
        checkpoint("A:restarted-offline");
        expect(a.state().lines).toEqual(recorded.lines);
      }
    }
    disconnected = false;

    if (fault === "restore") {
      await b.restore();
      checkpoint("B:restored");
      expect(server.restores).toEqual([{ backupId, operationId: expect.any(String), epoch: 2 }]);
      await expect(a.sync()).rejects.toThrow("EPOCH_CHANGED");
      checkpoint("A:old-epoch-held");
      expect(a.state()).toMatchObject({ status: "epoch-error", pending: 1, writable: false });
      const copy = await a.sessions.copy(fileId);
      const local = await a.store.withLocalLibrary(() => a.store.loadDocument(copy.fileId));
      steps.push({ action: "A:private-copy", lines: lines(local!) });
      expect(lines(local!)[0]).toBe(edits[0]);
      await a.sessions.reload(fileId); a.bind();
    } else if (fault === "refused") {
      await expect(a.sync()).rejects.toThrow("INVALID_REQUEST");
      checkpoint("A:refused");
      expect(a.state()).toMatchObject({ status: "sync-rejected", pending: 1 });
      expect(server.decisions).toContainEqual(expect.objectContaining({ kind: "refused", operationId: ids.A[0] }));
      const copy = await a.sessions.keepCopyAndFollowServer(fileId, "未送信の写し");
      const local = await a.store.withLocalLibrary(() => a.store.loadDocument(copy.fileId));
      steps.push({ action: "A:private-copy", lines: lines(local!) });
      expect(lines(local!)[0]).toBe(RULE);
      a.bind();
    }
    await a.sync(); await b.sync(); await a.sync();
    checkpoint("converged");
    const { epoch, lines: expected } = model;
    for (const client of [a, b]) {
      expect(client.state()).toMatchObject({ status: "saved", pending: 0, epoch, lines: expected });
      expect((await client.closeAndRead()).pending).toEqual([]);
    }
    expect(lines(server.remote.project())).toEqual(expected);
    checkApplications(server.decisions, ids, model.decisions);
    if (fault === "lost-response") {
      const replay = server.decisions.find(row => row.kind === "replayed");
      expect(replay?.seq).toBe(server.receipts.get(ids.A[0])!.seq);
    }
    // Negative controls: Yjs could mask a repeated application in projected text.
    const extra: Decision = { kind: "applied", operationId: fault === "restore" ? ids.A[0] : ids.B[0], epoch };
    expect(() => checkApplications([...server.decisions, extra], ids, model.decisions))
      .toThrow(control);
    steps.push({ action: "negative-control-detected", injected: extra, control });
    passed = true;
  } finally {
    const failures: unknown[] = [];
    for (const cleanup of cleanups.reverse()) {
      try { await cleanup(); } catch (error) { failures.push(error); }
    }
    const out = path.resolve("test-results/shared-recovery");
    await fs.mkdir(out, { recursive: true });
    await fs.writeFile(path.join(out, run + ".json"), JSON.stringify({
      run, name, order, fault, model, passed: passed && !failures.length, cleanupErrors: failures.length,
      featureIds: ["open-shared", "edit-sync", "edit-offline"],
      surface: "RendererDocumentSession / CollaborationSessions / local HTTP fixture",
      notChecked: ["Electron windows", "Web to Electron", "live service", "WebSocket", "OS process crash"],
      ids, decisions: server.decisions, restores: server.restores, steps,
    }, null, 2) + "\n", { flag: "wx" });
    if (failures.length) throw new AggregateError(failures, "Recovery probe cleanup");
  }
}, 30_000);
