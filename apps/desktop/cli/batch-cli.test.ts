import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { toBase64 } from "@/features/collaboration/model/protocol";
import { SharedDocument } from "@/features/collaboration/model/shared-document";
import type { ObjectValue } from "@/features/collaboration/model/value";
import { AiEditSessionDraftSchema } from "@/lib/ai/sigma-doc-edit-schema";
import { createBlankDocument } from "@/lib/blank-document";
import { sigmaDocumentContentFingerprint } from "@/lib/document-equivalence";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import type { SigmaDocument } from "@/types/sigma-doc";
import type { AgentIdentity } from "./agent-client";
import { applyCliDraftToDocument } from "./draft";
import { runSigma } from "./sigma";

const token = "sga_" + "a".repeat(43);
const serverRevision = "test-batch-cli";
const collaborationUrl = "http://127.0.0.1:43121";
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

const capabilityKeys = [
  "read", "editDocument", "createChildren", "rename", "move", "deleteDescendants",
  "invite", "manageEditorViewer", "appointAdmin", "stopRootShare", "deleteRootShare", "restoreDocument", "startHierarchyShare",
];

interface CatalogNodeFixture {
  id: string;
  kind: "document";
  parentId: null;
  name: string;
  isShareRoot: true;
  ownerId: string;
  createdBy: string;
  sharedDocumentId: string;
  state: "active";
  role: "editor";
  capabilities: Record<string, boolean>;
  titleVersion: 1;
  revision: number;
}

interface BatchRecord {
  state: "applied";
  revision: number;
  epoch: number;
  hash: string;
  beforeHash: string;
  original: SigmaDocument;
  undo?: {
    operationId: string;
    state: "applied";
    revision: number;
    epoch: number;
    hash: string;
  };
}

interface DocumentFixture {
  fileId: string;
  nodeId: string;
  title: string;
  role: "editor" | "viewer";
  canEdit: boolean;
  shared: SharedDocument;
  records: Map<string, BatchRecord>;
  applyCount: number;
  undoCount: number;
}

interface ServerState {
  identity: AgentIdentity;
  documents: Map<string, DocumentFixture>;
  requests: Array<{ method: string; path: string }>;
  loseNextApplyResponse: boolean;
}

interface BatchPlanData {
  planId: string;
  manifestFile: string;
  outputDir: string;
  targets: Array<{
    operationId: string;
    fileId: string;
    baseRevision: number;
    epoch: number;
    beforeHash: string;
    afterHash: string;
    changedIds: string[];
    draftFile: string;
  }>;
  diff: Array<{
    fileId: string;
    beforeHash: string;
    afterHash: string;
    changedIds: string[];
    beforeBlockCount: number;
    afterBlockCount: number;
    operations: unknown[];
  }>;
  excluded: Array<{ fileId: string; reason: string; message: string; currentRevision?: number }>;
  status: Record<string, "planned" | "excluded">;
}

interface BatchManifestEntry {
  operationId: string;
  fileId: string;
  baseRevision: number;
  epoch: number;
  beforeHash: string;
  afterHash: string;
  changedIds: string[];
  draftFile: string;
  draft: {
    format: string;
    fileId: string;
    baseRevision: number;
    tool: string;
    input: Record<string, unknown>;
    draft: unknown;
    createdAt: string;
  };
}

interface BatchManifest {
  format: string;
  planId: string;
  documents: BatchManifestEntry[];
  excluded: unknown[];
}

interface BatchDocumentResult {
  operationId: string;
  fileId: string;
  ok: boolean;
  state: string;
  revision?: number;
  undo?: { state: string; operationId?: string; revision?: number };
  error?: { code: string; message: string; retryable: boolean; nextAction?: string };
}

interface BatchActionData {
  action: string;
  planId: string;
  manifestFile: string;
  ok: boolean;
  results: BatchDocumentResult[];
}

type CliResult = Awaited<ReturnType<typeof runSigma>>;

let directory: string;
let server: ServerState;

const reply = (value: unknown, status = 200) => Response.json(value, { status });
const sigma = (...args: string[]) => runSigma(["--state-dir", directory, ...args]);
const paragraph = (id: string, text: string) => ({ id, type: "paragraph", children: [{ type: "text", text }] });
const insert = (markdown: string) => ({
  tool: "insert_content",
  input: { targetId: "END_OF_DOCUMENT", content: { format: "markdown", markdown } },
});

