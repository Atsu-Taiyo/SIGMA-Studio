import { afterEach, expect, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { futureFigureDocument } from "../../tests/helpers/future-figure";
import { createBlankDocument } from "@/lib/blank-document";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { createAiEditSessionDocumentDraft, type AiEditSessionDraft } from "@/lib/ai/sigma-doc-edit-schema";
import type { SigmaDocument } from "@/features/document";
import { SharedDocument } from "../../src/features/collaboration/model/shared-document";
import { toBase64 } from "../../src/features/collaboration/model/protocol";
import type { ObjectValue } from "../../src/features/collaboration/model/value";
import type { CollaborationBridge, CollaborationEvent } from "../../src/features/collaboration/model/bridge";
import type { SharedApproval } from "../../src/features/collaboration/model/approval";
import { RendererDocumentSession } from "../../src/features/collaboration/renderer/session";
import { LocalSigmaDocStore } from "../local-sigma-doc-store";
import { SharedDocumentJournal } from "./journal";
import { CollaborationSessions } from "./sessions";

/**
 * A shared approval lets go of the editor only on sure signals (MISS.md R35): the approval's own update
 * applied in the renderer session, or the answer to the approval request. Checking instead whether the
 * document already held a foreseen result let go too early: a proposal that only reorders paragraphs
 * changes no paragraph, so there was nothing to compare, and a peer's edit elsewhere counted as the
 * approval having landed (93d1b0cb).
 */

vi.mock("electron", () => ({ safeStorage: {} }));
const directories: string[] = [];
const instances: CollaborationSessions[] = [];
const renderers: RendererDocumentSession[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  renderers.splice(0).forEach((renderer) => renderer.destroy());
  for (const instance of instances.splice(0)) await instance.close();
  vi.unstubAllEnvs();
  await Promise.all(directories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});

const WINDOW = 7;
const paragraph = (id: string, text: string) => ({ id, type: "paragraph", children: [{ type: "text", text }] });
const reorder: AiEditSessionDraft = {
  summary: "並べ替え", plan: ["並べ替え"], warnings: [],
  operations: [],
  mutationOperations: [{ operation: "moveBlocks", summary: "三段落目を先頭へ", blockIds: ["p_3"], targetId: "p_1", position: "before" }],
};

/** The server's approval (`room.ts`): drafts replayed on its document, written through `SharedDocument.change`. */
function serverApproves(server: SharedDocument, drafts: AiEditSessionDraft[]): Uint8Array {
  const vector = server.vector();
  const before = server.project();
  let next = parseSigmaDocument(before);
  for (const each of drafts) next = createAiEditSessionDocumentDraft(next, null, each).nextDocument;
  server.change(before, JSON.parse(JSON.stringify(next)) as ObjectValue);
  return server.difference(vector);
}
function peerEdits(server: SharedDocument, id: string, text: string): Uint8Array {
  const vector = server.vector();
  const before = server.project();
  const after = structuredClone(before);
  (after.content as ObjectValue[]).find((block) => block.id === id)!.children = [{ type: "text", text }];
  server.change(before, after);
  return server.difference(vector);
}
const order = (document: SigmaDocument) => document.content.map((block) => block.id);
const textOf = (document: SigmaDocument, id: string) => JSON.stringify(document.content.find((block) => block.id === id));

/**
 * Main's sessions with the server's answer to `/approve` held, and the approving window's renderer
 * session fed what main sends it (`main.ts`: other windows do not get the proposal ids).
 */
async function setup() {
  vi.stubEnv("SIGMA_COLLABORATION_URL", "");
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "sigma-approval-release-"));
  directories.push(directory);
  const root = path.join(directory, "collaboration-v1");
  const document = parseSigmaDocument({
    ...createBlankDocument(),
    content: [paragraph("p_1", "一段落目"), paragraph("p_2", "二段落目"), paragraph("p_3", "三段落目")],
  });
  const binding = { sharedDocumentId: "shared", epoch: 1, protocol: 1 as const, localFileId: "file", docId: document.docId };
  const shared = new SharedDocument();
  shared.initialize(JSON.parse(JSON.stringify(document)) as ObjectValue, { sharedDocumentId: "shared", epoch: 1 });
  await SharedDocumentJournal.create(path.join(root, "documents", "shared"), binding, shared);
  const server = new SharedDocument(shared.snapshot());
  const renderer = new RendererDocumentSession(
    { binding, state: toBase64(shared.snapshot()), role: "editor", status: "saved", actorId: "actor", assets: {} },
    { update: vi.fn(async () => {}), presence: vi.fn(async () => {}) } as unknown as CollaborationBridge,
  );
  renderers.push(renderer);
  shared.destroy();
  await fs.writeFile(path.join(root, "registry.json"), JSON.stringify({ version: 1, files: {
    file: { sharedDocumentId: "shared", actorId: "actor", role: "editor", operationId: "init", initialized: true },
  } }));
  const sessions = new CollaborationSessions(directory, new LocalSigmaDocStore(directory), (event: CollaborationEvent, approvalWindow?: number) => {
    renderer.receive(event.type === "update" && approvalWindow !== WINDOW ? { ...event, approvalIds: undefined } : event);
  });
  Object.defineProperty(sessions, "auth", { value: { initialize: async () => {}, user: () => ({ id: "actor" }), cancelSignIn: () => {} } });
  await sessions.initialize();
  instances.push(sessions);
  await sessions.read("file");
  vi.spyOn(sessions, "flush").mockResolvedValue(undefined);
  let answer!: (value: unknown) => void;
  const request = vi.spyOn(sessions, "request").mockImplementation((route) => {
    if (!route.endsWith("/approve")) throw new Error(`UNEXPECTED ${route}`);
    return new Promise((resolve) => { answer = resolve; });
  });
  /** An ordinary server update, as the socket or a reconnect's `/sync` brings it. */
  const receive = (update: Uint8Array) =>
    (sessions as unknown as { receive(fileId: string, encoded: string, identity: unknown): Promise<void> })
      .receive("file", toBase64(update), { operationId: randomUUID(), actorId: "remote", kind: "manual" });
  // Wrapped: an async function returning the pending approval would wait for it.
  const approveWhileHeld = async (approval: SharedApproval) => {
    const approving = sessions.withApproverInWindow(WINDOW, () => sessions.approve("file", approval, ["proposal"]));
    await vi.waitFor(() => expect(request).toHaveBeenCalled());
    return { approving };
  };
  return { sessions, server, renderer, receive, approveWhileHeld, answer: (value: unknown) => answer(value) };
}

