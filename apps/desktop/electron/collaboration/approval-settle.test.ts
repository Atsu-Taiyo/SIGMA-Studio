import { afterEach, expect, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createBlankDocument } from "@/lib/blank-document";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { createAiEditSessionDocumentDraft, type AiEditSessionDraft } from "@/lib/ai/sigma-doc-edit-schema";
import type { SigmaDocument } from "@/features/document";
import { SharedDocument } from "../../src/features/collaboration/model/shared-document";
import { toBase64 } from "../../src/features/collaboration/model/protocol";
import type { ObjectValue } from "../../src/features/collaboration/model/value";
import type { CollaborationEvent } from "../../src/features/collaboration/model/bridge";
import type { SharedApproval } from "../../src/features/collaboration/model/approval";
import { LocalSigmaDocStore } from "../local-sigma-doc-store";
import { SharedDocumentJournal } from "./journal";
import { CollaborationSessions } from "./sessions";
import { foreseeApprovalResult, holdsApprovalResult } from "./approval-result";

vi.mock("electron", () => ({ safeStorage: {} }));
const directories: string[] = [];
const instances: CollaborationSessions[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const instance of instances.splice(0)) await instance.close();
  vi.unstubAllEnvs();
  await Promise.all(directories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});

const paragraph = (id: string, text: string) => ({ id, type: "paragraph", children: [{ type: "text", text }] });
const geo = (id: string, x: number) => ({
  id, type: "geo", x, y: 0, rotation: 0,
  props: { w: 40, h: 20, geo: "rectangle", fill: "none", color: "#111111", labelColor: "#111111", dash: "solid", size: "m" },
});
const draft: AiEditSessionDraft = {
  summary: "提案", plan: ["提案"], warnings: [],
  operations: [
    { operation: "replace", summary: "置換", targetId: "p_1", replacementBlock: paragraph("p_1", "AI の本文") as never },
    { operation: "insertOverlayShape", summary: "図形", targetId: "p_2", overlayShape: geo("inserted", 400) as never, assets: {} },
  ],
};

/** A document as the app stores it (normalized as the server's replay reads it). */
function initialDocument(): SigmaDocument {
  return parseSigmaDocument({
    ...createBlankDocument(),
    content: [paragraph("p_1", "本文"), paragraph("p_2", "二段落目"), paragraph("p_3", "三段落目")],
    pageLayout: { overlay: { overlaySnapshot: { version: 1, shapes: [], assets: {} } } },
  });
}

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
  const block = (after.content as ObjectValue[]).find((item) => item.id === id)!;
  block.children = [{ type: "text", text }];
  server.change(before, after);
  return server.difference(vector);
}
function sharedOf(document: SigmaDocument): SharedDocument {
  const shared = new SharedDocument();
  shared.initialize(JSON.parse(JSON.stringify(document)) as ObjectValue, { sharedDocumentId: "shared", epoch: 1 });
  return shared;
}

it("foresees what an approval leaves, as the server writes it, and finds it whatever else changed", async () => {
  const client = sharedOf(initialDocument());
  const server = new SharedDocument(client.snapshot());
  const approval: SharedApproval = { operationId: randomUUID(), preconditions: [], drafts: [draft] };
  const result = (await foreseeApprovalResult(client, approval))!;
  expect([...result.targets.keys()].sort()).toEqual(["inserted", "p_1"]);
  expect(holdsApprovalResult(client.project(), result)).toBe(false);

  // A peer's edit elsewhere arrives first: still not the approval.
  client.applyUpdate(peerEdits(server, "p_3", "相手の編集"));
  expect(holdsApprovalResult(client.project(), result)).toBe(false);
  // The server's approval arrives (as a sync would bring it, with the peer's edit around it).
  client.applyUpdate(serverApproves(server, [draft]));
  expect(holdsApprovalResult(client.project(), result)).toBe(true);
  // A later edit of an approved target: the document no longer holds exactly that result.
  client.applyUpdate(peerEdits(server, "p_1", "後から直した"));
  expect(holdsApprovalResult(client.project(), result)).toBe(false);
  client.destroy();
  server.destroy();
});