function capabilitiesFor(canEdit: boolean): Record<string, boolean> {
  return Object.fromEntries(capabilityKeys.map((key) => [key, key === "read" ? true : key === "editDocument" ? canEdit : false]));
}

function makeDocument(title: string, text: string): SigmaDocument {
  return parseSigmaDocument({
    ...createBlankDocument(title),
    content: [paragraph("p_1", text)],
  });
}

function revisionOf(doc: DocumentFixture): number {
  return Number.parseInt(createHash("sha256").update(doc.shared.snapshot()).digest("hex").slice(0, 13), 16) || 1;
}

function readDocument(doc: DocumentFixture): SigmaDocument {
  return parseSigmaDocument(doc.shared.project());
}

function addDocument(options: {
  title: string;
  text: string;
  role?: "editor" | "viewer";
  canEdit?: boolean;
}): DocumentFixture {
  const fileId = randomUUID();
  const nodeId = randomUUID();
  const shared = new SharedDocument();
  shared.initialize(JSON.parse(JSON.stringify(makeDocument(options.title, options.text))) as ObjectValue, {
    sharedDocumentId: fileId,
    epoch: 1,
  });
  const doc: DocumentFixture = {
    fileId,
    nodeId,
    title: options.title,
    role: options.role ?? "editor",
    canEdit: options.canEdit ?? true,
    shared,
    records: new Map(),
    applyCount: 0,
    undoCount: 0,
  };
  server.documents.set(fileId, doc);
  return doc;
}

function nodeFor(doc: DocumentFixture): CatalogNodeFixture {
  return {
    id: doc.nodeId,
    kind: "document",
    parentId: null,
    name: doc.title,
    isShareRoot: true,
    ownerId: server.identity.userId,
    createdBy: server.identity.userId,
    sharedDocumentId: doc.fileId,
    state: "active",
    role: "editor",
    capabilities: capabilitiesFor(doc.canEdit),
    titleVersion: 1,
    revision: 1,
  };
}

function documentFromBody(body: Record<string, unknown>): DocumentFixture | undefined {
  return typeof body.fileId === "string" ? server.documents.get(body.fileId) : undefined;
}

function mutateDocument(doc: DocumentFixture, text: string): void {
  const before = doc.shared.project();
  const current = parseSigmaDocument(before);
  const next = { ...current, content: [paragraph(`p_${randomUUID()}`, text), ...current.content] };
  doc.shared.change(before, JSON.parse(JSON.stringify(next)) as ObjectValue);
}

function batchStatusResponse(body: Record<string, unknown>): Response {
  const doc = documentFromBody(body);
  if (!doc) return reply({ error: "NOT_FOUND" }, 404);
  const operationId = typeof body.operationId === "string" ? body.operationId : "";
  const record = doc.records.get(operationId);
  if (!record) return reply({ operationId, fileId: doc.fileId, state: "not_applied" });
  return reply({
    operationId,
    fileId: doc.fileId,
    state: record.state,
    revision: record.revision,
    epoch: record.epoch,
    hash: record.hash,
    ...(record.undo ? { undo: record.undo } : {}),
  });
}

