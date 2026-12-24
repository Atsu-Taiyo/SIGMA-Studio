import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { once } from "node:events";
import { chmod, copyFile, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { pathToFileURL } from "node:url";
import { build, type BuildOptions } from "esbuild";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { assertReadPreconditions, type SharedApproval } from "@/features/collaboration/model/approval";
import { toBase64 } from "@/features/collaboration/model/protocol";
import { REFUSAL_ERROR_CODES, REFUSAL_REASON_CODES } from "@/features/collaboration/model/refusal-reason";
import { separateReferences } from "@/features/collaboration/model/repeated-references";
import { SharedDocument } from "@/features/collaboration/model/shared-document";
import type { ObjectValue } from "@/features/collaboration/model/value";
import { createSigmaDocAgentSession, executeSigmaDocAgentDraftTool } from "@/lib/ai/sigma-doc-agent-tools";
import { AiEditSessionDraftSchema, createAiEditSessionDocumentDraft } from "@/lib/ai/sigma-doc-edit-schema";
import { createBoxBlock } from "@/lib/box-blocks";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import type { SigmaDocument } from "@/types/sigma-doc";
import {
  loadAgentToken, redactAgentSecrets, saveAgentToken, SERVER_REQUESTS, stringifyAgentOutput, type ServerRequest,
} from "./agent-client";
import { CHROMIUM_INSTALL_COMMAND } from "./chromium";
import { describeFailure, KNOWN_REFUSALS, refusalMeaning, statusMeaning } from "./server-failure";
import { isMcpCommand, runSigma } from "./sigma";
import { readSkill } from "./skill";
import { DRAWABLE_TEX, UNDRAWABLE_TEX } from "../tests/helpers/math-tex-drawability";
import { makeRandomRewrite, REFERENCES, writeWithEveryTool } from "../tests/helpers/random-rewrites";

const fileId = "3aa351ec-5d36-4c04-ad6c-902154b7011b";
const token = "sga_" + "a".repeat(43);
const revision = "test-contract-revision";
const accessCapabilities = Object.fromEntries([
  "read", "editDocument", "createChildren", "rename", "move", "deleteDescendants",
  "invite", "manageEditorViewer", "appointAdmin", "stopRootShare", "deleteRootShare", "restoreDocument", "startHierarchyShare",
].map((key) => [key, ["read", "editDocument"].includes(key)]));
const auth = {
  userId: "fixture-user",
  tokenId: "fixture-token",
  label: "Fixture bot",
  access: "write",
  nodeIds: ["fixture-node"],
  expiresAt: "2027-01-01T00:00:00Z",
  serverRevision: revision,
};
const catalog = {
  revision: 1,
  tombstones: [],
  nodes: [{
    id: "fixture-node", kind: "document", parentId: null, isShareRoot: true,
    ownerId: auth.userId, createdBy: auth.userId, name: "二次関数",
    sharedDocumentId: fileId, state: "active", role: "editor", capabilities: accessCapabilities,
    titleVersion: 1, revision: 1,
  }],
};

const paragraph = (id: string, text: string) => ({ id, type: "paragraph", children: [{ type: "text", text }] });
const json = (response: ServerResponse, value: unknown, status = 200) => {
  response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));
};

let rootTempDir: string;
let caseIndex = 0;
let serverUrl: string;
let initialDocumentSnapshot: Uint8Array;
let directory: string;
let document: SharedDocument;
let server: ReturnType<typeof createServer>;
let approvals: SharedApproval[];
let storedAssets: Map<string, Buffer>;
let status: typeof auth;
let refusedOnce: boolean;
let editBeforeApproval: (() => void) | undefined;
let onSnapshot: (() => void) | undefined;
let peerInsteadOfCommit: (() => void) | undefined;
let loseReceipt: boolean;
let failSnapshotsAfterLostReceipt: boolean;
let snapshotsUnavailable: boolean;
let approvalLimit: { retryAfter?: string } | undefined;
/** A refusal of one of the requests the CLI sends to the server (`SERVER_REQUESTS`). */
let refusal: { request: ServerRequest; status: number; error: string; reason?: string } | undefined;
let beforeAgentTokens: boolean;
let acceptedToken: string;
let receivedAuthorizations: (string | undefined)[];
/** The path of every request, in order. */
let requests: string[];
/** How the server answers `GET /contract`. */
let replyContract: (response: ServerResponse) => void;
/** The server's reply to `GET /health`. */
let replyHealth: (response: ServerResponse) => void;
let applySeq: number;
let receipt: { operationId: string; update: string; seq: number } | undefined;
let role: "editor" | "viewer";
let pdfRevision: unknown;

async function readBody(request: IncomingMessage): Promise<Buffer> {
  const buffers = [];
  for await (const chunk of request) buffers.push(Buffer.from(chunk));
  return Buffer.concat(buffers);
}

async function handle(request: IncomingMessage, response: ServerResponse) {
  requests.push(request.url ?? "");
  // Answered to anyone, but not to an agent token (Internal `worker.ts`).
  if (request.url === "/contract" || request.url === "/health") {
    if (request.headers.authorization) return json(response, { error: "AGENT_TOKEN_FORBIDDEN" }, 403);
    return (request.url === "/health" ? replyHealth : replyContract)(response);
  }
  receivedAuthorizations.push(request.headers.authorization);
  // A server deployed before agent tokens (Internal #40) routes /agent/whoami nowhere.
  if (beforeAgentTokens && request.url === "/agent/whoami") return json(response, { error: "NOT_FOUND" }, 404);
  if (request.headers.authorization !== `Bearer ${acceptedToken}`) {
    return json(response, { error: "AGENT_TOKEN_INVALID" }, 401);
  }
  const refused = (name: ServerRequest) => {
    if (refusal?.request !== name) return false;
    json(response, { error: refusal.error, ...(refusal.reason ? { reason: refusal.reason } : {}) }, refusal.status);
    return true;
  };
  if (request.url === "/agent/whoami") return refused("whoami") || json(response, status);
  if (request.url === "/catalog/delta") return refused("catalog") || json(response, catalog);
  if (request.url === `/documents/${fileId}/snapshot`) {
    onSnapshot?.();
    if (snapshotsUnavailable) return json(response, { error: "UNAVAILABLE" }, 503);
    return refused("snapshot") || json(response, { state: toBase64(document.snapshot()), role, epoch: document.identity().epoch, protocol: 1, pdfRevision });
  }
  if (request.url?.startsWith(`/documents/${fileId}/assets/`)) {
    if (refused(request.method === "PUT" ? "asset-put" : "asset-get")) return;
    if (request.method === "PUT") {
      const bytes = await readBody(request);
      const digest = createHash("sha256").update(bytes).digest("hex");
      expect(request.url).toBe(`/documents/${fileId}/assets/${digest}`);
      storedAssets.set(digest, bytes);
      return json(response, { assetId: digest });
    }
    const bytes = storedAssets.get(request.url.split("/").at(-1) ?? "");
    if (request.method === "GET" && bytes) {
      return response.writeHead(200, { "Content-Type": "image/svg+xml" }).end(bytes);
    }
  }
  if (request.url !== `/documents/${fileId}/approve` || request.method !== "POST") {
    return json(response, { error: "AGENT_TOKEN_FORBIDDEN" }, 403);
  }

  const approval = JSON.parse((await readBody(request)).toString()) as SharedApproval;
  approvals.push(approval);
  if (refused("approve")) return;
  if (receipt?.operationId === approval.operationId) return json(response, receipt);
  if (approvalLimit) {
    if (approvalLimit.retryAfter) response.setHeader("Retry-After", approvalLimit.retryAfter);
    return json(response, { error: "AGENT_APPROVAL_LIMIT" }, 429);
  }
  editBeforeApproval?.();
  editBeforeApproval = undefined;
  if (refusedOnce) {
    refusedOnce = false;
    const before = document.project();
    const read = parseSigmaDocument(before);
    const next = { ...read, content: [paragraph("p_remote", "Concurrent human edit"), ...read.content] };
    document.change(before, JSON.parse(JSON.stringify(next)) as ObjectValue);
    return json(response, { error: "PROPOSAL_CONFLICT" }, 409);
  }
  const before = document.project();
  try {
    await assertReadPreconditions(before, approval.preconditions);
  } catch (error) {
    return json(response, { error: (error as Error).message }, 409);
  }
  if (peerInsteadOfCommit) {
    peerInsteadOfCommit();
    peerInsteadOfCommit = undefined;
    response.destroy();
    return;
  }
  let next = parseSigmaDocument(before);
  for (const draft of approval.drafts ?? (approval.draft ? [approval.draft] : [])) {
    next = createAiEditSessionDocumentDraft(next, null, AiEditSessionDraftSchema.parse(draft)).nextDocument;
  }
  document.change(before, JSON.parse(JSON.stringify(next)) as ObjectValue);
  receipt = { operationId: approval.operationId, update: toBase64(document.snapshot()), seq: ++applySeq };
  if (loseReceipt) {
    loseReceipt = false;
    if (failSnapshotsAfterLostReceipt) snapshotsUnavailable = true;
    response.destroy();
    return;
  }
  return json(response, receipt);
}