it("rejects a peer update with an unknown figure before recording or broadcasting any of it", async () => {
  const { sessions, server, renderer, receive } = await setup();
  const before = server.project();
  const vector = server.vector();
  const next = structuredClone(before);
  next.pageLayout = futureFigureDocument().pageLayout;
  (next.content as ObjectValue[])[0].children = [{ type: "text", text: "同時に届いた編集" }];
  server.change(before, next);
  const update = server.difference(vector);
  expect(JSON.stringify(server.project())).toContain("futureDiagram");
  await expect(receive(update)).rejects.toThrow();
  expect(textOf(renderer.project(), "p_1")).toContain("一段落目");
  expect(textOf((await sessions.read("file"))!, "p_1")).toContain("一段落目");
  server.destroy();
});

it("keeps the editor held through a peer's edit while a reorder-only approval waits, and lets go with the approval's own update", async () => {
  const { server, renderer, receive, approveWhileHeld, answer } = await setup();
  const released: string[][] = [];
  renderer.subscribeApprovals((proposalIds) => released.push([...proposalIds]));
  const approval: SharedApproval = { operationId: randomUUID(), preconditions: [], drafts: [reorder] };
  const { approving } = await approveWhileHeld(approval);

  // A peer edits another paragraph before the approval reaches the server; it arrives as a sync would.
  await receive(peerEdits(server, "p_2", "相手の編集"));
  expect(textOf(renderer.project(), "p_2")).toContain("相手の編集");
  expect(order(renderer.project())).toEqual(["p_1", "p_2", "p_3"]);
  expect(released).toEqual([]);

  // The server reorders and answers: the approval's own update is what lets go.
  const approved = serverApproves(server, [reorder]);
  answer({ update: toBase64(approved), operationId: approval.operationId, seq: 3 });
  await expect(approving).resolves.toEqual({ seq: 3 });
  expect(order(renderer.project())).toEqual(["p_3", "p_1", "p_2"]);
  expect(released).toEqual([["proposal"]]);
  server.destroy();
});

it("keeps the editor held when a sync brings the approved change first, until the approval's own update", async () => {
  const { server, renderer, receive, approveWhileHeld, answer } = await setup();
  const released: string[][] = [];
  renderer.subscribeApprovals((proposalIds) => released.push([...proposalIds]));
  const approval: SharedApproval = { operationId: randomUUID(), preconditions: [], drafts: [reorder] };
  const { approving } = await approveWhileHeld(approval);

  // The connection drops while the answer is on its way; the reconnect's sync brings the approved change
  // as an ordinary update. Nothing in it says which approval it was, so the editor stays held.
  const approved = serverApproves(server, [reorder]);
  await receive(approved);
  expect(order(renderer.project())).toEqual(["p_3", "p_1", "p_2"]);
  expect(released).toEqual([]);

  answer({ update: toBase64(approved), operationId: approval.operationId, seq: 3 });
  await approving;
  expect(released).toEqual([["proposal"]]);
  server.destroy();
});