function batchApplyResponse(body: Record<string, unknown>): Response {
  const doc = documentFromBody(body);
  if (!doc) return reply({ error: "NOT_FOUND" }, 404);
  if (body.nodeId !== doc.nodeId) return reply({ error: "NOT_FOUND" }, 404);
  const operationId = typeof body.operationId === "string" ? body.operationId : "";
  const existing = doc.records.get(operationId);
  if (existing) {
    return reply({
      operationId,
      fileId: doc.fileId,
      state: "applied",
      revision: existing.revision,
      epoch: existing.epoch,
      hash: existing.hash,
    });
  }
  if (!doc.canEdit || doc.role === "viewer") return reply({ error: "BATCH_FORBIDDEN" }, 403);
  if (body.epoch !== 1) return reply({ error: "BATCH_EPOCH_CHANGED" }, 409);

  const before = doc.shared.project();
  const current = parseSigmaDocument(before);
  const currentHash = sigmaDocumentContentFingerprint(current);
  if (body.expectedRevision !== revisionOf(doc) || body.expectedBeforeHash !== currentHash) {
    return reply({ error: "BATCH_STALE_REVISION" }, 409);
  }
  const parsedDraft = AiEditSessionDraftSchema.safeParse(body.draft);
  if (!parsedDraft.success) return reply({ error: "BATCH_DRAFT_INVALID" }, 400);
  const next = applyCliDraftToDocument(current, parsedDraft.data);
  if (sigmaDocumentContentFingerprint(next) !== body.expectedAfterHash) {
    return reply({ error: "BATCH_DRAFT_INVALID" }, 409);
  }

  doc.shared.change(before, JSON.parse(JSON.stringify(next)) as ObjectValue);
  const revision = revisionOf(doc);
  const hash = sigmaDocumentContentFingerprint(readDocument(doc));
  const record: BatchRecord = {
    state: "applied",
    revision,
    epoch: 1,
    hash,
    beforeHash: currentHash,
    original: JSON.parse(JSON.stringify(current)) as SigmaDocument,
  };
  doc.records.set(operationId, record);
  doc.applyCount += 1;
  if (server.loseNextApplyResponse) {
    server.loseNextApplyResponse = false;
    throw new Error("apply response dropped");
  }
  return reply({ operationId, fileId: doc.fileId, state: "applied", revision, epoch: 1, hash });
}

function batchUndoResponse(body: Record<string, unknown>): Response {
  const doc = documentFromBody(body);
  if (!doc) return reply({ error: "NOT_FOUND" }, 404);
  if (body.nodeId !== doc.nodeId) return reply({ error: "NOT_FOUND" }, 404);
  const operationId = typeof body.operationId === "string" ? body.operationId : "";
  const record = doc.records.get(operationId);
  if (!record) return reply({ error: "BATCH_NOT_APPLIED" }, 409);
  if (record.undo) {
    return reply({
      operationId,
      undoOperationId: record.undo.operationId,
      fileId: doc.fileId,
      state: "applied",
      revision: record.undo.revision,
      epoch: record.undo.epoch,
      hash: record.undo.hash,
    });
  }
  if (!doc.canEdit || doc.role === "viewer") return reply({ error: "BATCH_FORBIDDEN" }, 403);
  if (
    body.expectedRevision !== revisionOf(doc)
    || body.expectedHash !== sigmaDocumentContentFingerprint(readDocument(doc))
    || body.expectedBeforeHash !== record.beforeHash
  ) {
    return reply({ error: "BATCH_SUBSEQUENT_CHANGE" }, 409);
  }

  const before = doc.shared.project();
  doc.shared.change(before, JSON.parse(JSON.stringify(record.original)) as ObjectValue);
  doc.undoCount += 1;
  const revision = revisionOf(doc);
  const undo = {
    operationId: randomUUID(),
    state: "applied" as const,
    revision,
    epoch: 1,
    hash: sigmaDocumentContentFingerprint(readDocument(doc)),
  };
  record.undo = undo;
  return reply({
    operationId,
    undoOperationId: undo.operationId,
    fileId: doc.fileId,
    state: "applied",
    revision,
    epoch: 1,
    hash: undo.hash,
  });
}

function installServer(): void {
  vi.stubGlobal("fetch", async (input: URL, init: RequestInit = {}) => {
    if (input.origin !== collaborationUrl) throw new Error(`unexpected fetch origin: ${input.origin}`);
    const route = input.pathname;
    const body = typeof init.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : {};
    server.requests.push({ method: init.method ?? "GET", path: route });

    if (route === "/agent/whoami") return reply(server.identity);
    if (route === "/catalog/delta") {
      return reply({ revision: 1, nodes: [...server.documents.values()].map(nodeFor), tombstones: [] });
    }
    const snapshotMatch = /^\/documents\/([^/]+)\/snapshot$/u.exec(route);
    if (snapshotMatch) {
      const doc = server.documents.get(decodeURIComponent(snapshotMatch[1]!));
      if (!doc) return reply({ error: "NOT_FOUND" }, 404);
      return reply({ state: toBase64(doc.shared.snapshot()), role: doc.role, epoch: 1, protocol: 1 });
    }
    if (route === "/agent/batch/status") return batchStatusResponse(body);
    if (route === "/agent/batch/apply") return batchApplyResponse(body);
    if (route === "/agent/batch/undo") return batchUndoResponse(body);
    return reply({ error: "NOT_FOUND" }, 404);
  });
}