it("cannot foresee an approval the server would refuse to replay, and leaves it to the answer", async () => {
  const client = sharedOf(initialDocument());
  const broken: SharedApproval = {
    operationId: randomUUID(), preconditions: [],
    drafts: [{ ...draft, operations: [{ operation: "replace", summary: "置換", targetId: "missing", replacementBlock: paragraph("missing", "x") as never }] }],
  };
  expect(await foreseeApprovalResult(client, broken)).toBeNull();
  client.destroy();
});

async function setup() {
  vi.stubEnv("SIGMA_COLLABORATION_URL", "");
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "sigma-approval-settle-"));
  directories.push(directory);
  const root = path.join(directory, "collaboration-v1");
  const document = initialDocument();
  const shared = sharedOf(document);
  await SharedDocumentJournal.create(path.join(root, "documents", "shared"), {
    sharedDocumentId: "shared", epoch: 1, protocol: 1, localFileId: "file", docId: document.docId,
  }, shared);
  // The server holds the same document.
  const server = new SharedDocument(shared.snapshot());
  shared.destroy();
  await fs.writeFile(path.join(root, "registry.json"), JSON.stringify({ version: 1, files: {
    file: { sharedDocumentId: "shared", actorId: "actor", role: "editor", operationId: "init", initialized: true },
  } }));
  const events: CollaborationEvent[] = [];
  const sessions = new CollaborationSessions(directory, new LocalSigmaDocStore(directory), (event) => { events.push(event); });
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
  const receive = (update: Uint8Array, identity = { operationId: randomUUID(), actorId: "remote", kind: "manual" as const }) =>
    (sessions as unknown as { receive(fileId: string, encoded: string, identity: unknown): Promise<void> }).receive("file", toBase64(update), identity);
  const updates = () => events.filter((event): event is Extract<CollaborationEvent, { type: "update" }> => event.type === "update");
  // Wrapped: an async function returning the pending approval would wait for it.
  const approveWhileHeld = async (approval: SharedApproval) => {
    const approving = sessions.approve("file", approval, ["proposal"]);
    await vi.waitFor(() => expect(request).toHaveBeenCalled());
    return { approving };
  };
  return { sessions, server, receive, updates, approveWhileHeld, answer: (value: unknown) => answer(value) };
}

it("settles an approval when a sync brings its result before the server answers it", async () => {
  const { server, receive, updates, approveWhileHeld, answer } = await setup();
  const approval: SharedApproval = { operationId: randomUUID(), preconditions: [], drafts: [draft] };
  const { approving } = await approveWhileHeld(approval);

  // While the approval waits for its answer the socket drops; the reconnect's sync brings a peer's edit
  // first, then the approval's result (an ordinary remote update: no ai identity, no proposal ids).
  await receive(peerEdits(server, "p_3", "相手の編集"));
  expect(updates().at(-1)!.settledApprovalIds).toBeUndefined();
  const approved = serverApproves(server, [draft]);
  await receive(approved);
  expect(updates().at(-1)).toMatchObject({ identity: { actorId: "remote", kind: "manual" }, settledApprovalIds: ["proposal"] });

  // The answer comes later: the approval is settled once only.
  answer({ update: toBase64(approved), operationId: approval.operationId, seq: 3 });
  await expect(approving).resolves.toEqual({ seq: 3 });
  expect(updates().at(-1)).toMatchObject({ identity: { kind: "ai" }, approvalIds: ["proposal"] });
  expect(updates().at(-1)!.settledApprovalIds).toBeUndefined();
  server.destroy();
});

it("settles an approval with its answer when nothing brought the result first, even one it could not foresee", async () => {
  const { server, receive, updates, approveWhileHeld, answer } = await setup();
  const approval: SharedApproval = { operationId: randomUUID(), preconditions: [], drafts: [draft] };
  const { approving } = await approveWhileHeld(approval);
  // A peer edits an approved target before the approval reaches the server: the result differs from
  // the one foreseen, so only the server's answer can settle it.
  await receive(peerEdits(server, "p_2", "相手が先に"));
  const approved = serverApproves(server, [draft]);
  await receive(peerEdits(server, "p_1", "相手がさらに"));
  expect(updates().every((event) => event.settledApprovalIds === undefined)).toBe(true);
  answer({ update: toBase64(approved), operationId: approval.operationId, seq: 4 });
  await approving;
  expect(updates().at(-1)).toMatchObject({ identity: { kind: "ai" }, approvalIds: ["proposal"], settledApprovalIds: ["proposal"] });
  server.destroy();
});