beforeAll(async () => {
  rootTempDir = await mkdtemp(path.join(os.tmpdir(), "sigma-shared-cli-"));
  const seed = new SharedDocument();
  const initial = parseSigmaDocument({
    version: "2.0", docId: "doc_fixture", metadata: { title: "二次関数" },
    content: [paragraph("p_fixture", "二次関数のグラフ")], outputProfiles: { student: {}, teacher: {}, answerBook: {} },
  });
  seed.initialize(JSON.parse(JSON.stringify(initial)) as ObjectValue, { sharedDocumentId: fileId, epoch: 1 });
  initialDocumentSnapshot = seed.snapshot();
  seed.destroy();
  server = createServer((request, response) => {
    void handle(request, response).catch(() => json(response, { error: "TEST_FIXTURE_FAILED" }, 500));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  serverUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server?.close();
  server?.closeAllConnections();
  if (rootTempDir) await rm(rootTempDir, { recursive: true, force: true });
});

beforeEach(async () => {
  directory = path.join(rootTempDir, `case-${++caseIndex}`);
  await mkdir(directory, { recursive: true });
  status = { ...auth };
  pdfRevision = { actorId: status.userId, lastOtherSeq: null };
  role = "editor";
  editBeforeApproval = undefined;
  onSnapshot = undefined;
  peerInsteadOfCommit = undefined;
  refusedOnce = false;
  loseReceipt = false;
  failSnapshotsAfterLostReceipt = false;
  snapshotsUnavailable = false;
  approvalLimit = undefined;
  refusal = undefined;
  beforeAgentTokens = false;
  acceptedToken = token;
  receivedAuthorizations = [];
  requests = [];
  replyContract = (response) => json(response, { error: "NOT_FOUND" }, 404);
  replyHealth = (response) => json(response, { protocol: 1, revision: status.serverRevision });
  applySeq = 0;
  receipt = undefined;
  approvals = [];
  storedAssets = new Map();
  document = new SharedDocument(initialDocumentSnapshot);
  vi.stubEnv("SIGMA_COLLABORATION_URL", serverUrl);
  vi.stubEnv("SIGMA_COLLABORATION_REVISION", revision);
  vi.stubEnv("SIGMA_AGENT_TOKEN", token);
  vi.stubEnv("XDG_CONFIG_HOME", path.join(directory, "config"));
  for (const name of [
    "SIGMA_STUDIO_USER_DATA_DIR", "SIGMA_STUDIO_DATA_DIR", "SIGMA_STUDIO_RUN_CONTEXT_FILE",
    "SIGMA_STUDIO_RENDER_BRIDGE_FILE", "SIGMA_STUDIO_MCP_PROVIDER", "SIGMA_STUDIO_EXTERNAL_AGENT", "SIGMA_STUDIO_UI_LOCALE",
  ]) vi.stubEnv(name, undefined);
});

afterEach(() => {
  document.destroy();
  vi.unstubAllEnvs();
});

const sigma = (...args: string[]) => runSigma(["--profile", directory, ...args]);
const edit = (expectedRevision: number, markdown = "追加した段落") => JSON.stringify({
  fileId, expectedRevision, targetId: "END_OF_DOCUMENT", content: { format: "markdown", markdown },
});

async function readRevision(): Promise<number> {
  const result = await sigma("read", fileId, "--full");
  return (result?.output as { data: { file: { revision: number } } }).data.file.revision;
}

it("reports the token scope, lists shared library nodes and projects snapshots through MCP", async () => {
  const checked = await sigma("status");
  expect(checked?.output).toMatchObject({ ok: true, label: auth.label, access: "write", nodeIds: auth.nodeIds, serverRevision: revision });
  expect(JSON.stringify(checked)).not.toContain(token);
  expect(await sigma("list")).toMatchObject({ output: { data: { overview: { overview: { files: [{ fileId, title: "二次関数" }] } } } } });
  expect(await sigma("read", fileId, "--full")).toMatchObject({
    output: { data: { document: { content: [paragraph("p_fixture", "二次関数のグラフ")] }, file: { revision: expect.any(Number) } } },
  });
  expect(await sigma("search", "二次関数")).toMatchObject({ output: { ok: true } });
  expect(await sigma("read", "out-of-scope")).toMatchObject({ output: { ok: false, error: { code: "NOT_FOUND" } } });
  expect(await sigma("tools", "read_local_document")).toMatchObject({ output: { tool: { inputSchema: { required: ["fileId"] } } } });
  expect(await sigma("tools", "delete_local_document")).toMatchObject({ output: { ok: false, error: { code: "NOT_FOUND" } } });
});

it("includes running text in the guarded page layout draft, approval and shared re-read", async () => {
  const expectedRevision = await readRevision();
  const patch = { header: { enabled: true, text: "講座　{title}", showOnFirstPage: false }, footer: { enabled: true, text: "{page}/{total}" }, pageNumberStart: 0 };
  const args = ["call", "update_page_layout", "--input", JSON.stringify({ fileId, expectedRevision, ...patch })];
  expect(await sigma(...args, "--dry-run")).toMatchObject({
    output: { ok: true, data: { draft: { mutationOperations: [{ operation: "updatePageLayout", patch }] } } },
  });
  expect(approvals).toHaveLength(0);
  expect(await readRevision()).toBe(expectedRevision);
  expect(await sigma(...args)).toMatchObject({ output: { ok: true, data: { operationId: expect.any(String) } } });
  expect(approvals[0].preconditions).toContainEqual({ id: "$pageLayout", hash: expect.any(String) });
  expect(await sigma("read", fileId, "--full")).toMatchObject({
    output: { data: { document: { pageLayout: {
      pageNumberStart: 0,
      header: { showOnFirstPage: false, blocks: [{ children: [{ text: "講座　{title}" }] }] },
      footer: { blocks: [{ children: [{ text: "{page}/{total}" }] }] },
    } } } },
  });
  // 同じ入力の再送には元の受領記録が返る。古い版で別の柱を保存しようとした場合だけを検査する。
  const stale = JSON.stringify({ fileId, expectedRevision, header: { text: "誤上書き" } });
  expect(await sigma("call", "update_page_layout", "--input", stale)).toMatchObject({
    output: { ok: false, error: { code: "REVISION_MISMATCH" } },
  });
  expect(approvals).toHaveLength(1);
});

it("previews a draft then applies it through the approval path after a competing edit", async () => {
  const before = await readRevision();
  const inputFile = path.join(directory, "edit.json");
  await writeFile(inputFile, edit(before));
  expect(await sigma("call", "insert_content", "--input-file", inputFile, "--dry-run")).toMatchObject({
    output: { ok: true, data: { proposalCreated: false, draft: { operations: expect.any(Array) } } },
  });
  expect(approvals).toHaveLength(0);
  expect(await readRevision()).toBe(before);
  refusedOnce = true;
  expect(await sigma("call", "insert_content", "--input-file", inputFile)).toMatchObject({
    output: { ok: true, data: { operationId: expect.any(String), changedIds: expect.any(Array), fileId, revision: expect.any(Number) } },
  });
  expect(approvals).toHaveLength(2);
  expect(applySeq).toBe(1);
  const read = JSON.stringify(await sigma("read", fileId, "--full"));
  expect(read).toContain("追加した段落");
  expect(read).toContain("Concurrent human edit");
  expect(await readRevision()).not.toBe(before);
  expect(await sigma("call", "insert_content", "--input", edit(before, "古い revision"))).toMatchObject({
    output: { ok: false, error: { code: "REVISION_MISMATCH" } },
  });
  expect(approvals).toHaveLength(2);
});

describe("shared field merge", () => {
  const box = (left = 78, right = 78, text = "テスト用の本文") => {
    const block = createBoxBlock("fancybox", "", { id: "box", bodyId: "body", bodyText: text });
    return { ...block, frame: { ...block.frame, paddingPx: { top: 0, bottom: 0, left, right } } };
  };
  const replace = (block: ReturnType<typeof createBoxBlock>) => {
    const before = document.project();
    document.change(before, JSON.parse(JSON.stringify({ ...before, content: [block] })) as ObjectValue);
  };
  const write = async (block: ReturnType<typeof createBoxBlock>) => {
    const input = JSON.stringify({ fileId, expectedRevision: await readRevision(), edit: { action: "replace_structure", blockId: block.id, block } });
    return () => sigma("call", "edit_text", "--input", input);
  };

  beforeEach(() => replace(box()));

  it.each([
    ["left", box(0), box(11), "frame.paddingPx.left"],
    ["right", box(78, 0), box(78, 11), "frame.paddingPx.right"],
    ["part of a write", box(0, 7), box(11), "frame.paddingPx.left"],
  ] as const)("requires a fresh choice for %s, without committing a subset", async (_, requested, peer, field) => {
    const submit = await write(requested);
    editBeforeApproval = () => replace(peer);
    const failure = { exitCode: 1, output: { ok: false, error: {
      code: "EDIT_FIELD_CONFLICT", retryable: false,
      message: expect.stringContaining(field), nextAction: expect.stringContaining("read <fileId> --full"),
      details: { phase: "unapplied", conflicts: [{ targetId: "box", field }] },
    } } };
    const result = await submit();
    expect(result).toMatchObject(failure);
    expect(JSON.stringify(result)).not.toContain("テスト用の本文");
    expect(await submit()).toMatchObject(failure);
    const operationId = (result!.output as { error: { details: { operationId: string } } }).error.details.operationId;
    const status = await sigma("operations", operationId);
    expect(status).toMatchObject({ output: { data: { operation: {
      phase: "unapplied", reconciliation: "concurrent", resumable: false, errorCode: "EDIT_FIELD_CONFLICT",
    } } } });
    expect(JSON.stringify(status)).not.toContain("テスト用の本文");
    expect(await sigma("resume", operationId, "--yes")).toMatchObject({ exitCode: 1, output: { ok: false } });
    expect(approvals).toHaveLength(1);
    expect(applySeq).toBe(0);
    expect(document.project().content).toMatchObject([peer]);

    // A new request based on the version the user reviewed can still apply the chosen values.
    expect(await (await write(requested))()).toMatchObject({ output: { ok: true } });
    expect(document.project().content).toMatchObject([requested]);
    expect(applySeq).toBe(1);
  });

  it("stops before the first approval when both fields have competing values on refresh", async () => {
    const submit = await write(box(0, 7));
    let snapshots = 0;
    onSnapshot = () => { if (++snapshots === 2) replace(box(11, 13)); };
    expect(await submit()).toMatchObject({ exitCode: 1, output: { error: {
      code: "EDIT_FIELD_CONFLICT",
      details: { conflicts: expect.arrayContaining([
        { targetId: "box", field: "frame.paddingPx.left" },
        { targetId: "box", field: "frame.paddingPx.right" },
      ]) },
    } } });
    expect(approvals).toHaveLength(0);
    expect(document.project().content).toMatchObject([box(11, 13)]);
  });

  it.each([true, false])("does not silently conflate a reset to defaults with zero (reset by peer: %s)", async (peerResets) => {
    const block = box();
    const reset = { ...block, frame: { ...block.frame, paddingPx: undefined } };
    const submit = await write(peerResets ? box(0) : reset);
    editBeforeApproval = () => replace(peerResets ? reset : box(0));
    expect(await submit()).toMatchObject({ exitCode: 1, output: { error: {
      code: "EDIT_FIELD_CONFLICT", details: { conflicts: [{ targetId: "box", field: "frame.paddingPx" }] },
    } } });
    expect(approvals).toHaveLength(1);
    expect(applySeq).toBe(0);
  });

  it("does not send another approval or invent a receipt when the peer already set zero", async () => {
    const submit = await write(box(0));
    editBeforeApproval = () => replace(box(0));
    for (let i = 0; i < 2; ++i) {
      expect(await submit()).toMatchObject({ output: { ok: true, data: { operationId: null, changedIds: [] } } });
    }
    expect(approvals).toHaveLength(1);
    expect(applySeq).toBe(0);
    expect(document.project().content).toMatchObject([box(0)]);
    expect(await sigma("operations")).toMatchObject({ output: { data: { operations: [{
      phase: "applied", noChange: true, changedIds: [], resumable: false,
    }] } } });
  });

  it("does not attribute a matching peer write to an unacknowledged rebased request", async () => {
    const submit = await write(box(0));
    editBeforeApproval = () => replace(box(78, 13));
    // No receipt exists: the sender lost the connection *before* the second
    // request was committed and another writer independently chose the same value.
    peerInsteadOfCommit = () => replace(box(0, 13));
    const result = await submit();
    expect(approvals).toHaveLength(2);
    const match = { output: { ok: true, message: expect.stringContaining("受理したかは未確認"), data: {
      receiptVerified: false, operationId: approvals[1].operationId,
      attemptedOperationId: approvals[1].operationId, changedIds: [],
    } } };
    expect(result).toMatchObject(match);
    expect(await submit()).toMatchObject(match);
    const statusId = (result!.output as { data: { statusOperationId: string } }).data.statusOperationId;
    expect(await sigma("operations", statusId)).toMatchObject({ output: { data: { operation: {
      receiptVerified: false, resumable: false, procedure: expect.stringContaining("受理したかは未確認"),
    } } } });
    expect(await sigma("resume", statusId, "--yes")).toMatchObject({ exitCode: 1, output: { error: {
      code: "EDIT_CONTENT_MATCH", retryable: false,
    } } });
    expect(receipt).toBeUndefined();
    expect(applySeq).toBe(0);
    expect(approvals).toHaveLength(2);
  });

  it.each([
    ["other side", box(78, 13), box(0, 13)],
    ["child", box(78, 78, "別の本文"), box(0, 78, "別の本文")],
    ["text inserted in the same gap", box(78, 78, "テスト用の本文人"), box(0, 78, "テスト用の本文人追記")],
  ] as const)("retains the %s and reconciles a lost reply against the actual merged write", async (name, peer, expected) => {
    const submit = await write(name === "text inserted in the same gap" ? box(0, 78, "テスト用の本文追記") : box(0));
    editBeforeApproval = () => replace(peer);
    loseReceipt = true;
    const result = await submit();
    expect(approvals).toHaveLength(2);
    expect(approvals[0].operationId).not.toBe(approvals[1].operationId);
    const success = { output: { ok: true, message: expect.stringContaining("受理したかは未確認"), data: {
      operationId: approvals[1].operationId, receiptVerified: false, changedIds: [],
    } } };
    expect(result).toMatchObject(success);
    expect(await submit()).toMatchObject(success);
    expect(applySeq).toBe(1);
    expect(approvals).toHaveLength(2);
    expect(document.project().content).toMatchObject([expected]);
  });
});

it("applies circled Japanese items to the shared snapshot using existing list types", async () => {
  const before = await readRevision();
  const input = edit(before, "⑳　前半 $x^2$\n㉑　次の項目\n㊱　別条件\n\n答えは ⑳ を参照");
  expect(await sigma("call", "insert_content", "--input", input, "--dry-run"))
    .toMatchObject({ output: { ok: true, data: { proposalCreated: false } } });
  expect(approvals).toHaveLength(0);
  expect(await readRevision()).toBe(before);
  expect(await sigma("call", "insert_content", "--input", input)).toMatchObject({ output: { ok: true } });
  expect(approvals).toHaveLength(1);
  expect(await readRevision()).not.toBe(before);
  const expected = [
    paragraph("p_fixture", "二次関数のグラフ"),
    { type: "list", listType: "ordered", markerStyle: "circled", start: 20, items: [
      { children: [{ type: "text", text: "前半 " }, { type: "mathInline", tex: "x^2" }] }, { children: [{ text: "次の項目" }] },
    ] },
    { type: "list", listType: "ordered", markerStyle: "circled", start: 36, items: [{ children: [{ text: "別条件" }] }] },
    { type: "paragraph", children: [{ text: "答えは ⑳ を参照" }] },
  ];
  expect(document.project().content).toMatchObject(expected);
  expect(await sigma("read", fileId, "--full")).toMatchObject({ output: { data: { document: { content: expected } } } });
});

describe("references to other shared materials", () => {
  const nodeId = "99999999-9999-4999-8999-999999999999", targetFileId = "77777777-7777-4777-8777-777777777777";
  const reference = (mark = "") => ({ kind: "document", id: `catalog_${nodeId}${mark}` });
  beforeEach(() => { catalog.nodes.push({ ...catalog.nodes[0], id: nodeId, name: "鉄則", sharedDocumentId: targetFileId }); });
  afterEach(() => { catalog.nodes.pop(); });

  const callTool = async (name: string, args: Record<string, unknown>) =>
    (await sigma("call", name, "--input", JSON.stringify({ fileId, expectedRevision: await readRevision(), ...args })))!;
  const patch = (...operations: Record<string, unknown>[]) => callTool("edit_text", { edit: { action: "patch", operations } });
  const format = (text: string, value: unknown) => ({ op: "format_inline", target: { type: "text", blockId: "p_fixture", text }, style: { reference: value } });
  const runs = () => ((document.project().content as ObjectValue[]).find(({ id }) => id === "p_fixture")!).children;

  it("puts one on part of a paragraph and takes it off, in the document the server holds", async () => {
    // The material is named by the number that is the same for everyone, whichever of its ids is given.
    expect(await patch(format("関数", { kind: "document", id: targetFileId }))).toMatchObject({ output: { ok: true, message: "共有教材に変更を反映しました。", data: { operationId: expect.any(String) } } });
    expect(runs()).toEqual([{ type: "text", text: "二次" }, { type: "text", text: "関数", reference: reference() }, { type: "text", text: "のグラフ" }]);
    expect(await patch(format("グラフ", reference()))).toMatchObject({ output: { ok: true } });
    const [, , , second] = runs() as ObjectValue[];
    // The same material twice: the server takes an id once, and both open it.
    expect(second).toEqual({ type: "text", text: "グラフ", reference: reference(`#${String((second.reference as ObjectValue).id).split("#")[1]}`) });
    expect(String((second.reference as ObjectValue).id)).toMatch(/#[0-9a-f]{8}$/);
    expect(await patch(format("関数", null))).toMatchObject({ output: { ok: true } });
    expect(runs()).toEqual([{ type: "text", text: "二次関数の" }, second]);
  });

  it("says that a reference is on another word", async () => {
    expect(await patch(format("関数", reference()))).toMatchObject({ output: { ok: true } });
    const runs = ["一次の", { type: "text", text: "直線", reference: reference() }, "と", "グラフ"];
    const message = expect.stringMatching(/^共有教材に変更を反映しました。 (リンクを付け替えました: 「関数」→「直線」。|Links that are on other text now: 「関数」→「直線」\.)$/);
    expect(await callTool("edit_text", { edit: { action: "update", blockId: "p_fixture", runs } })).toMatchObject({ output: { ok: true, message } });
  });

  it("says what formatting went with the text, also when the same request is sent again", async () => {
    const remove = { op: "replace_text", target: { type: "text", blockId: "p_fixture", text: "関数" }, replacement: "" };
    expect(await patch({ op: "format_inline", target: remove.target, style: { fontSizePt: 18 } })).toMatchObject({ output: { ok: true, message: "共有教材に変更を反映しました。" } });
    const input = JSON.stringify({ fileId, expectedRevision: await readRevision(), edit: { action: "patch", operations: [remove] } });
    loseReceipt = true;
    const message = expect.stringMatching(/^照合時点の教材は変更後の内容と一致しました。この操作をサーバーが受理したかは未確認です。再送しません。 (消えた書式: 文字サイズの「関数」。|Formatting that went: 「関数」 \(size\)\.)$/);
    expect(await sigma("call", "edit_text", "--input", input)).toMatchObject({ output: { ok: true, message } });
    expect(applySeq).toBe(2);
    expect(approvals).toHaveLength(2);
    for (let sent = 0; sent < 2; sent += 1) {
      expect(await sigma("call", "edit_text", "--input", input)).toMatchObject({ output: { ok: true, message } });
    }
    expect(applySeq).toBe(2);
    expect(approvals).toHaveLength(2);
    expect(runs()).toEqual([{ type: "text", text: "二次のグラフ" }]);
  });

  it("says which references and which formatting went with a block it deletes", async () => {
    expect(await patch({ ...format("関数", reference()), style: { reference: reference(), fontSizePt: 18 } })).toMatchObject({ output: { ok: true } });
    const message = expect.stringMatching(/^共有教材に変更を反映しました。 (消えた参照: 「関数」。 消えた書式: 文字サイズの「関数」。|References that went: 「関数」\. Formatting that went: 「関数」 \(size\)\.)$/);
    const input = JSON.stringify({ fileId, expectedRevision: await readRevision(), edit: { action: "delete", blockIds: ["p_fixture"] } });
    const deleted = await sigma("call", "organize_blocks", "--input", input, "--yes");
    expect(deleted, JSON.stringify(deleted)).toMatchObject({ output: { ok: true, message } });
  });

  it("keeps the references and the formatting of every word that stays in random rewrites, or names what would go and sends nothing", async () => {
    const targets = REFERENCES.map(({ id }, index) => ({ ...catalog.nodes[0], id: id.replace("catalog_", ""), name: `参照先${index}`, sharedDocumentId: id.replace("catalog_", "").replace("-4", "-5") }));
    catalog.nodes.push(...targets);
    const problems: string[] = [];
    for (const seed of [0, 5, 8]) {
      for (const rewrite of writeWithEveryTool(makeRandomRewrite(seed))) {
        const current = document.project();
        const next = structuredClone({ ...current, content: [...current.content as ObjectValue[], JSON.parse(JSON.stringify(rewrite.holder)) as ObjectValue] });
        separateReferences(current, next);
        document.change(current, next);
        const before = document.project();
        const { output } = await callTool(rewrite.tool.name, rewrite.tool.args) as { output: { ok: boolean; message?: string; error?: { message: string } } };
        const message = (output.ok ? output.message : output.error?.message) ?? "";
        problems.push(...rewrite.check({ ok: output.ok, message }, before as never, document.project() as never).map((problem) => `${rewrite.name}: ${problem}`));
      }
    }
    catalog.nodes.splice(-targets.length);
    expect(problems).toEqual([]);
  }, 60_000);

  it("says that nothing was changed, or what stopped the edit, and sends nothing", async () => {
    expect(await patch(format("関数", reference()))).toMatchObject({ output: { ok: true } });
    const before = document.project(), sent = approvals.length;
    const refusals: [string, Promise<unknown>][] = [
      ["この指定では変わるところがありません", patch(format("関数", reference()))],
      ["この指定では変わるところがありません", patch(format("グラフ", null))],
      ["参照先の教材が見つかりません", patch(format("グラフ", { kind: "document", id: "66666666-6666-4666-8666-666666666666" }))],
      ["「関数」", patch({ op: "replace_text", target: { type: "text", blockId: "p_fixture", text: "関数のグラフ" }, replacement: "式" })],
      ["「関数」", callTool("edit_text", { edit: { action: "replace_structure", blockId: "p_fixture", block: paragraph("p_fixture", "一次式のグラフ") } })],
    ];
    for (const [message, result] of refusals) {
      expect(await result).toMatchObject({ exitCode: 1, output: { ok: false } });
      expect(JSON.stringify(await result)).toContain(message);
      expect(JSON.stringify(await result)).not.toContain("反映しました");
    }
    expect(approvals).toHaveLength(sent);
    expect(document.project()).toEqual(before);
  });
});

it("applies a lost reply once and reports the operation after restart through CLI and MCP", async () => {
  const input = edit(await readRevision());
  loseReceipt = true;
  const first = await sigma("call", "insert_content", "--input", input);
  expect(first).toMatchObject({ output: { ok: true, data: { operationId: expect.any(String) } } });
  const operationId = (first!.output as { data: { operationId: string } }).data.operationId;
  expect(applySeq).toBe(1);
  expect(approvals).toHaveLength(1);

  expect(await sigma("call", "insert_content", "--input", input)).toMatchObject({
    output: { ok: true, data: { operationId } },
  });
  expect(applySeq).toBe(1);
  expect(approvals).toHaveLength(1);

  const content = document.project().content as ObjectValue[];
  expect(content.filter((block) => block.type === "paragraph" && JSON.stringify(block).includes("追加した段落"))).toHaveLength(1);

  const listed = await sigma("operations");
  expect(listed).toMatchObject({
    output: { ok: true, data: { count: 1, operations: [{
      operationId, fileId, toolName: "insert_content", phase: "applied", reconciliation: "applied", resumable: false,
    }] } },
  });
  const got = await sigma("operations", operationId);
  expect(got).toMatchObject({ output: { ok: true, data: { operation: { operationId, phase: "applied", resumable: false } } } });
  expect(JSON.stringify(got)).not.toContain("追加した段落");
  expect(JSON.stringify(got)).not.toContain("\"request\"");

  const mcpList = await sigma("call", "list_edit_operations", "--input", "{}");
  expect(mcpList).toMatchObject({ output: { ok: true, data: { count: 1, operations: [{ operationId, phase: "applied" }] } } });
  const mcpGot = await sigma("call", "get_edit_operation", "--input", JSON.stringify({ operationId }));
  expect(mcpGot).toMatchObject({ output: { ok: true, data: { operation: { operationId, phase: "applied" } } } });
  expect(JSON.stringify(mcpGot)).not.toContain("追加した段落");
});

it("records a definitive failure as unapplied and resumes only with --yes", async () => {
  const input = edit(await readRevision());
  refusal = { request: "approve", status: 400, error: "INVALID_REQUEST" };
  expect(await sigma("call", "insert_content", "--input", input)).toMatchObject({ exitCode: 1, output: { ok: false } });
  expect(applySeq).toBe(0);
  expect(approvals).toHaveLength(1);

  const listed = await sigma("operations");
  const operation = (listed!.output as { data: { operations: Array<{ operationId: string }> } }).data.operations[0]!;
  const operationId = operation.operationId;
  expect(operation).toMatchObject({ fileId, toolName: "insert_content", phase: "unapplied", reconciliation: "unapplied", resumable: true });
  expect(JSON.stringify(listed)).not.toContain("\"request\"");

  expect(await sigma("resume", operationId)).toMatchObject({ exitCode: 1, output: { ok: false, error: { code: "INVALID_INPUT" } } });
  expect(approvals).toHaveLength(1);
  expect(applySeq).toBe(0);

  refusal = undefined;
  const resumed = await sigma("resume", operationId, "--yes");
  expect(resumed).toMatchObject({ output: { ok: true, data: {
    operation: { operationId, phase: "applied", reconciliation: "applied", resumable: false },
  } } });
  expect(applySeq).toBe(1);
  expect(approvals).toHaveLength(2);
  expect(approvals[1]).toEqual(approvals[0]);

  expect(await sigma("call", "insert_content", "--input", input)).toMatchObject({ output: { ok: true, data: { operationId } } });
  expect(await sigma("resume", operationId, "--yes")).toMatchObject({
    exitCode: 1, output: { ok: false, error: { code: "OPERATION_ALREADY_APPLIED" } },
  });
  expect(applySeq).toBe(1);
  expect(approvals).toHaveLength(2);
  expect(JSON.stringify(document.project())).toContain("追加した段落");
});

it("never retries an operation whose outcome is unknown", async () => {
  const input = edit(await readRevision());
  loseReceipt = true;
  failSnapshotsAfterLostReceipt = true;
  const first = await sigma("call", "insert_content", "--input", input);
  expect(first).toMatchObject({ exitCode: 1, output: { ok: false } });
  expect(applySeq).toBe(1);
  expect(approvals).toHaveLength(1);
  expect(JSON.stringify(document.project())).toContain("追加した段落");

  const listed = await sigma("operations");
  const operation = (listed!.output as { data: { operations: Array<{ operationId: string }> } }).data.operations[0]!;
  const operationId = operation.operationId;
  expect(operation).toMatchObject({ fileId, toolName: "insert_content", phase: "ambiguous", reconciliation: "unknown", resumable: false });
  const got = await sigma("operations", operationId);
  expect(got).toMatchObject({ output: { ok: true, data: { operation: {
    operationId, phase: "ambiguous", reconciliation: "unknown", resumable: false,
  } } } });
  const mcpGot = await sigma("call", "get_edit_operation", "--input", JSON.stringify({ operationId }));
  expect(mcpGot).toMatchObject({ output: { ok: true, data: { operation: {
    operationId, phase: "ambiguous", reconciliation: "unknown", resumable: false,
  } } } });

  expect(await sigma("resume", operationId, "--yes")).toMatchObject({
    exitCode: 1, output: { ok: false, error: { code: "EDIT_OUTCOME_UNKNOWN" } },
  });
  expect(await sigma("call", "resume_edit_operation", "--input", JSON.stringify({ operationId, confirmNotApplied: true }))).toMatchObject({
    exitCode: 1, output: { ok: false, error: { code: "EDIT_OUTCOME_UNKNOWN" } },
  });
  expect(applySeq).toBe(1);
  expect(approvals).toHaveLength(1);

  snapshotsUnavailable = false;
  expect(await sigma("call", "insert_content", "--input", input)).toMatchObject({ output: { ok: true, data: { operationId } } });
  expect(applySeq).toBe(1);
  expect(approvals).toHaveLength(1);
});

it.each([
  { retryAfter: undefined, retryAt: "2026-12-06T12:00:00.000Z" },
  { retryAfter: "75", retryAt: "2026-12-06T12:01:05.000Z" },
  { retryAfter: "Sun, 06 Dec 2026 12:01:30 GMT", retryAt: "2026-12-06T12:01:30.000Z" },
])("reports $retryAt and suppresses early approval retries", async ({ retryAfter, retryAt }) => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-06T11:59:50Z"));
  try {
    const revisionBefore = await readRevision();
    const input = edit(revisionBefore);
    const call = (value: string) => sigma("call", "insert_content", "--input", value);
    const failure = { exitCode: 1, output: { ok: false, error: {
      code: "AGENT_APPROVAL_LIMIT", retryable: true, message: expect.stringContaining(retryAt), details: { retryAt },
    } } };
    approvalLimit = { retryAfter };
    expect(await call(input)).toMatchObject(failure);
    expect(approvals).toHaveLength(1);
    approvalLimit = undefined;
    expect(await call(input)).toMatchObject(failure);
    expect(await call(edit(revisionBefore, "別の変更"))).toMatchObject(failure);
    expect(await sigma("call", "insert_content", "--input", input, "--dry-run")).toMatchObject({ output: { ok: true } });
    expect(await readRevision()).toBe(revisionBefore);
    expect(approvals).toHaveLength(1);

    clock.mockReturnValue(Date.parse(retryAt));
    expect(await call(input)).toMatchObject({ output: { ok: true, data: { operationId: approvals[0].operationId } } });
    expect(approvals).toHaveLength(2);
    expect(approvals[1]).toEqual(approvals[0]);
  } finally {
    clock.mockRestore();
  }
});

it("uploads image contents by SHA-256 and sends an asset reference in the approved draft", async () => {
  const input = JSON.stringify({
    fileId, expectedRevision: await readRevision(), targetId: "p_fixture", x: 0, y: 0, w: 100, h: 100,
    svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="20"/></svg>',
  });
  const result = await sigma("call", "insert_svg_image", "--input", input);
  expect(result).toMatchObject({ output: { ok: true } });
  expect(storedAssets.size).toBe(1);
  const [assetId] = storedAssets.keys();
  const approvalJson = JSON.stringify(approvals[0]);
  expect(approvalJson).toContain(`sigma-doc-storage://${assetId}`);
  expect(approvalJson).not.toContain("data:image");
  const file = parseSigmaDocument(document.project());
  const shapeId = file.pageLayout?.overlay?.overlaySnapshot?.shapes.find((shape) => shape.type === "image")?.id;
  expect(shapeId).toBeTruthy();
  expect(await sigma("call", "convert_svg_image", "--dry-run", "--input", JSON.stringify({
    fileId, expectedRevision: await readRevision(), shapeId,
  }))).toMatchObject({ output: { ok: true, data: { draft: { mutationOperations: expect.any(Array) } } } });
});

it("rejects a revision other than the pinned one and remote 401 without exposing credentials", async () => {
  expect(await sigma("status")).toMatchObject({ output: { ok: true } });
  status = { ...auth, serverRevision: "different" };
  await expect(sigma("status")).rejects.toMatchObject({ code: "SERVER_REVISION_MISMATCH" });
  // A pinned revision decides alone: fixtures and development servers need no contract.
  expect(requests).not.toContain("/contract");
  vi.stubEnv("SIGMA_COLLABORATION_REVISION", "not a revision");
  await expect(sigma("status")).rejects.toMatchObject({ code: "SERVER_REVISION_INVALID" });
  vi.stubEnv("SIGMA_COLLABORATION_REVISION", revision);
  vi.stubEnv("SIGMA_AGENT_TOKEN", "unknown.muse-surrogate");
  await expect(sigma("status")).rejects.toMatchObject({ status: 401, message: "AGENT_TOKEN_INVALID" });
  expect(receivedAuthorizations.at(-1)).toBe("Bearer unknown.muse-surrogate");
});

describe("a server judged by its contract, not by its revision", () => {
  const hash = (digit: string) => digit.repeat(40);
  const SCHEMA = "src/lib/sigma-doc-schema.ts";
  const ADDED = "src/lib/added-later.ts";
  const files = { [SCHEMA]: hash("a"), "src/lib/id.ts": hash("b") };
  /** The server's next reply to `GET /contract`. */
  const serve = (contract: unknown) => { replyContract = (response) => json(response, contract); };
  const insert = async () => sigma("call", "insert_content", "--input", edit(await readRevision()));
  const stopped = async () => describeFailure(await sigma("status").then(() => undefined, (error: unknown) => error));

  beforeEach(() => {
    vi.stubEnv("SIGMA_COLLABORATION_REVISION", undefined);
    vi.stubGlobal("__SIGMA_CLI_CONTRACT_FILES__", { ...files, "src/lib/not-run-by-the-server.ts": hash("c") });
    status = { ...auth, serverRevision: "deployed-after-this-cli" };
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("edits on another deployment that runs the same files", async () => {
    serve({ publicCommit: hash("d"), files });
    expect(await sigma("status")).toMatchObject({ output: { ok: true, serverRevision: "deployed-after-this-cli" } });
    expect(await insert()).toMatchObject({ output: { ok: true } });
    expect(applySeq).toBe(1);
    expect(await sigma("check-server")).toMatchObject({ output: {
      ok: true, protocol: 1, revision: "deployed-after-this-cli", contract: { compatible: true, files: 2, updatedFiles: 0, publicCommit: hash("d") },
    } });
  });

  it("edits on a server that has moved on and still accepts this CLI's files", async () => {
    serve({
      protocol: 1, files: { ...files, [SCHEMA]: hash("e"), [ADDED]: hash("f") },
      accepts: { [SCHEMA]: [hash("9"), hash("a")], [ADDED]: [null] },
    });
    expect(await insert()).toMatchObject({ output: { ok: true } });
    expect(await sigma("check-server")).toMatchObject({ output: { contract: { files: 3, updatedFiles: 2 } } });
  });

  it.each([
    { name: "other contents from a server that declares none", contract: { files: { ...files, [SCHEMA]: hash("e") } }, older: "unknown" },
    { name: "a file this CLI does not have", contract: { files: { ...files, [ADDED]: hash("f") }, accepts: {} }, older: "unknown" },
    {
      name: "contents the server no longer accepts", older: "unknown",
      contract: { files: { ...files, [SCHEMA]: hash("e") }, accepts: { [SCHEMA]: [hash("9")] } },
    },
    {
      name: "contents the server only partly accepts", older: "cli",
      contract: { files: { [SCHEMA]: hash("e"), "src/lib/id.ts": hash("f") }, accepts: { [SCHEMA]: [hash("a")] } },
    },
    { name: "a newer protocol", contract: { protocol: 2, files }, older: "cli" },
    { name: "a newer protocol that only /health tells", contract: { files }, health: 2, older: "cli" },
    { name: "a newer protocol in /health than in /contract", contract: { protocol: 1, files }, health: 2, older: "cli" },
  ])("stops before any request for materials on $name", async ({ contract, health, older }: { contract: object; health?: number; older: string }) => {
    serve(contract);
    if (health) replyHealth = (response) => json(response, { protocol: health, revision: "deployed-after-this-cli" });
    const failure = await stopped();
    expect(failure).toMatchObject({
      code: "SERVER_CONTRACT_MISMATCH", retryable: false,
      message: expect.stringContaining(older === "cli" ? "CLI のほうが古い" : "決められません"),
      nextAction: expect.stringContaining("sigma.cjs に替えて"),
      details: { olderSide: older, cliVersion: expect.any(String) },
    });
    await expect(sigma("call", "insert_content", "--input", edit(1))).rejects.toMatchObject({ code: "SERVER_CONTRACT_MISMATCH" });
    await expect(sigma("check-server")).rejects.toMatchObject({ code: "SERVER_CONTRACT_MISMATCH" });
    expect(new Set(requests)).toEqual(new Set(["/agent/whoami", "/contract", "/health"]));
    expect(approvals).toHaveLength(0);
  });

  it.each([
    { name: "404", reply: (response: ServerResponse) => json(response, { error: "NOT_FOUND" }, 404), code: "SERVER_CONTRACT_UNREADABLE" },
    { name: "a 500", reply: (response: ServerResponse) => json(response, { error: "HTTP_500" }, 500), code: "SERVER_CONTRACT_UNAVAILABLE" },
    { name: "a 503", reply: (response: ServerResponse) => json(response, {}, 503), code: "SERVER_CONTRACT_UNAVAILABLE" },
    { name: "no answer", reply: (response: ServerResponse) => { response.destroy(); }, code: "SERVER_CONTRACT_UNAVAILABLE" },
    {
      name: "an answer cut short", code: "SERVER_CONTRACT_UNAVAILABLE",
      reply: (response: ServerResponse) => {
        response.writeHead(200, { "Content-Type": "application/json", "Content-Length": "100" });
        response.write('{"files"', () => response.destroy());
      },
    },
    {
      name: "broken JSON", code: "SERVER_CONTRACT_UNREADABLE",
      reply: (response: ServerResponse) => { response.writeHead(200, { "Content-Type": "application/json" }).end('{"files":'); },
    },
    {
      name: "a web page", code: "SERVER_CONTRACT_UNREADABLE",
      reply: (response: ServerResponse) => { response.writeHead(200, { "Content-Type": "text/html" }).end("<!doctype html>"); },
    },
    ...[
      {}, { files: {} }, { files: { [SCHEMA]: "not a hash" } }, { files: [hash("a")] },
      { files, accepts: null }, { files, accepts: [hash("a")] }, { files, accepts: { [SCHEMA]: hash("a") } },
      { files, accepts: { [SCHEMA]: ["not a hash"] } }, { files, protocol: "1" },
    ].map((contract) => ({
      name: JSON.stringify(contract).replaceAll(/(.)\1{39}/gu, "$1…"), code: "SERVER_CONTRACT_UNREADABLE",
      reply: (response: ServerResponse) => json(response, contract),
    })),
  ])("stops, and says whether to try again, when /contract is $name", async ({ reply, code }) => {
    replyContract = reply;
    const failure = await stopped();
    const retryable = code === "SERVER_CONTRACT_UNAVAILABLE";
    expect(failure).toMatchObject({ code, retryable, nextAction: expect.stringContaining(retryable ? "同じ引数で再試行" : "再試行しても通りません") });
    if (retryable) expect(failure.message).toContain("互換が無いという意味ではありません");
    await expect(sigma("call", "insert_content", "--input", edit(1))).rejects.toMatchObject({ code });
    await expect(sigma("check-server")).rejects.toMatchObject({ code });
    expect(new Set(requests)).toEqual(new Set(["/agent/whoami", "/contract", "/health"]));
  });

  it.each([
    { name: "a 503", reply: (response: ServerResponse) => json(response, {}, 503), code: "SERVER_CONTRACT_UNAVAILABLE" },
    { name: "a 404", reply: (response: ServerResponse) => json(response, {}, 404), code: "SERVER_CONTRACT_UNREADABLE" },
    { name: "without a protocol", reply: (response: ServerResponse) => json(response, { revision: "r" }), code: "SERVER_CONTRACT_UNREADABLE" },
  ])("stops every command alike when /health is $name", async ({ reply, code }) => {
    serve({ files });
    replyHealth = reply;
    expect(await stopped()).toMatchObject({ code, message: expect.stringContaining("/health") });
    await expect(sigma("call", "insert_content", "--input", edit(1))).rejects.toMatchObject({ code });
    await expect(sigma("check-server")).rejects.toMatchObject({ code });
  });

  it("stops before sending an image or an approval when the server changes after the CLI connected", async () => {
    serve({ files });
    const input = svgInput(await readRevision());
    const connected = replyContract;
    let checks = 0;
    replyContract = (response) => {
      checks += 1;
      if (checks === 1) return connected(response);
      json(response, { files: { ...files, [SCHEMA]: hash("e") } });
    };
    expect(await sigma("call", "insert_svg_image", "--input", input)).toMatchObject({ exitCode: 1, output: { ok: false, error: {
      code: "SERVER_CONTRACT_MISMATCH", retryable: false, details: { olderSide: "unknown", differingFiles: [SCHEMA], differingFileCount: 1 },
    } } });
    expect(checks).toBe(2);
    expect(storedAssets.size).toBe(0);
    expect(approvals).toHaveLength(0);
    // The same call goes through once the server and the CLI agree again.
    serve({ files });
    expect(await sigma("call", "insert_svg_image", "--input", input)).toMatchObject({ output: { ok: true } });
    expect(applySeq).toBe(1);
  });

  it("stops before an approval when the server changes while its image is being sent", async () => {
    serve({ files });
    const input = svgInput(await readRevision());
    const current = replyContract;
    replyContract = (response) => storedAssets.size ? json(response, { files: { ...files, [SCHEMA]: hash("e") } }) : current(response);
    expect(await sigma("call", "insert_svg_image", "--input", input)).toMatchObject({ exitCode: 1, output: { ok: false, error: {
      code: "SERVER_CONTRACT_MISMATCH", retryable: false,
    } } });
    expect(storedAssets.size).toBe(1);
    expect(approvals).toHaveLength(0);
  });

  it("stops a CLI run from source, which has no record of its files", async () => {
    vi.unstubAllGlobals();
    serve({ files });
    expect(await stopped()).toMatchObject({ code: "CLI_CONTRACT_MISSING", nextAction: expect.stringContaining("sigma:build") });
  });
});

it.each(["unknown", "legacy-units", "current"])("preflights exact structural replacement of a shared box (%s)", async (kind) => {
  const before = document.project();
  const box = {
    id: "box", type: "boxBlock", styleId: "fancybox", blocks: [
      { id: "list", type: "list", listType: "ordered", markerStyle: "circled", items: [
        { id: "first", type: "listItem", children: [{ type: "text", text: "先頭" }] },
      ] },
      { id: "second", type: "paragraph", children: [{ type: "text", text: "② 次", fontSize: 12 }],
        ...(kind === "unknown" ? { futureField: "not-in-errors" } : {}) },
    ],
  };
  const metadata = { title: "検査", ...(kind === "legacy-units" ? {} : { styleUnits: { fontSize: "pt" } }) };
  document.change(before, { ...before, metadata, content: [box] } as unknown as ObjectValue);
  const untouched = document.project();
  const revision = await readRevision();
  const input = JSON.stringify({
    fileId, expectedRevision: revision,
    edit: { action: "replace_structure", blockId: box.id, block: {
      ...box, blocks: [{ ...box.blocks[0], items: [
        ...box.blocks[0].items!,
        { type: "listItem", id: "second", children: [{ type: "text", text: "次", fontSize: kind === "legacy-units" ? 9 : 12 }] },
      ] }],
    } },
  });
  const dry = await sigma("call", "edit_text", "--input", input, "--dry-run");
  expect(approvals).toHaveLength(0);
  expect(document.project()).toEqual(untouched);
  const result = await sigma("call", "edit_text", "--input", input);
  if (kind === "current") {
    expect(dry).toMatchObject({ output: { ok: true } });
    expect(result).toMatchObject({ output: { ok: true } });
    expect(approvals).toHaveLength(1);
    expect(document.project().content).toMatchObject([{ id: "box", blocks: [
      { id: "list", markerStyle: "circled", items: [{ id: "first" }, { type: "listItem", id: "second", children: [{ text: "次", fontSize: 12 }] }] },
    ] }]);
    return;
  }
  for (const response of [dry, result]) {
    expect(response).toMatchObject({ exitCode: 1, output: { ok: false, error: {
      code: "SHARED_TARGET_NORMALIZED", retryable: false, details: { blockId: "box", revision },
    } } });
    expect(JSON.stringify(response)).not.toMatch(/not-in-errors|futureField|先頭/);
  }
  expect(approvals).toHaveLength(0);
  expect(document.project()).toEqual(untouched);
  expect(await readRevision()).toBe(revision);
  const stale = await sigma("call", "edit_text", "--input", JSON.stringify({ ...JSON.parse(input), expectedRevision: 0 }));
  expect(stale).toMatchObject({ output: { ok: false, error: { code: "REVISION_MISMATCH" } } });
});

// A server newer than the CLI may hold fields the CLI's schema drops while reading.
it("never overwrites a block that holds a field this CLI does not know", async () => {
  const before = document.project();
  const [known] = before.content as ObjectValue[];
  document.change(before, { ...before, content: [{ ...known, addedLater: "keep" }, paragraph("p_plain", "ふつうの段落")] });
  const replace = async (blockId: string) => sigma("call", "edit_text", "--input", JSON.stringify({
    fileId, expectedRevision: await readRevision(),
    edit: { action: "replace_structure", blockId, block: paragraph(blockId, "書き換え") },
  }));
  expect(await replace("p_fixture")).toMatchObject({ exitCode: 1, output: { ok: false, error: {
    code: "SHARED_TARGET_NORMALIZED", nextAction: expect.stringContaining("新しい sigma.cjs"),
  } } });
  expect(approvals).toHaveLength(0);
  expect(applySeq).toBe(0);
  expect((document.project().content as ObjectValue[])[0]).toEqual({ ...known, addedLater: "keep" });
  approvals = [];
  expect(await replace("p_plain")).toMatchObject({ output: { ok: true } });
  expect(JSON.stringify(approvals)).not.toContain("p_fixture");
});

it("asks for a newer CLI when the material holds a block this CLI cannot read", async () => {
  const before = document.project();
  document.change(before, { ...before, content: [...before.content as ObjectValue[], { id: "new_1", type: "blockAddedLater" }] });
  expect(await sigma("read", fileId)).toMatchObject({ exitCode: 1, output: { ok: false, error: {
    code: "DOCUMENT_UNSUPPORTED", retryable: false, nextAction: expect.stringContaining("新しい sigma.cjs"),
    details: { problems: [expect.stringContaining("content.1.type")] },
  } } });
});

it("says when the server does not support agent tokens yet, before saving anything", async () => {
  beforeAgentTokens = true;
  await expect(sigma("status")).rejects.toMatchObject({ code: "AGENT_TOKENS_UNSUPPORTED" });
  await expect(sigma("list")).rejects.toMatchObject({ code: "AGENT_TOKENS_UNSUPPORTED" });
  expect(await readdir(directory)).toEqual([]);
});

it("reports the server's refusal of an approval with its reason", async () => {
  refusal = { request: "approve", status: 400, error: "INVALID_REQUEST", reason: "DUPLICATE_ID" };
  const result = await sigma("call", "insert_content", "--input", edit(await readRevision()));
  expect(result).toMatchObject({ exitCode: 1, output: { ok: false, error: {
    message: expect.stringMatching(/INVALID_REQUEST.*DUPLICATE_ID/u),
  } } });
});

it.each([
  { status: 401, error: "AGENT_TOKEN_INVALID" },
  { status: 403, error: "AGENT_TOKEN_FORBIDDEN" },
])("keeps $error when the approval is refused after the token was checked", async ({ status, error }) => {
  const input = edit(await readRevision());
  refusal = { request: "approve", status, error };
  const result = await sigma("call", "insert_content", "--input", input);
  expect(result).toMatchObject({ exitCode: 1, output: { ok: false, error: {
    code: error, retryable: false, nextAction: expect.stringContaining("トークン"), details: { status },
  } } });
});

const svgInput = (expectedRevision: number) => JSON.stringify({
  fileId, expectedRevision, targetId: "p_fixture", x: 0, y: 0, w: 100, h: 100,
  svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="20"/></svg>',
});

/** A shared document with an uploaded SVG image, made once for the cases that refuse its download. */
let imageDocument: { state: Uint8Array; assets: Map<string, Buffer> } | undefined;

/** Sends the request the fixture refuses, and returns what the CLI reports. */
async function reportedFailure(request: ServerRequest, refuse: () => void): Promise<unknown> {
  switch (request) {
    case "whoami": {
      refuse();
      const error = await sigma("status").then(() => undefined, (reason: unknown) => reason);
      return { exitCode: 1, output: { ok: false, error: describeFailure(error) } };
    }
    case "catalog":
      refuse();
      return sigma("list");
    case "snapshot":
      refuse();
      return sigma("read", fileId);
    case "asset-get": {
      if (imageDocument) {
        document.destroy();
        document = new SharedDocument(imageDocument.state);
        storedAssets = new Map(imageDocument.assets);
      } else {
        expect(await sigma("call", "insert_svg_image", "--input", svgInput(await readRevision()))).toMatchObject({ output: { ok: true } });
        imageDocument = { state: document.snapshot(), assets: new Map(storedAssets) };
      }
      const shapeId = parseSigmaDocument(document.project()).pageLayout?.overlay?.overlaySnapshot?.shapes.find((shape) => shape.type === "image")?.id;
      const input = JSON.stringify({ fileId, expectedRevision: await readRevision(), shapeId });
      refuse();
      return sigma("call", "convert_svg_image", "--dry-run", "--input", input);
    }
    case "asset-put": {
      const input = svgInput(await readRevision());
      refuse();
      return sigma("call", "insert_svg_image", "--input", input);
    }
    case "approve": {
      const input = edit(await readRevision());
      refuse();
      return sigma("call", "insert_content", "--input", input);
    }
  }
}

// Every refusal the server names, at each request the CLI sends, with HTTP statuses in turn: the code
// reaches the CLI's JSON whatever the status, with what that code means at that request. A code added to
// the list is checked here as it is added.
const REFUSAL_STATUSES = [400, 401, 403, 404, 409, 413, 429, 500, 503];
it.each(SERVER_REQUESTS.flatMap((request) => [...REFUSAL_REASON_CODES].map((error, index) => ({
  request, error, status: REFUSAL_STATUSES[index % REFUSAL_STATUSES.length],
}))))("reports $error ($status) when the server refuses $request", async ({ request, error, status }) => {
  const result = await reportedFailure(request, () => { refusal = { request, status, error, reason: error }; });
  // Before agent tokens, a server had no /agent/whoami and answered every route it did not know like this.
  const code = request === "whoami" && status === 404 && error === "NOT_FOUND" ? "AGENT_TOKENS_UNSUPPORTED" : error;
  // The approval limit keeps its own answer, with the time to retry at.
  const meaning = code === error && !(error === "AGENT_APPROVAL_LIMIT" && ["asset-put", "approve"].includes(request))
    ? refusalMeaning(error, request)
    : undefined;
  expect(result).toMatchObject({ exitCode: 1, output: { ok: false, error: {
    code, retryable: meaning?.retryable ?? expect.any(Boolean), nextAction: meaning?.nextAction ?? expect.any(String),
    ...(code === error ? { details: { status, request } } : {}),
  } } });
});

it("reads a material the server has no content of yet as one to wait for, not one to edit again", async () => {
  const result = await reportedFailure("snapshot", () => {
    refusal = { request: "snapshot", status: 409, error: "NOT_INITIALIZED" };
  });
  expect(result).toMatchObject({ exitCode: 1, output: { ok: false, error: {
    code: "NOT_INITIALIZED", retryable: false,
    message: expect.stringContaining("まだ内容がありません"),
    nextAction: expect.stringContaining("共有したアプリ"),
    details: { status: 409, request: "snapshot" },
  } } });
  expect(JSON.stringify(result)).not.toContain("編集をし直");
});

it("reads an image the server never received as a missing image, not a missing material", async () => {
  const result = await reportedFailure("asset-get", () => {
    refusal = { request: "asset-get", status: 404, error: "MISSING_ASSET" };
  });
  expect(result).toMatchObject({ exitCode: 1, output: { ok: false, error: {
    code: "MISSING_ASSET", retryable: false,
    message: expect.stringContaining("画像は、共同編集サーバーに保存されていません"),
    nextAction: expect.stringContaining("画像の送信を終えて"),
    details: { status: 404, request: "asset-get" },
  } } });
  expect(JSON.stringify(result)).not.toMatch(/削除されたか|共有範囲/u);
});

it("explains when an edit contains a formula the app cannot render", () => {
  expect(refusalMeaning("UNDRAWABLE_FORMULA", "approve")).toEqual({
    message: "編集後の教材に、共有サーバーで描画できない数式があります。",
    retryable: false,
    nextAction: "数式をアプリで表示できる形に直してから、編集を作り直してください。",
  });
});

it("gives every reason the server names a meaning of its own at every request, not the HTTP status's", () => {
  for (const code of REFUSAL_REASON_CODES) expect(KNOWN_REFUSALS, code).toContain(code);
  // The other codes it means are the server's own failed database calls, which the app reads too.
  for (const code of KNOWN_REFUSALS) expect(REFUSAL_ERROR_CODES.has(code), code).toBe(true);
  for (const code of KNOWN_REFUSALS) {
    for (const request of SERVER_REQUESTS) {
      const meaning = refusalMeaning(code, request);
      for (const status of [...REFUSAL_STATUSES, 410, 415]) {
        expect(meaning?.nextAction, `${code} at ${request} (${status})`).not.toBe(statusMeaning(status).nextAction);
        expect(meaning?.message, `${code} at ${request} (${status})`).not.toBe(statusMeaning(status).message);
      }
    }
  }
  expect(refusalMeaning("HTTP_409", "snapshot")).toBeUndefined();
});

it("checks the PDF output path, the material and Chromium before printing, with each failure's reason", async () => {
  const output = path.join(directory, "out.pdf");
  expect(await sigma("tools", "export_pdf")).toMatchObject({ output: { tool: { inputSchema: { required: ["fileId", "outputPath"] } } } });
  expect(await sigma("pdf", fileId)).toMatchObject({ exitCode: 1, output: { ok: false, error: { code: "INVALID_INPUT" } } });
  expect(await sigma("pdf", fileId, path.join(directory, "out.png"))).toMatchObject({
    exitCode: 1, output: { ok: false, error: { code: "INVALID_OUTPUT", retryable: false } },
  });
  expect(await sigma("pdf", fileId, path.join(directory, "missing", "out.pdf"))).toMatchObject({
    exitCode: 1, output: { ok: false, error: { code: "INVALID_OUTPUT" } },
  });
  expect(await sigma("pdf", "out-of-scope", output)).toMatchObject({ exitCode: 1, output: { ok: false, error: { code: "NOT_FOUND" } } });
  refusal = { request: "snapshot", status: 403, error: "AGENT_TOKEN_FORBIDDEN" };
  expect(await sigma("pdf", fileId, output)).toMatchObject({ exitCode: 1, output: { ok: false, error: {
    code: "AGENT_TOKEN_FORBIDDEN", retryable: false, details: { status: 403, request: "snapshot" },
  } } });
  refusal = undefined;
  vi.stubEnv("SIGMA_CHROMIUM", path.join(directory, "no-chromium"));
  expect(await sigma("pdf", fileId, output)).toMatchObject({ exitCode: 1, output: { ok: false, error: {
    code: "CHROMIUM_NOT_FOUND", retryable: false, nextAction: expect.stringContaining(CHROMIUM_INSTALL_COMMAND),
  } } });
  await expect(stat(output)).rejects.toMatchObject({ code: "ENOENT" });
});

describe("shared PDF revision confirmation", () => {
  const args = () => ["pdf", fileId, path.join(directory, "review.pdf")];
  const confirmation = (result: Awaited<ReturnType<typeof sigma>>) =>
    (result?.output as { error: { details: { confirmation: string } } }).error.details.confirmation;
  const blocked = (reason: string) => ({
    exitCode: 1, output: { ok: false, error: {
      code: "PDF_REVISION_CONFIRMATION_REQUIRED", retryable: false, nextAction: expect.stringContaining("--confirm-revision"),
      details: { fileId, reason, currentRevision: expect.any(Number), confirmation: expect.stringMatching(/^[1-9]\d*\.[a-f0-9]{32}$/u) },
    } },
  });
  beforeEach(() => vi.stubEnv("SIGMA_CHROMIUM", path.join(directory, "no-browser")));

  it.each([undefined, null, {}, { actorId: auth.userId }, { actorId: auth.userId, lastOtherSeq: -1 },
    { actorId: auth.userId, lastOtherSeq: "0" }, { actorId: auth.userId, lastOtherSeq: 1.5 }])(
    "requires confirmation when the server cannot prove attribution (%j)", async (marker) => {
      pdfRevision = marker;
      const result = await sigma(...args(), "--non-interactive", "--yes", "--force");
      expect(result).toMatchObject(blocked("history_unavailable"));
      const pin = confirmation(result);
      expect(pin.split(".")[0]).toBe(String(await readRevision()));
      expect(await sigma(...args(), "--confirm-revision", pin)).toMatchObject({
        exitCode: 1, output: { error: { code: "CHROMIUM_NOT_FOUND" } },
      });
      // Reading the material or passing the gate and failing to render is not a successful export.
      expect(await sigma(...args())).toMatchObject(blocked("history_unavailable"));
    },
  );

  it("requires a real version for every shared profile, MCP and PDF preview, but not for local output", async () => {
    pdfRevision = { actorId: auth.userId, lastOtherSeq: 0 };
    const outputPath = args()[2];
    await writeFile(outputPath, "preserve-me");
    for (const profile of ["teacher", "student", "answerBook"]) {
      expect(await sigma(...args(), "--output-profile", profile)).toMatchObject(blocked("other_account"));
    }
    expect(await sigma("tools", "export_pdf")).toMatchObject({ output: { tool: { inputSchema: { properties: {
      confirmRevision: { type: "string" }, outputProfile: { enum: ["teacher", "student", "answerBook"] },
    } } } } });
    expect(await sigma("call", "export_pdf", "--input", JSON.stringify({ fileId, outputPath }))).toMatchObject(blocked("other_account"));
    const draft = path.join(directory, "draft.json");
    expect(await sigma("call", "insert_content", "--input", edit(await readRevision()), "--dry-run", "--draft-out", draft))
      .toMatchObject({ output: { ok: true } });
    await expect(sigma("preview", draft, "--pdf", outputPath, "--allow-stale")).rejects.toMatchObject({
      code: "PDF_REVISION_CONFIRMATION_REQUIRED",
    });
    expect(await readFile(outputPath, "utf8")).toBe("preserve-me");
    expect(approvals).toHaveLength(0);
    const local = await sigma("local", "tools", "export_pdf");
    expect(local).toMatchObject({ output: { ok: true } });
    expect(JSON.stringify(local)).not.toContain("confirmRevision");
  });

  it("requires a new confirmation after a restore even if the document content is identical", async () => {
    pdfRevision = { actorId: auth.userId, lastOtherSeq: 0 };
    const old = confirmation(await sigma(...args()));
    const initial = document.project();
    document.destroy();
    document = new SharedDocument();
    document.initialize(initial, { sharedDocumentId: fileId, epoch: 2 });
    expect(await sigma(...args())).toMatchObject(blocked("epoch_changed"));
    expect(await sigma(...args(), "--confirm-revision", old)).toMatchObject({
      output: { error: { code: "PDF_REVISION_CHANGED", details: { epoch: 2 } } },
    });
  });

  it("does not reuse a confirmation across actors or state changes, even for a self-only snapshot", async () => {
    pdfRevision = undefined;
    const pin = confirmation(await sigma(...args()));
    status = { ...status, userId: "another-user" };
    expect(await sigma(...args(), "--confirm-revision", pin)).toMatchObject({
      output: { error: { code: "PDF_REVISION_CHANGED", details: { reason: "stale_confirmation" } } },
    });
    pdfRevision = { actorId: auth.userId, lastOtherSeq: null };
    expect(await sigma(...args())).toMatchObject({ output: { error: { code: "PDF_ACCOUNT_CHANGED" } } });
    status = { ...auth };
    for (const wrong of [pin, "*", "latest", String(await readRevision())]) {
      expect(await sigma(...args(), "--confirm-revision", wrong)).toMatchObject({
        exitCode: 1, output: { error: { code: "PDF_REVISION_CHANGED", retryable: false } },
      });
    }
    expect(await sigma(...args(), "--confirm-revision", pin, "--confirm-revision", pin)).toMatchObject({
      exitCode: 1, output: { error: { code: "INVALID_INPUT" } },
    });
    expect(await sigma(...args())).toMatchObject({ output: { error: { code: "CHROMIUM_NOT_FOUND" } } });
  });
});

it("preserves a saved secret's permissions and prefers SIGMA_AGENT_TOKEN", async () => {
  const other = "muse-surrogate/" + "a".repeat(150) + "+=";
  await saveAgentToken(other);
  const file = path.join(directory, "config", "sigma", "agent-token");
  expect((await stat(file)).mode & 0o777).toBe(0o600);
  expect(await loadAgentToken()).toBe(token);
  vi.stubEnv("SIGMA_AGENT_TOKEN", undefined);
  expect(await loadAgentToken()).toBe(other);
  acceptedToken = other;
  expect(await sigma("status")).toMatchObject({ output: { ok: true, tokenId: auth.tokenId } });
  expect(receivedAuthorizations).toEqual([`Bearer ${other}`]);
});

it("passes the surrogate verbatim in the authorization header and redacts an echoed value before JSON output", async () => {
  acceptedToken = 'muse/"surrogate\\value+=$';
  vi.stubEnv("SIGMA_AGENT_TOKEN", acceptedToken);
  status = { ...auth, label: `Reflected ${acceptedToken}` };
  let redact = redactAgentSecrets;
  const result = await runSigma(["status"], (redactor) => { redact = redactor; });
  expect(receivedAuthorizations).toEqual([`Bearer ${acceptedToken}`]);
  const output = stringifyAgentOutput(result?.output, redact);
  expect(JSON.parse(output)).toMatchObject({ ok: true, tokenId: auth.tokenId, label: "Reflected [SIGMA_AGENT_TOKEN]" });
  expect(output).not.toContain(JSON.stringify(acceptedToken).slice(1, -1));
});

it("rejects empty input and reports an unusable HTTP header without disclosing the credential", async () => {
  vi.stubEnv("SIGMA_AGENT_TOKEN", "");
  await expect(sigma("status")).rejects.toMatchObject({ code: "AGENT_TOKEN_REQUIRED" });
  vi.stubEnv("SIGMA_AGENT_TOKEN", "private-fixture\ninjected-header");
  await expect(sigma("status")).rejects.toMatchObject({
    code: "AGENT_TOKEN_INVALID", message: "エージェント用トークンを HTTP ヘッダーとして送信できません。",
  });
  expect(receivedAuthorizations).toEqual([]);
});

it("keeps read-only tokens in a read-only tool catalog", async () => {
  status = { ...auth, access: "read" };
  expect(await sigma("read", fileId)).toMatchObject({ output: { ok: true } });
  expect(await sigma("tools", "insert_content")).toMatchObject({ output: { ok: false } });
  expect(approvals).toHaveLength(0);
});

it("keeps the apparatus group and both liquids through shared approval", async () => {
  const result = await sigma("call", "insert_apparatus", "--input", JSON.stringify({
    fileId, expectedRevision: await readRevision(), targetId: "p_fixture", name: "titration",
  }));
  expect(result).toMatchObject({ output: { ok: true } });
  expect(approvals).toHaveLength(1);
  const shapes = parseSigmaDocument(document.project()).pageLayout!.overlay!.overlaySnapshot!.shapes;
  expect(shapes.filter(s => !s.parentId)).toMatchObject([{ type: "group", props: { name: expect.stringMatching(/^(中和滴定|Neutralization titration)$/u) } }]);
  expect(shapes.filter(s => s.type === "line" && s.props.fillPattern)).toHaveLength(2);
  status = { ...auth, access: "read" };
  expect(await sigma("tools", "insert_apparatus")).toMatchObject({ output: { ok: false } });
  expect(await sigma("tools", "search_apparatus")).toMatchObject({ output: { ok: true } });
});

it("inserts and updates charged Lewis diagrams through shared approvals", async () => {
  const call = (name: string, args: object) => sigma("call", name, "--input", JSON.stringify({ fileId, ...args }));
  const expectedRevision = await readRevision();
  expect(await call("insert_chemical_structure", { expectedRevision, targetId: "p_fixture", templateId: "ammoniumDots" }))
    .toMatchObject({ output: { ok: true } });
  const saved = () => parseSigmaDocument(document.project()).pageLayout!.overlay!.overlaySnapshot!.shapes;
  const [{ id: shapeId }] = saved();
  const electrons = { top: 2, bottom: 2, left: 2, right: 2 };
  const ion = (charge: number) => ({ brackets: [{ charge }], nodes: expect.arrayContaining([expect.objectContaining({ electrons })]) });
  expect(saved()).toMatchObject([{ type: "chemicalStructureShape", props: { spec: ion(1) } }]);
  const update = { shapeId, expectedRevision, templateId: "hydroxideDots" };
  expect(await call("update_chemical_structure", update)).toMatchObject({ output: { ok: false } });
  expect(approvals).toHaveLength(1);
  expect(await call("update_chemical_structure", { ...update, expectedRevision: await readRevision() }))
    .toMatchObject({ output: { ok: true } });
  expect(approvals).toHaveLength(2);
  expect(saved()).toMatchObject([{ id: shapeId, props: { spec: ion(-1) } }]);
  status = { ...auth, access: "read" };
  expect(await call("get_chemical_structure", { shapeId })).toMatchObject({ output: { data: { spec: ion(-1) } } });
  expect(await sigma("tools", "update_chemical_structure")).toMatchObject({ output: { ok: false } });
});

it("stops a write token when the shared document is only viewable", async () => {
  role = "viewer";
  const input = edit(await readRevision());
  expect(await sigma("call", "insert_content", "--input", input)).toMatchObject({
    output: { ok: false, error: { code: "PERMISSION_DENIED" } },
  });
  expect(approvals).toHaveLength(0);
});

it("executes the VM skill's existing-material examples against the fake service", async () => {
  // The quick start also includes installation, login and new files. Run it in the isolated creation tests.
  const body = (await readSkill()).split("## 手元の .sigma")[1];
  // Fake print assets and Chromium executable so `doctor` passes in unit tests; real PDF rendering is tested in tests/cli/sigma-pdf.spec.ts.
  const fakePrintDir = path.join(directory, "fake-print-out");
  await mkdir(path.join(fakePrintDir, "_next", "static", "css"), { recursive: true });
  await mkdir(path.join(fakePrintDir, "_next", "static", "media"), { recursive: true });
  await writeFile(path.join(fakePrintDir, "print.html"), "<!doctype html><title>print</title>");
  await writeFile(path.join(fakePrintDir, "_next", "static", "css", "app.css"), '@font-face{font-family:"M PLUS 1p"}@font-face{font-family:"Noto Serif JP"}@font-face{font-family:"STIX Two Math"}@font-face{font-family:"KaTeX_Main"}');
  await writeFile(path.join(fakePrintDir, "_next", "static", "media", "font.woff2"), Buffer.from("wOF2"));
  const fakeChromium = path.join(directory, "fake-chromium");
  await writeFile(fakeChromium, "#!/bin/sh\nexit 0\n");
  await chmod(fakeChromium, 0o755);
  vi.stubEnv("SIGMA_CLI_PRINT_DIR", fakePrintDir);
  vi.stubEnv("SIGMA_CHROMIUM", fakeChromium);

  const all = [...body.matchAll(/`node sigma\.cjs ([^`]+)`/g)];
  expect(all.map((example) => example[1])).toContain("pdf <fileId> 教材.pdf");
  expect(all.map((example) => example[1])).toContain("skill list");
  expect(all.map((example) => example[1])).toContain("doctor");
  const examples = all.filter((example) => !example[1].startsWith("pdf "));
  expect(examples.map((example) => example[1])).toContain("call read_local_document --input-file input.json");
  const input = path.join(directory, "input.json");
  await writeFile(input, JSON.stringify({ fileId }));
  for (const [, example] of examples) {
    const args = example.match(/"[^"]*"|[^ ]+/g)!.map((token) =>
      token === "<fileId>" ? fileId : token === "input.json" ? input : token.replace(/^"|"$/g, ""));
    expect(await sigma(...args), example).toMatchObject({ output: { ok: true } });
  }
});

it("exports the VM skill without overwriting an existing skill", async () => {
  const destination = path.join(directory, "sigma");
  const file = path.join(destination, "SKILL.md");
  const body = await readSkill();
  expect(await runSigma(["skill", "print"])).toEqual({ output: body });
  expect(await runSigma(["skill", "export", destination])).toMatchObject({ output: { ok: true, file } });
  expect(await readFile(file, "utf8")).toBe(body);
  await expect(runSigma(["skill", "export", destination])).rejects.toMatchObject({ code: "EEXIST" });
});

it("discovers and shows bundled official skills offline without a token", async () => {
  vi.stubEnv("SIGMA_AGENT_TOKEN", undefined);
  const listed = await runSigma(["skill", "list"]);
  expect(listed).toMatchObject({
    output: {
      ok: true,
      skills: expect.arrayContaining([
        expect.objectContaining({ id: "sigma", name: "sigma", source: "bundled" }),
        expect.objectContaining({ id: "official-hs-math-answers", name: "sigma-hs-math-answers", source: "bundled" }),
        expect.objectContaining({ id: "official-table", name: "sigma-table-editing", source: "bundled" }),
        expect.objectContaining({ id: "official-graph", name: "sigma-graph-editing", source: "bundled" }),
        expect.objectContaining({ id: "official-svg-figure", name: "sigma-svg-figure", source: "bundled" }),
        expect.objectContaining({ id: "official-page-layout", name: "sigma-page-layout", source: "bundled" }),
      ]),
    },
  });

  const shownRaw = await runSigma(["skill", "show", "sigma-table-editing"]);
  expect(typeof shownRaw?.output).toBe("string");
  expect(shownRaw?.output as string).toContain("insert_table");

  const shownById = await runSigma(["skill", "show", "official-table", "--json"]);
  expect(shownById).toMatchObject({
    output: {
      ok: true,
      skill: { id: "official-table", name: "sigma-table-editing", source: "bundled", content: shownRaw?.output },
    },
  });

  expect(await runSigma(["skill", "show", "nonexistent-skill"])).toMatchObject({
    exitCode: 1,
    output: {
      ok: false,
      error: { code: "NOT_FOUND", retryable: false, nextAction: expect.stringContaining("skill list") },
    },
  });

  const exportDir = path.join(directory, "exported-skills");
  const exportedOne = await runSigma(["skill", "export", exportDir, "--skill", "sigma-graph-editing"]);
  expect(exportedOne).toMatchObject({
    output: { ok: true, skill: { name: "sigma-graph-editing" }, file: path.join(exportDir, "sigma-graph-editing", "SKILL.md") },
  });
  expect(await readFile(path.join(exportDir, "sigma-graph-editing", "SKILL.md"), "utf8")).toContain("insert_graph");

  const exportAllDir = path.join(directory, "all-skills");
  const exportedAll = await runSigma(["skill", "export", exportAllDir, "--all"]);
  expect(exportedAll).toMatchObject({ output: { ok: true, files: expect.any(Array) } });
  const files = (exportedAll?.output as { files: Array<{ name: string }> }).files;
  expect(files.map((item) => item.name)).toEqual(expect.arrayContaining(["sigma", "sigma-hs-math-answers", "sigma-table-editing"]));
});

it("gives structured help and consistent error JSON with nextAction for bad flags and commands", async () => {
  expect(await runSigma(["--help"])).toMatchObject({
    output: { ok: true, commands: expect.any(Array), preflightProfiles: expect.objectContaining({ "juku-math": expect.any(String) }), env: expect.any(Object) },
  });
  expect(await runSigma(["help", "preflight"])).toMatchObject({
    output: { ok: true, command: "preflight", usage: expect.stringContaining("preflight"), examples: expect.any(Array) },
  });
  expect(await runSigma(["preview", "--help"])).toMatchObject({
    output: { ok: true, command: "preview", usage: expect.stringContaining("preview") },
  });
  expect(await runSigma(["--unknown-flag"])).toMatchObject({
    exitCode: 1,
    output: { ok: false, error: { code: "INVALID_INPUT", retryable: false, nextAction: expect.stringContaining("--help") } },
  });
  expect(await runSigma(["bogus"])).toMatchObject({
    exitCode: 1,
    output: { ok: false, error: { code: "INVALID_INPUT", retryable: false, nextAction: expect.stringContaining("--help") } },
  });
  expect(await runSigma(["help", "unknown-cmd"])).toMatchObject({
    exitCode: 1,
    output: { ok: false, error: { code: "NOT_FOUND", retryable: false, nextAction: expect.stringContaining("--help") } },
  });
  expect(await runSigma(["help", "setup-chromium"])).toMatchObject({
    output: { ok: true, command: "setup-chromium", usage: expect.stringContaining("--with-deps") },
  });
  expect(await runSigma(["setup-chromium", "--with-deps", "--without-deps"])).toMatchObject({
    exitCode: 1,
    output: { ok: false, error: { code: "INVALID_INPUT", retryable: false } },
  });
  expect(isMcpCommand(["mcp"])).toBe(true);
  expect(isMcpCommand(["--workspace", "workspace-fixture", "mcp"])).toBe(true);
  expect(isMcpCommand(["--document", fileId, "--profile", directory, "mcp"])).toBe(true);
  expect(isMcpCommand(["search", "mcp"])).toBe(false);
});

it("runs doctor and preflight non-interactively, separating bundled/unverified/reported_read skills and checking permissions, Chromium, and fonts", async () => {
  const fakePrintDir = path.join(directory, "print-out");
  await mkdir(path.join(fakePrintDir, "_next", "static", "css"), { recursive: true });
  await mkdir(path.join(fakePrintDir, "_next", "static", "media"), { recursive: true });
  await writeFile(path.join(fakePrintDir, "print.html"), "<!doctype html><title>print</title>");
  await writeFile(path.join(fakePrintDir, "_next", "static", "css", "app.css"), '@font-face{font-family:"M PLUS 1p"}@font-face{font-family:"Noto Serif JP"}@font-face{font-family:"STIX Two Math"}@font-face{font-family:"KaTeX_Main"}');
  await writeFile(path.join(fakePrintDir, "_next", "static", "media", "font.woff2"), Buffer.from("wOF2"));
  const fakeChromium = path.join(directory, "fake-chromium");
  await writeFile(fakeChromium, "#!/bin/sh\nexit 0\n");
  await chmod(fakeChromium, 0o755);

  // Missing Chromium is detected clearly by doctor and preflight.
  vi.stubEnv("SIGMA_CLI_PRINT_DIR", fakePrintDir);
  vi.stubEnv("SIGMA_CHROMIUM", path.join(directory, "missing-chromium"));
  const badDoctor = await runSigma(["doctor"]);
  expect(badDoctor).toMatchObject({
    exitCode: 1,
    output: {
      ok: false,
      chromium: { available: false, errorCode: "CHROMIUM_NOT_FOUND" },
      error: { code: "CHROMIUM_NOT_FOUND", nextAction: expect.stringContaining("setup-chromium") },
    },
  });
  expect(JSON.stringify(badDoctor)).not.toContain(token);

  // Healthy doctor with fake Chromium and bundled fonts.
  vi.stubEnv("SIGMA_CHROMIUM", fakeChromium);
  const goodDoctor = await runSigma(["doctor"]);
  expect(goodDoctor).toMatchObject({
    exitCode: 0,
    output: {
      ok: true,
      chromium: { available: true, executable: fakeChromium, source: "env" },
      pdfAssets: { available: true, fonts: { japaneseBundled: true, mathBundled: true } },
    },
  });
  expect(JSON.stringify(goodDoctor)).not.toContain(token);

  // Issue #616 exact syntax: `preflight --profile juku-math --json --non-interactive`
  // Without --document, auth reports writeCheckScope: "token_only" and warns to pass --document for per-document write checks.
  const preflightUnverified = await runSigma(["preflight", "--state-dir", directory, "--profile", "juku-math", "--json", "--non-interactive"]);
  expect(preflightUnverified).toMatchObject({
    exitCode: 0,
    output: {
      ok: true,
      profile: "juku-math",
      nonInteractive: true,
      checks: {
        skills: {
          ok: true,
          missingRequired: [],
          unverifiedRequired: expect.arrayContaining(["sigma-hs-math-answers", "sigma-table-editing", "sigma-graph-editing"]),
          items: expect.arrayContaining([
            expect.objectContaining({ name: "sigma-hs-math-answers", discovered: true, selected: true, readStatus: "unverified", source: "bundled" }),
            expect.objectContaining({ name: "juku-layout-rules", required: false, discovered: false, source: "missing" }),
          ]),
        },
        pdfRenderer: { ok: true, japaneseFontsReady: true, mathFontsReady: true },
        auth: { ok: true, canWrite: true, tokenCanWrite: true, writeCheckScope: "token_only", note: expect.stringContaining("--document"), accessibleDocumentCount: 1 },
      },
      warnings: expect.arrayContaining([
        expect.stringContaining("juku-layout-rules"),
        expect.stringContaining("--document"),
      ]),
    },
  });
  expect(JSON.stringify(preflightUnverified)).not.toContain(token);

  // Strict read check fails with SKILL_REQUIRED until caller reports reading required skills.
  const strictFail = await runSigma(["preflight", "--state-dir", directory, "--profile", "juku-math", "--strict-skills-read", "--json", "--non-interactive"]);
  expect(strictFail).toMatchObject({
    exitCode: 1,
    output: { ok: false, error: { code: "SKILL_REQUIRED", details: { missingSkills: expect.any(Array) } } },
  });

  // Providing workspace skill via --skill-dir, target --document, and reporting read skills clears all warnings and satisfies strict mode.
  const workspaceSkillDir = path.join(directory, "ws-skills", "juku-layout-rules");
  await mkdir(workspaceSkillDir, { recursive: true });
  await writeFile(path.join(workspaceSkillDir, "SKILL.md"), "---\nname: juku-layout-rules\ndescription: 塾のB5組版ルール\n---\n# ルール\n");
  const requiredList = "sigma,sigma-hs-math-answers,sigma-problem-authoring,sigma-table-editing,sigma-graph-editing,sigma-page-layout,sigma-svg-figure";
  const strictPass = await runSigma([
    "preflight", "--state-dir", directory, "--profile", "juku-math", "--document", fileId,
    "--skill-dir", path.join(directory, "ws-skills"),
    "--skills-read", requiredList,
    "--strict-skills-read", "--json", "--non-interactive",
  ]);
  expect(strictPass).toMatchObject({
    exitCode: 0,
    output: {
      ok: true,
      warnings: [],
      checks: {
        skills: {
          ok: true,
          unverifiedRequired: [],
          items: expect.arrayContaining([
            expect.objectContaining({ name: "sigma-hs-math-answers", readStatus: "reported_read" }),
            expect.objectContaining({ name: "juku-layout-rules", source: "workspace", discovered: true }),
          ]),
        },
        auth: {
          ok: true,
          canWrite: true,
          tokenCanWrite: true,
          writeCheckScope: "document",
          documentAccess: { fileId, found: true, role: "editor", canRead: true, canEdit: true, revision: expect.any(Number) },
        },
      },
    },
  });

  // Write token on a viewer-only shared document fails preflight --document with PERMISSION_DENIED (matching call --dry-run).
  role = "viewer";
  const viewerDocFail = await runSigma([
    "preflight", "--state-dir", directory, "--profile", "juku-math", "--document", fileId, "--json", "--non-interactive",
  ]);
  expect(viewerDocFail).toMatchObject({
    exitCode: 1,
    output: {
      ok: false,
      error: { code: "PERMISSION_DENIED" },
      checks: {
        auth: {
          ok: false,
          tokenCanWrite: true,
          writeCheckScope: "document",
          canWrite: false,
          documentAccess: { fileId, role: "viewer", canEdit: false },
        },
      },
    },
  });
  // Out-of-scope --document fails with NOT_FOUND.
  const outOfScopeDoc = await runSigma([
    "preflight", "--state-dir", directory, "--profile", "juku-math", "--document", "out-of-scope", "--json", "--non-interactive",
  ]);
  expect(outOfScopeDoc).toMatchObject({
    exitCode: 1,
    output: { ok: false, error: { code: "NOT_FOUND" } },
  });
  role = "editor";

  // Missing custom required skill fails with SKILL_REQUIRED before writing.
  const missingCustom = await runSigma([
    "preflight", "--state-dir", directory, "--profile", "juku-math",
    "--require-skill", "missing-juku-skill", "--json", "--non-interactive",
  ]);
  expect(missingCustom).toMatchObject({
    exitCode: 1,
    output: { ok: false, error: { code: "SKILL_REQUIRED", message: expect.stringContaining("missing-juku-skill") } },
  });

  // Read-only token fails write profile with PERMISSION_DENIED, succeeds on read-only profile.
  status = { ...auth, access: "read" };
  expect(await runSigma(["preflight", "--state-dir", directory, "--profile", "juku-math", "--json", "--non-interactive"])).toMatchObject({
    exitCode: 1,
    output: { ok: false, error: { code: "PERMISSION_DENIED" } },
  });
  expect(await runSigma(["preflight", "--state-dir", directory, "--profile", "read-only", "--json", "--non-interactive"])).toMatchObject({
    exitCode: 0,
    output: { ok: true, profile: "read-only" },
  });
});

it("saves a dry-run draft without changing the shared revision and enforces revision checks in preview", async () => {
  const before = await readRevision();
  const draftFile = path.join(directory, "draft.json");

  // --draft-out without --dry-run is rejected cleanly.
  expect(await sigma("call", "insert_content", "--input", edit(before), "--draft-out", draftFile)).toMatchObject({
    exitCode: 1,
    output: { ok: false, error: { code: "INVALID_INPUT", nextAction: expect.stringContaining("--dry-run") } },
  });

  // Dry-run saves draft file without mutating shared document.
  const dry = await sigma("call", "insert_content", "--input", edit(before, "プレビュー用の段落"), "--dry-run", "--draft-out", draftFile);
  expect(dry).toMatchObject({
    output: { ok: true, draftFile, data: { proposalCreated: false, draft: { operations: expect.any(Array) } } },
  });
  expect(approvals).toHaveLength(0);
  expect(await readRevision()).toBe(before);
  const saved = JSON.parse(await readFile(draftFile, "utf8")) as { format: string; fileId: string; baseRevision: number; tool: string };
  expect(saved).toMatchObject({ format: "sigma-cli-draft/v1", fileId, baseRevision: before, tool: "insert_content" });

  // Preview without --pdf or --png-dir fails with INVALID_INPUT.
  expect(await sigma("preview", draftFile)).toMatchObject({
    exitCode: 1,
    output: { ok: false, error: { code: "INVALID_INPUT" } },
  });

  // Preview detects remote revision drift before rendering.
  const remoteBefore = document.project();
  const parsedBefore = parseSigmaDocument(remoteBefore);
  document.change(remoteBefore, JSON.parse(JSON.stringify({
    ...parsedBefore,
    content: [...parsedBefore.content, paragraph("p_other", "別ユーザーの編集")],
  })) as ObjectValue);
  await expect(sigma("preview", draftFile, "--pdf", path.join(directory, "preview.pdf"))).rejects.toMatchObject({
    code: "REVISION_MISMATCH",
  });
  expect(approvals).toHaveLength(0);

  // Invalid draft JSON fails with INVALID_DRAFT.
  const badDraft = path.join(directory, "bad-draft.json");
  await writeFile(badDraft, '{"not":"a draft"}');
  await expect(sigma("preview", badDraft, "--pdf", path.join(directory, "preview.pdf"))).rejects.toMatchObject({
    code: "INVALID_DRAFT",
  });
});

/**
 * 配布する `sigma.cjs` と同じ設定 (`scripts/build-sigma-cli.mjs`) で束ねた CLI を別プロセスで動かし、
 * 書き込みの TeX 検査を確かめる。上のテストは vitest が解決した本物の MathLive を使うので、束ねるときに
 * MathLive を別物へ差し替えると (以前は空の検査を返すスタブに差し替えていた)、配布物だけ検査が外れても見えない。
 */
describe("the bundled sigma.cjs", () => {
  const desktopRoot = path.resolve(__dirname, "..");
  let bundleDirectory: string;
  let bundle: string;

  beforeAll(async () => {
    // external の依存 (@napi-rs/canvas・pdfjs-dist) と台帳のネイティブモジュールを同じ node_modules から読ませる。
    const tmp = path.join(desktopRoot, "tmp");
    await mkdir(tmp, { recursive: true });
    bundleDirectory = await mkdtemp(path.join(tmp, "sigma-cli-bundle-test-"));
    bundle = path.join(bundleDirectory, "sigma.cjs");
    const { sigmaCliBuildOptions } = (await import(
      /* @vite-ignore */ pathToFileURL(path.join(desktopRoot, "scripts/build-sigma-cli.mjs")).href
    )) as { sigmaCliBuildOptions: () => Promise<BuildOptions> };
    await build({ ...(await sigmaCliBuildOptions()), outfile: bundle, logLevel: "silent" });
  }, 120_000);

  afterAll(async () => {
    if (bundleDirectory) await rm(bundleDirectory, { recursive: true, force: true });
  });

  /** 失敗の終了コードでも、標準出力の JSON を返す。接続先・トークンは上の fixture の環境変数を渡す。 */
  const runBundle = (...args: string[]) => new Promise<{ ok: boolean; [key: string]: unknown }>((resolve, reject) => {
    execFile(process.execPath, [bundle, "--profile", directory, ...args], { env: process.env }, (error, stdout, stderr) => {
      try {
        resolve(JSON.parse(stdout) as { ok: boolean });
      } catch {
        reject(error ?? new Error(`sigma.cjs printed no JSON: ${stdout}${stderr}`));
      }
    });
  });

  /**
   * AI が新しく書いた式の ID。新しく作るものの ID はアプリが付け、AI が書いた ID は使わない (MISS R29) ので、
   * 検査の文言は、アプリが付けた ID で式を指す。
   */
  const APP_FORMULA_ID = /m_inline_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/;

  async function mapConcurrent<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
    const results = new Array<R>(items.length);
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const index = next++;
        results[index] = await fn(items[index]!);
      }
    }));
    return results;
  }

  it("refuses TeX the screen cannot draw and previews ordinary formulas", async () => {
    const expectedRevision = await readRevision();
    const insert = (tex: string) => runBundle("call", "insert_content", "--dry-run", "--input", JSON.stringify({
      fileId, expectedRevision, targetId: "END_OF_DOCUMENT",
      content: { format: "blocks", blocks: [{ type: "paragraph", id: "ai_p_1", runs: ["式 ", { type: "math", id: "ai_m_1", tex }] }] },
    }));
    const undrawableNames = ["\\tag", "\\newcommand", "独自マクロ", "\\begin{tabular}"] as const;
    const undrawableResults = await mapConcurrent(undrawableNames, 2, (name) => insert(UNDRAWABLE_TEX[name]!));
    for (const [index, name] of undrawableNames.entries()) {
      const result = undrawableResults[index]!;
      expect(result.ok, `${name}: ${JSON.stringify(result)}`).toBe(false);
      expect(JSON.stringify(result), name).toMatch(APP_FORMULA_ID);
    }
    const drawableSlice = DRAWABLE_TEX.slice(0, 2);
    const drawableResults = await mapConcurrent(drawableSlice, 2, (tex) => insert(tex));
    for (const [index, tex] of drawableSlice.entries()) {
      expect(drawableResults[index], tex).toMatchObject({ ok: true, data: { proposalCreated: false } });
    }
    expect(approvals).toHaveLength(0);
  }, 120_000);

  it("recognizes a server that runs the files it was built from, and only that one", async () => {
    vi.stubEnv("SIGMA_COLLABORATION_REVISION", undefined);
    const names = ["electron/proposals/freshness.ts", "src/features/collaboration/model/shared-document.ts", "src/lib/sigma-doc-schema.ts"];
    const hashes = execFileSync("git", ["hash-object", "--", ...names], { cwd: desktopRoot, encoding: "utf8" }).trim().split("\n");
    const files = Object.fromEntries(names.map((name, index) => [name, hashes[index]]));
    replyContract = (response) => json(response, { files });
    expect(await runBundle("check-server")).toMatchObject({ ok: true, protocol: 1, contract: { compatible: true, files: 3, updatedFiles: 0 } });
    expect(await runBundle("status")).toMatchObject({ ok: true });
    replyContract = (response) => json(response, { files: { ...files, "src/lib/sigma-doc-schema.ts": "0".repeat(40) } });
    expect(await runBundle("status")).toMatchObject({ ok: false, error: {
      code: "SERVER_CONTRACT_MISMATCH", details: { differingFiles: ["src/lib/sigma-doc-schema.ts"] },
    } });
  }, 120_000);

  const EXISTING = String.raw`x=1\tag{1}`;
  const formulaParagraph = (id: string, mathId: string, tex: string) => ({
    id, type: "paragraph", children: [{ type: "text", text: "式 " }, { type: "mathInline", id: mathId, tex, display: "inline" }],
  });
  /** 共有文書を人が先に書き換えたことにする (表を置く・描けない式がすでにある、など)。 */
  function seedShared(change: (current: SigmaDocument) => SigmaDocument): void {
    const before = document.project();
    document.change(before, JSON.parse(JSON.stringify(change(parseSigmaDocument(before)))) as ObjectValue);
  }
  const callDryRun = async (tool: string, input: Record<string, unknown>) => runBundle("call", tool, "--dry-run", "--input", JSON.stringify({
    fileId, expectedRevision: await readRevision(), ...input,
  }));

  it("refuses an undrawable formula update_table writes into a table cell", async () => {
    // Reviewer の再現 1: insert_table は断るのに、update_table の cellPatches は承認・保存まで通っていた。
    // 表の ID はアプリが付ける (MISS R29)。入れた結果が返す ID で指す。
    let tableId = "";
    seedShared((current) => {
      const session = createSigmaDocAgentSession({ document: current, selectedId: "p_fixture" });
      const seeded = executeSigmaDocAgentDraftTool(session, "draft_insert_table", { targetId: "p_fixture", cells: [["a", "b"], ["1", "2"]] });
      if (!seeded.ok) throw new Error(seeded.message);
      tableId = seeded.changedIds[0]!;
      return session.draftDocument;
    });
    const patch = (tex: string) => callDryRun("update_table", { shapeId: tableId, cellPatches: [{ row: 0, col: 0, content: { tex } }] });
    expect(await patch("x^2")).toMatchObject({ ok: true, data: { proposalCreated: false } });
    const refused = await patch(EXISTING);
    expect(refused.ok, JSON.stringify(refused)).toBe(false);
    expect(JSON.stringify(refused)).toContain("\\\\tag");
    expect(approvals).toHaveLength(0);
  }, 120_000);

  it("passes a write that keeps an existing undrawable formula and edits the text around it", async () => {
    seedShared((current) => ({ ...current, content: [...current.content, formulaParagraph("p_old", "m_old", EXISTING)] }) as SigmaDocument);
    const aroundIt = await callDryRun("edit_text", { edit: { action: "update", blockId: "p_old", runs: ["直した文 ", { type: "math", id: "m_old", tex: EXISTING }] } });
    expect(aroundIt, JSON.stringify(aroundIt)).toMatchObject({ ok: true, data: { proposalCreated: false } });
  }, 120_000);

  it("refuses a write that copies an existing undrawable formula into another paragraph", async () => {
    // Reviewer の再現 2: 前からある描けない式を写すと、写しも「前からある式」に数えられて通っていた。
    seedShared((current) => ({ ...current, content: [...current.content, formulaParagraph("p_old", "m_old", EXISTING)] }) as SigmaDocument);
    const copied = await callDryRun("insert_content", {
      targetId: "p_fixture",
      content: { format: "blocks", blocks: [{ type: "paragraph", id: "ai_p_copy", runs: ["式 ", { type: "math", id: "ai_m_copy", tex: EXISTING }] }] },
    });
    expect(copied.ok, JSON.stringify(copied)).toBe(false);
    expect(JSON.stringify(copied)).toMatch(APP_FORMULA_ID);
    expect(approvals).toHaveLength(0);
  }, 120_000);

  it("runs standalone outside node_modules for official skills, writes, error JSON, and clean MCP stderr", async () => {
    const isolated = await mkdtemp(path.join(os.tmpdir(), "sigma-cli-standalone-"));
    try {
      const standalone = path.join(isolated, "sigma.cjs");
      await copyFile(bundle, standalone);

      const execStandalone = (args: string[], envOverrides: Record<string, string | undefined> = {}) =>
        new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
          const env = { ...process.env, ...envOverrides };
          for (const [k, v] of Object.entries(envOverrides)) {
            if (v === undefined) delete env[k];
          }
          execFile(process.execPath, [standalone, ...args], { env }, (error, stdout, stderr) => {
            resolve({ code: typeof error?.code === "number" ? error.code : 0, stdout, stderr });
          });
        });

      // Offline official skill discovery, invalid flag, and MCP stderr checks are stateless; run with bounded concurrency.
      const mcpArgCases = [["mcp"], ["--workspace", "workspace-fixture", "mcp"], ["--profile", directory, "--workspace", "w", "mcp"]];
      const [skillList, skillShow, badFlag, ...mcpFails] = await mapConcurrent(
        [
          () => execStandalone(["skill", "list"], { SIGMA_AGENT_TOKEN: undefined }),
          () => execStandalone(["skill", "show", "sigma-table-editing"], { SIGMA_AGENT_TOKEN: undefined }),
          () => execStandalone(["--no-such-flag"]),
          ...mcpArgCases.map((mcpArgs) => () => execStandalone(mcpArgs, { SIGMA_AGENT_TOKEN: "" })),
        ],
        2,
        (run) => run(),
      );
      expect(skillList!.code).toBe(0);
      expect(JSON.parse(skillList!.stdout)).toMatchObject({
        ok: true,
        skills: expect.arrayContaining([expect.objectContaining({ name: "sigma-hs-math-answers" })]),
      });

      expect(skillShow!.code).toBe(0);
      expect(skillShow!.stdout).toContain("insert_table");

      expect(badFlag!.code).toBe(1);
      expect(JSON.parse(badFlag!.stdout)).toMatchObject({
        ok: false,
        error: { code: "INVALID_INPUT", retryable: false, nextAction: expect.stringContaining("--help") },
      });

      for (const [index, mcpArgs] of mcpArgCases.entries()) {
        const mcpFail = mcpFails[index]!;
        expect(mcpFail.code, mcpArgs.join(" ")).toBe(1);
        expect(mcpFail.stdout, mcpArgs.join(" ")).toBe("");
        expect(JSON.parse(mcpFail.stderr), mcpArgs.join(" ")).toMatchObject({
          ok: false,
          error: { code: "AGENT_TOKEN_REQUIRED", nextAction: expect.any(String) },
        });
      }

      // Real write from standalone sigma.cjs outside node_modules verifies bundled native lock addon on both macOS and Linux.
      const before = await readRevision();
      const writeResult = await execStandalone([
        "--profile", directory, "call", "insert_content", "--input", edit(before, "スタンドアロン書き込み"),
      ]);
      expect(writeResult.code, `${writeResult.stdout}\n${writeResult.stderr}`).toBe(0);
      expect(JSON.parse(writeResult.stdout)).toMatchObject({ ok: true, data: { operationId: expect.any(String) } });
      expect(JSON.stringify(await sigma("read", fileId, "--full"))).toContain("スタンドアロン書き込み");
    } finally {
      await rm(isolated, { recursive: true, force: true });
    }
  }, 120_000);

  it("keeps mirror and proxy credentials out of setup-chromium's log and failure JSON", async () => {
    const work = await mkdtemp(path.join(os.tmpdir(), "sigma-cli-mirror-"));
    try {
      const fakeBin = path.join(work, "bin");
      const empty = path.join(work, "empty");
      const envDump = path.join(work, "npx-env.txt");
      await mkdir(fakeBin, { recursive: true });
      const mirror = "https://mirror-user:mirror-pass@mirror.example/cft";
      const proxy = "http://proxy-user:proxy-p@ss@proxy.example:8080";
      const zip = `${mirror}/builds/cft/148.0.7778.5/linux64/chrome-headless-shell-linux64.zip`;
      // Playwright prints the URL it failed on, credentials included (playwright-core `oopDownloadBrowserMain`).
      await writeFile(path.join(fakeBin, "npx"), [
        "#!/bin/sh",
        `/usr/bin/env > ${JSON.stringify(envDump)}`,
        `echo "Downloading Chrome Headless Shell from ${zip}"`,
        `echo "using proxy ${proxy}" >&2`,
        `echo "Error: Download failed: server returned code 404 body 'Not Found'. URL: ${zip}" >&2`,
        "exit 1",
      ].join("\n") + "\n");
      await chmod(path.join(fakeBin, "npx"), 0o755);
      const run = (args: string[]) => new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
        execFile(process.execPath, [bundle, ...args], {
          env: {
            NODE_ENV: "test", PATH: fakeBin, HOME: empty, XDG_CACHE_HOME: empty, PLAYWRIGHT_BROWSERS_PATH: empty, PUPPETEER_CACHE_DIR: empty,
            SIGMA_CHROMIUM_DISABLE_SYSTEM_SEARCH: "1", PLAYWRIGHT_CHROMIUM_DOWNLOAD_HOST: mirror, HTTPS_PROXY: proxy,
          },
        }, (error, stdout, stderr) => resolve({ code: typeof error?.code === "number" ? error.code : 0, stdout, stderr }));
      });

      const [setup, unknown] = await Promise.all([run(["setup-chromium"]), run(["help", proxy])]);
      expect(setup.code).toBe(1);
      expect(JSON.parse(setup.stdout)).toMatchObject({
        ok: false,
        error: { code: "CHROMIUM_INSTALL_FAILED", message: expect.stringContaining("URL: https://[REDACTED]@mirror.example/cft/"), nextAction: expect.any(String) },
      });
      expect(setup.stderr).toContain("from https://[REDACTED]@mirror.example/cft/");
      // The failure JSON as a whole (message, details, nextAction) goes through the same mask: here a URL the command line named.
      expect(unknown.code).toBe(1);
      expect(JSON.parse(unknown.stdout)).toMatchObject({ ok: false, error: { message: expect.stringContaining("http://[REDACTED]@proxy.example:8080") } });
      for (const secret of ["mirror-user", "mirror-pass", "proxy-user", "proxy-p@ss"]) {
        expect(setup.stdout, secret).not.toContain(secret);
        expect(setup.stderr, secret).not.toContain(secret);
        expect(unknown.stdout, secret).not.toContain(secret);
      }
      // The installer itself is given the Chromium mirror and the proxy as they are.
      const childEnv = await readFile(envDump, "utf8");
      expect(childEnv).toContain(`PLAYWRIGHT_CHROMIUM_DOWNLOAD_HOST=${mirror}`);
      expect(childEnv).toContain(`HTTPS_PROXY=${proxy}`);
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  }, 60_000);
});