async function writeInput(name: string, documents: unknown): Promise<string> {
  const file = path.join(directory, name);
  await writeFile(file, JSON.stringify({ documents }));
  return file;
}

function outputData<T>(result: CliResult): T {
  const output = result?.output as { ok?: boolean; data?: T } | undefined;
  expect(output?.ok).toBe(true);
  if (!output?.data) throw new Error("CLI command did not return data");
  return output.data;
}

function batchFailureData<T>(result: CliResult): T {
  expect(result?.exitCode).toBe(1);
  const output = result?.output as {
    ok?: boolean;
    error?: { code?: string; message?: string };
    data?: T;
  } | undefined;
  expect(output?.ok).toBe(false);
  expect(output?.error).toMatchObject({ code: "BATCH_FAILED" });
  if (!output?.data) throw new Error("CLI batch failure did not return data");
  return output.data;
}

async function failureOf(command: Promise<CliResult>): Promise<{ code?: string; message?: string; details?: unknown }> {
  try {
    const result = await command;
    const output = result?.output as { error?: { code?: string; message?: string; details?: unknown } } | undefined;
    if (!output?.error) throw new Error("Command unexpectedly succeeded");
    return output.error;
  } catch (error) {
    if (error instanceof Error && error.message === "Command unexpectedly succeeded") throw error;
    return error as { code?: string; message?: string; details?: unknown };
  }
}

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), "sigma-batch-cli-"));
  server = {
    identity: {
      userId: randomUUID(),
      tokenId: randomUUID(),
      label: "Batch CLI test",
      access: "write",
      canCreate: true,
      nodeIds: null,
      expiresAt: "2030-01-01T00:00:00Z",
      serverRevision,
    },
    documents: new Map(),
    requests: [],
    loseNextApplyResponse: false,
  };
  vi.stubEnv("SIGMA_COLLABORATION_URL", collaborationUrl);
  vi.stubEnv("SIGMA_COLLABORATION_REVISION", serverRevision);
  vi.stubEnv("SIGMA_AGENT_TOKEN", token);
  for (const name of [
    "SIGMA_STUDIO_USER_DATA_DIR", "SIGMA_STUDIO_DATA_DIR", "SIGMA_STUDIO_RUN_CONTEXT_FILE",
    "SIGMA_STUDIO_RENDER_BRIDGE_FILE", "SIGMA_STUDIO_MCP_PROVIDER", "SIGMA_STUDIO_EXTERNAL_AGENT", "SIGMA_STUDIO_UI_LOCALE",
  ]) vi.stubEnv(name, undefined);
  installServer();
});

afterEach(async () => {
  for (const doc of server.documents.values()) doc.shared.destroy();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await rm(directory, { recursive: true, force: true });
});

it("plans multiple UUID documents read-only, excluding invalid edits and stale revisions", async () => {
  const alpha = addDocument({ title: "一次関数", text: "一次関数の本文" });
  const beta = addDocument({ title: "二次関数", text: "二次関数の本文" });
  const broken = addDocument({ title: "不正な編集", text: "壊さない本文" });
  const stale = addDocument({ title: "古い計画", text: "古い本文" });
  expect([alpha.fileId, beta.fileId, broken.fileId, stale.fileId].every((id) => uuidPattern.test(id))).toBe(true);

  const staleRead = outputData<{ file: { revision: number } }>(await sigma("read", stale.fileId, "--full"));
  const initialRevisions = new Map([...server.documents.values()].map((doc) => [doc.fileId, revisionOf(doc)]));
  const initialContent = new Map([...server.documents.values()].map((doc) => [doc.fileId, JSON.stringify(readDocument(doc))]));
  server.requests = [];

  const inputFile = await writeInput("plan.json", [
    { fileId: alpha.fileId, operations: [insert("追加した一次関数")] },
    { fileId: beta.fileId, operations: [insert("追加した二次関数")] },
    {
      fileId: broken.fileId,
      operations: [insert("有効な操作"), { tool: "edit_text", input: { edit: { action: "bogus" } } }],
    },
    { fileId: stale.fileId, expectedRevision: staleRead.file.revision + 1, operations: [insert("適用しない")] },
  ]);
  const plan = outputData<BatchPlanData>(await sigma("batch", "plan", inputFile, path.join(directory, "out")));
  expect(plan.planId).toMatch(uuidPattern);
  expect(plan.targets.map((target) => target.fileId)).toEqual([alpha.fileId, beta.fileId]);
  expect(plan.status).toEqual({
    [alpha.fileId]: "planned",
    [beta.fileId]: "planned",
    [broken.fileId]: "excluded",
    [stale.fileId]: "excluded",
  });
  expect(plan.excluded).toEqual(expect.arrayContaining([
    expect.objectContaining({ fileId: broken.fileId, reason: "INVALID_INPUT" }),
    expect.objectContaining({ fileId: stale.fileId, reason: "STALE_REVISION", currentRevision: staleRead.file.revision }),
  ]));
  expect(plan.diff).toHaveLength(2);
  expect(plan.diff.every((item) => item.afterBlockCount > item.beforeBlockCount && item.changedIds.length > 0)).toBe(true);

  // Planning is read-only: no batch write endpoint is called and every saved document stays untouched.
  expect(server.requests.some((request) => request.path.startsWith("/agent/batch/"))).toBe(false);
  for (const doc of server.documents.values()) {
    expect(revisionOf(doc)).toBe(initialRevisions.get(doc.fileId));
    expect(JSON.stringify(readDocument(doc))).toBe(initialContent.get(doc.fileId));
    expect(doc.applyCount + doc.undoCount).toBe(0);
  }

  // The manifest contains real projected drafts; the invalid book is excluded as a whole.
  const manifest = JSON.parse(await readFile(plan.manifestFile, "utf8")) as BatchManifest;
  expect(manifest.documents).toHaveLength(2);
  expect(manifest.documents.map((entry) => entry.fileId)).toEqual([alpha.fileId, beta.fileId]);
  for (const entry of manifest.documents) {
    const doc = server.documents.get(entry.fileId)!;
    const before = readDocument(doc);
    const draft = AiEditSessionDraftSchema.parse(entry.draft.draft);
    expect(entry.operationId).toMatch(uuidPattern);
    expect(entry.baseRevision).toBe(revisionOf(doc));
    expect(entry.beforeHash).toBe(sigmaDocumentContentFingerprint(before));
    expect(entry.afterHash).toBe(sigmaDocumentContentFingerprint(applyCliDraftToDocument(before, draft)));
    expect(entry.draft.fileId).toBe(entry.fileId);
    expect(entry.draft.baseRevision).toBe(entry.baseRevision);
  }
});

it("applies and undoes saved contents, verified by re-fetching each document", async () => {
  const first = addDocument({ title: "一次関数", text: "一次関数の本文" });
  const second = addDocument({ title: "二次関数", text: "二次関数の本文" });
  const inputFile = await writeInput("apply.json", [
    { fileId: first.fileId, operations: [insert("適用した一次関数")] },
    { fileId: second.fileId, operations: [insert("適用した二次関数")] },
  ]);
  const plan = outputData<BatchPlanData>(await sigma("batch", "plan", inputFile, path.join(directory, "out")));

  const applied = outputData<BatchActionData>(await sigma("batch", "apply", plan.manifestFile, "--yes"));
  expect(applied).toMatchObject({ action: "apply", planId: plan.planId, ok: true });
  expect(applied.results).toHaveLength(2);
  expect(applied.results.every((result) => result.ok && result.state === "applied")).toBe(true);
  for (const result of applied.results) {
    expect(result.revision).toBe(revisionOf(server.documents.get(result.fileId)!));
  }
  for (const [doc, inserted, original] of [
    [first, "適用した一次関数", "一次関数の本文"],
    [second, "適用した二次関数", "二次関数の本文"],
  ] as const) {
    expect(doc.applyCount).toBe(1);
    const read = outputData<{ document: SigmaDocument; file: { revision: number } }>(await sigma("read", doc.fileId, "--full"));
    const content = JSON.stringify(read.document.content);
    expect(content).toContain(inserted);
    expect(content).toContain(original);
    expect(read.file.revision).toBe(revisionOf(doc));
  }
  expect(server.requests.filter((request) => request.path === "/agent/batch/apply")).toHaveLength(2);

  // --document limits undo to one entry and restores exactly that saved document.
  const undone = outputData<BatchActionData>(
    await sigma("batch", "undo", plan.manifestFile, "--document", first.fileId, "--yes"),
  );
  expect(undone.results).toHaveLength(1);
  expect(undone.results[0]).toMatchObject({ fileId: first.fileId, ok: true, state: "undone" });
  expect(first.undoCount).toBe(1);
  expect(second.undoCount).toBe(0);

  const firstAfterUndo = outputData<{ document: SigmaDocument; file: { revision: number } }>(
    await sigma("read", first.fileId, "--full"),
  );
  expect(JSON.stringify(firstAfterUndo.document.content)).toContain("一次関数の本文");
  expect(JSON.stringify(firstAfterUndo.document.content)).not.toContain("適用した一次関数");
  expect(firstAfterUndo.file.revision).toBe(revisionOf(first));
  expect(undone.results[0]!.revision).toBe(revisionOf(first));

  const secondAfterUndo = outputData<{ document: SigmaDocument }>(await sigma("read", second.fileId, "--full"));
  expect(JSON.stringify(secondAfterUndo.document.content)).toContain("適用した二次関数");

  const status = outputData<BatchActionData>(
    await sigma("batch", "status", plan.manifestFile, "--document", first.fileId),
  );
  expect(status.results[0]).toMatchObject({
    fileId: first.fileId,
    ok: true,
    state: "applied",
    undo: { state: "applied", revision: revisionOf(first) },
  });
});

it("refuses apply when the shared document revision changed after planning", async () => {
  const doc = addDocument({ title: "競合する教材", text: "元の本文" });
  const inputFile = await writeInput("stale.json", [
    { fileId: doc.fileId, operations: [insert("適用されない段落")] },
  ]);
  const plan = outputData<BatchPlanData>(await sigma("batch", "plan", inputFile, path.join(directory, "out")));
  const baseRevision = revisionOf(doc);

  mutateDocument(doc, "別の編集");
  expect(revisionOf(doc)).not.toBe(baseRevision);
  server.requests = [];

  const applied = batchFailureData<BatchActionData>(await sigma("batch", "apply", plan.manifestFile, "--yes"));
  expect(applied.ok).toBe(false);
  expect(applied.results[0]).toMatchObject({
    fileId: doc.fileId,
    ok: false,
    state: "conflict",
    error: { code: "BATCH_STALE_REVISION" },
  });
  expect(doc.applyCount).toBe(0);
  expect(server.requests.some((request) => request.path === "/agent/batch/apply")).toBe(false);
  const saved = JSON.stringify(readDocument(doc).content);
  expect(saved).toContain("別の編集");
  expect(saved).not.toContain("適用されない段落");
});

it("records unknown after a dropped apply response and resumes without applying twice", async () => {
  const doc = addDocument({ title: "応答が消える教材", text: "元の本文" });
  const inputFile = await writeInput("drop.json", [
    { fileId: doc.fileId, operations: [insert("一度だけ適用する段落")] },
  ]);
  const plan = outputData<BatchPlanData>(await sigma("batch", "plan", inputFile, path.join(directory, "out")));
  server.loseNextApplyResponse = true;

  const dropped = batchFailureData<BatchActionData>(await sigma("batch", "apply", plan.manifestFile, "--yes"));
  expect(dropped.ok).toBe(false);
  expect(dropped.results[0]).toMatchObject({ fileId: doc.fileId, ok: false, state: "unknown" });
  expect(doc.applyCount).toBe(1);
  expect(server.requests.filter((request) => request.path === "/agent/batch/apply")).toHaveLength(1);

  const status = outputData<BatchActionData>(await sigma("batch", "status", plan.manifestFile));
  expect(status.results[0]).toMatchObject({
    fileId: doc.fileId,
    ok: true,
    state: "applied",
    revision: revisionOf(doc),
  });

  const resumed = outputData<BatchActionData>(await sigma("batch", "resume", plan.manifestFile, "--yes"));
  expect(resumed).toMatchObject({ action: "resume", ok: true });
  expect(resumed.results[0]).toMatchObject({ fileId: doc.fileId, ok: true, state: "already_applied" });
  expect(doc.applyCount).toBe(1);
  expect(server.requests.filter((request) => request.path === "/agent/batch/apply")).toHaveLength(1);

  const read = outputData<{ document: SigmaDocument }>(await sigma("read", doc.fileId, "--full"));
  const content = JSON.stringify(read.document.content);
  expect(content.match(/一度だけ適用する段落/gu)).toHaveLength(1);
  expect(content).toContain("元の本文");
});

it("requires --yes and write access, while status stays read-only", async () => {
  const doc = addDocument({ title: "権限を確かめる教材", text: "元の本文" });
  const inputFile = await writeInput("gate.json", [
    { fileId: doc.fileId, operations: [insert("書き込まない段落")] },
  ]);
  const plan = outputData<BatchPlanData>(await sigma("batch", "plan", inputFile, path.join(directory, "out")));

  for (const action of ["apply", "resume", "undo"] as const) {
    const failure = await failureOf(sigma("batch", action, plan.manifestFile));
    expect(failure).toMatchObject({ code: "CONFIRMATION_REQUIRED" });
  }
  expect(server.requests.some((request) => request.path === "/agent/batch/apply" || request.path === "/agent/batch/undo")).toBe(false);

  const status = outputData<BatchActionData>(await sigma("batch", "status", plan.manifestFile));
  expect(status.results[0]).toMatchObject({ fileId: doc.fileId, ok: true, state: "not_applied" });

  server.identity = { ...server.identity, access: "read" };
  const readOnlyDenied = batchFailureData<BatchActionData>(await sigma("batch", "apply", plan.manifestFile, "--yes"));
  expect(readOnlyDenied.ok).toBe(false);
  expect(readOnlyDenied.results[0]).toMatchObject({
    fileId: doc.fileId,
    ok: false,
    state: "error",
    error: { code: "BATCH_FORBIDDEN" },
  });

  server.identity = { ...server.identity, access: "write" };
  doc.canEdit = false;
  const documentDenied = batchFailureData<BatchActionData>(await sigma("batch", "apply", plan.manifestFile, "--yes"));
  expect(documentDenied.ok).toBe(false);
  expect(documentDenied.results[0]).toMatchObject({
    fileId: doc.fileId,
    ok: false,
    state: "error",
    error: { code: "BATCH_FORBIDDEN" },
  });
  expect(doc.applyCount).toBe(0);
  expect(server.requests.filter((request) => request.path === "/agent/batch/apply")).toHaveLength(0);
  expect(JSON.stringify(readDocument(doc).content)).not.toContain("書き込まない段落");
});

function syntheticDiagram(label:string) {
  const doc=addDocument({title:label,text:"Unrelated point R and radius R in prose."});
  const raw=doc.shared.project();
  const body=readDocument(doc);
  body.pageLayout!.overlay={updatedAt:"2026-01-01T00:00:00.000Z",overlaySnapshot:{version:1,assets:{},shapes:[{
    id:"test_figure",type:"text",x:35,y:48,props:{w:150,h:36,size:"m",color:"#440033",blocks:[{
      id:"test_label_line",type:"paragraph",children:[
        {type:"text",text:"Point "},{type:"mathInline",id:"test_point",tex:"\\mathrm{R}",display:"inline"},
        {type:"text",text:", radius "},{type:"mathInline",id:"test_radius",tex:"\\mathrm{R}",display:"inline",fontSize:11,color:"#225599"},
      ],
    }]},
  }]}};
  body.comments=[{id:"test_comment",anchor:{type:"overlayMath",shapeId:"test_figure",mathInlineId:"test_radius",tex:"\\mathrm{R}"},
    messages:[{id:"test_msg",body:[{type:"text",text:"The radius comment"}],createdAt:"2026-01-01T00:00:00.000Z"}],createdAt:"2026-01-01T00:00:00.000Z"}];
  doc.shared.change(raw,JSON.parse(JSON.stringify(body)) as ObjectValue);
  const canonical=readDocument(doc).pageLayout!.overlay!.overlaySnapshot!.shapes[0];
  if(canonical.type!=="text"||canonical.props.blocks[0].type!=="paragraph"||
      canonical.props.blocks[0].children[3].type!=="mathInline") throw Error("fixture");
  const operation={tool:"edit_overlay_math",input:{shapeId:canonical.id,blockId:canonical.props.blocks[0].id,
    mathInlineId:canonical.props.blocks[0].children[3].id,expectedTex:"\\mathrm{R}",tex:"R"}};
  return {doc,operation};
}

it("CLI roundtrip keeps point R, radius ID and comments while the selected radius TeX changes", async()=>{
  const {doc,operation}=syntheticDiagram("Synthetic #898 exact math");
  const before=readDocument(doc);
  const file=await writeInput("exact-roundtrip.json",[{fileId:doc.fileId,expectedRevision:revisionOf(doc),operations:[operation]}]);
  vi.setSystemTime(new Date("2026-12-18T01:00:00Z"));
  const plan=outputData<BatchPlanData>(await sigma("batch","plan",file,path.join(directory,"exact-plan")));
  expect(plan.excluded).toEqual([]);
  expect(doc.applyCount).toEqual(0);
  expect(readDocument(doc)).toEqual(before);
  vi.setSystemTime(new Date("2026-12-18T02:00:00Z"));
  const receipt=outputData<BatchActionData>(await sigma("batch","apply",plan.manifestFile,"--yes"));
  expect(receipt.results).toMatchObject([{state:"applied",ok:true}]);
  const received=outputData<{document:SigmaDocument;file:{revision:number}}>(await sigma("read",doc.fileId,"--full"));
  const expected=structuredClone(before);
  const shape=expected.pageLayout!.overlay!.overlaySnapshot!.shapes[0];
  if(shape.type!=="text"||shape.props.blocks[0].type!=="paragraph"||shape.props.blocks[0].children[3].type!=="mathInline")throw Error("fixture");
  shape.props.blocks[0].children[3].tex="R";
  expect({...received.document,updatedAt:before.updatedAt}).toEqual(expected);
  expect(received.file.revision).toEqual(revisionOf(doc));
  expect(doc.applyCount).toBe(1);
  const repeat=outputData<BatchActionData>(await sigma("batch","apply",plan.manifestFile,"--yes"));
  expect(repeat.results).toMatchObject([{state:"already_applied",ok:true}]);
  expect(doc.applyCount).toBe(1);
  const undo=outputData<BatchActionData>(await sigma("batch","undo",plan.manifestFile,"--yes"));
  expect(undo.results).toMatchObject([{state:"undone",ok:true}]);
  expect(readDocument(doc)).toEqual(before);
  vi.useRealTimers();
});

it("CLI sends no exact math write after a peer revision", async()=>{
  const {doc,operation}=syntheticDiagram("Synthetic peer edit");
  const file=await writeInput("exact-peer.json",[{fileId:doc.fileId,expectedRevision:revisionOf(doc),operations:[operation]}]);
  const plan=outputData<BatchPlanData>(await sigma("batch","plan",file,path.join(directory,"pending-peer-plan")));
  expect(plan.excluded).toEqual([]);
  const peer=readDocument(doc);
  peer.content.push({
    id: "test_peer", type: "paragraph", children: [{ type: "text", text: "Peer's unrelated new content" }],
  });
  doc.shared.change(doc.shared.project(),JSON.parse(JSON.stringify(peer)) as ObjectValue);
  const attempt=batchFailureData<BatchActionData>(await sigma("batch","apply",plan.manifestFile,"--yes"));
  expect(attempt.results).toMatchObject([{state:"conflict",ok:false,error:{code:"BATCH_STALE_REVISION"}}]);
  expect(server.requests.some(request=>request.path==="/agent/batch/apply")).toBe(false);
  expect(readDocument(doc)).toEqual(peer);
  expect(doc.applyCount).toBe(0);
});
