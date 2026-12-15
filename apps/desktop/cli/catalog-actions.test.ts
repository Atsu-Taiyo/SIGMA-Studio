import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { toBase64 } from "@/features/collaboration/model/protocol";
import { SharedDocument } from "@/features/collaboration/model/shared-document";
import type { ObjectValue } from "@/features/collaboration/model/value";
import { createBlankDocument } from "@/lib/blank-document";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import type { SigmaDocument } from "@/types/sigma-doc";
import type { AgentIdentity } from "./agent-client";
import { describeFailure, type CliFailure } from "./server-failure";
import { runSigma } from "./sigma";

const token = "sga_" + "a".repeat(43);
const revision = "test-catalog-actions";
const collaborationUrl = "http://127.0.0.1:43121";
const imageSource = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4//8/AwAI/AL+KDvprgAAAABJRU5ErkJggg==";
const accessCapabilities = Object.fromEntries([
  "read", "editDocument", "createChildren", "rename", "move", "deleteDescendants",
  "invite", "manageEditorViewer", "appointAdmin", "stopRootShare", "deleteRootShare", "restoreDocument", "startHierarchyShare",
].map((key) => [key, ["read", "editDocument"].includes(key)]));
const owner: AgentIdentity = {
  userId: randomUUID(),
  tokenId: randomUUID(),
  label: "Catalog bot",
  access: "write",
  canCreate: true,
  nodeIds: null,
  expiresAt: "2030-01-01T00:00:00Z",
  serverRevision: revision,
};

type CatalogKind = "workspace" | "folder" | "document";
type CatalogAction = "rename" | "move" | "copy" | "delete" | "create-workspace";

interface CatalogNodeFixture {
  id: string;
  kind: CatalogKind;
  parentId: string | null;
  name: string;
  isShareRoot: boolean;
  ownerId: string;
  createdBy: string;
  sharedDocumentId: string | null;
  state: "active" | "deleted";
  role: "editor";
  capabilities: Record<string, boolean>;
  titleVersion: number;
  revision: number;
}

interface PlanRequest {
  action: CatalogAction;
  targetId?: string;
  name?: string;
  parent?: string;
  organizationId?: string;
}

interface CommitRequest {
  operationId: string;
  planId: string;
  request: PlanRequest;
}

interface PlannedData {
  action: CatalogAction;
  planId: string;
  operationId: string;
  ownerId: string;
  initialScope: unknown;
  target?: { id?: string; name?: string; parent?: string | null };
  counts: { files: number; folders: number };
  restorable: boolean;
  collisions: unknown[];
  scopeChanged: boolean;
  allowed: boolean;
  dryRun: boolean;
  applied: boolean;
  reason?: string | null;
}

interface ReceiptData {
  action?: CatalogAction;
  planId: string;
  operationId: string;
  targetId?: string | null;
  nodeId?: string;
  workspaceId?: string;
  ids?: string[];
  nodeIds?: string[];
  createdIds?: string[];
  deletedIds?: string[];
  fileIds?: string[];
  folderIds?: string[];
  dryRun: boolean;
  applied: boolean;
}

interface ServerState {
  identity: AgentIdentity;
  revision: number;
  nodes: CatalogNodeFixture[];
  documents: Map<string, SigmaDocument>;
  snapshots: Map<string, string>;
  planRequests: PlanRequest[];
  commitRequests: CommitRequest[];
  issuedPlans: Map<string, { request: PlanRequest; operationId: string }>;
  commitsByOperation: Map<string, Record<string, unknown>>;
  planSequence: number;
  planStatus?: number;
  planError?: string;
  commitStatus?: number;
  commitError?: string;
  loseNextCommitResponse: boolean;
  commitOverride?: (body: CommitRequest, receipt: Record<string, unknown>) => Record<string, unknown> | Response;
  planOverride?: (request: PlanRequest, plan: Record<string, unknown>) => Record<string, unknown> | Response;
}

interface ListedWorkspace {
  id: string;
  name: string;
}

interface ListedFolder {
  id: string;
  name: string;
  workspaceId: string;
  parentFolderId: string | null;
}

interface ListedFile {
  fileId: string;
  nodeId: string;
  title: string;
  workspaceId: string;
  folderId: string | null;
}

interface ListedOverview {
  workspaces: ListedWorkspace[];
  folders: ListedFolder[];
  files: ListedFile[];
}

interface ReadData {
  file: { fileId: string; nodeId: string; title: string; workspaceId: string; folderId: string | null };
  document: SigmaDocument;
}

type CliResult = Awaited<ReturnType<typeof runSigma>>;

let directory: string;
let server: ServerState;

const reply = (value: unknown, status = 200) => Response.json(value, { status });
const sigma = (...args: string[]) => runSigma(["--state-dir", directory, ...args]);

function createServerState(): ServerState {
  return {
    identity: { ...owner },
    revision: 1,
    nodes: [],
    documents: new Map(),
    snapshots: new Map(),
    planRequests: [],
    commitRequests: [],
    issuedPlans: new Map(),
    commitsByOperation: new Map(),
    planSequence: 0,
    loseNextCommitResponse: false,
  };
}

function makeDocument(title: string, text = "本文"): SigmaDocument {
  return parseSigmaDocument({
    ...createBlankDocument(title),
    content: [{ id: "p_1", type: "paragraph", children: [{ type: "text", text }] }],
  });
}

function documentWithImage(title: string): SigmaDocument {
  const document = createBlankDocument(title);
  document.content = [{ id: "p_1", type: "paragraph", children: [{ type: "text", text: "画像付き本文" }] }];
  document.pageLayout!.overlay = {
    updatedAt: "2026-12-15T00:00:00.000Z",
    overlaySnapshot: {
      version: 1,
      shapes: [
        { id: "image_1", type: "image", x: 100, y: 100, rotation: 0, props: { assetId: "a", w: 20, h: 20 } },
      ],
      assets: {
        a: { id: "a", type: "image", props: {
          w: 1, h: 1, mimeType: "image/png", name: "figure", fileSize: 68, isAnimated: false, src: imageSource,
        } },
      },
    },
  };
  return parseSigmaDocument(document);
}

function encodeSnapshot(document: SigmaDocument, sharedDocumentId: string): string {
  const shared = new SharedDocument();
  try {
    shared.initialize(JSON.parse(JSON.stringify(document)) as ObjectValue, { sharedDocumentId, epoch: 1 });
    return toBase64(shared.snapshot());
  } finally {
    shared.destroy();
  }
}

function makeNode(
  kind: CatalogKind,
  id: string,
  parentId: string | null,
  name: string,
  sharedDocumentId: string | null = null,
): CatalogNodeFixture {
  return {
    id,
    kind,
    parentId,
    name,
    isShareRoot: kind === "document",
    ownerId: server.identity.userId,
    createdBy: server.identity.userId,
    sharedDocumentId,
    state: "active",
    role: "editor",
    capabilities: { ...accessCapabilities },
    titleVersion: 1,
    revision: 1,
  };
}

function findNode(id: string): CatalogNodeFixture | undefined {
  return server.nodes.find((node) => node.id === id && node.state === "active");
}

function addWorkspace(name: string, id: string = randomUUID()): string {
  server.nodes.push(makeNode("workspace", id, null, name));
  return id;
}

function addFolder(name: string, parentId: string, id: string = randomUUID()): string {
  server.nodes.push(makeNode("folder", id, parentId, name));
  return id;
}

function addDocumentNode(options: {
  name: string;
  parentId: string | null;
  document?: SigmaDocument;
  fileId?: string;
  nodeId?: string;
}): { nodeId: string; fileId: string } {
  const fileId = options.fileId ?? randomUUID();
  const nodeId = options.nodeId ?? randomUUID();
  const document = options.document ?? makeDocument(options.name);
  server.documents.set(fileId, document);
  server.snapshots.set(fileId, encodeSnapshot(document, fileId));
  server.nodes.push(makeNode("document", nodeId, options.parentId, options.name, fileId));
  return { nodeId, fileId };
}

function refreshSnapshot(node: CatalogNodeFixture) {
  if (node.kind !== "document" || !node.sharedDocumentId) return;
  const document = server.documents.get(node.sharedDocumentId);
  if (!document) return;
  const updated: SigmaDocument = { ...document, metadata: { ...document.metadata, title: node.name } };
  server.documents.set(node.sharedDocumentId, updated);
  server.snapshots.set(node.sharedDocumentId, encodeSnapshot(updated, node.sharedDocumentId));
}

function subtreeIds(rootId: string): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  const visit = (id: string) => {
    if (seen.has(id)) return;
    const node = findNode(id);
    if (!node) return;
    seen.add(id);
    ids.push(id);
    for (const child of server.nodes.filter((candidate) => candidate.parentId === id && candidate.state === "active")) visit(child.id);
  };
  visit(rootId);
  return ids;
}

function subtreeCounts(rootId: string): { files: number; folders: number } {
  const ids = new Set(subtreeIds(rootId));
  const nodes = server.nodes.filter((node) => node.state === "active" && ids.has(node.id));
  return {
    files: nodes.filter((node) => node.kind === "document").length,
    folders: nodes.filter((node) => node.kind === "folder").length,
  };
}

function cloneSubtree(sourceId: string, newParentId: string | null, rootName: string) {
  const ids: string[] = [];
  const fileIds: string[] = [];
  const folderIds: string[] = [];
  const clone = (source: CatalogNodeFixture, parentId: string | null, name: string): string => {
    const children = server.nodes.filter((node) => node.parentId === source.id && node.state === "active");
    const id = randomUUID();
    ids.push(id);
    let sharedDocumentId: string | null = null;
    if (source.kind === "document") {
      sharedDocumentId = randomUUID();
      fileIds.push(sharedDocumentId);
      const document = source.sharedDocumentId ? server.documents.get(source.sharedDocumentId) : undefined;
      if (document) {
        const copied = JSON.parse(JSON.stringify(document)) as SigmaDocument;
        server.documents.set(sharedDocumentId, copied);
        server.snapshots.set(sharedDocumentId, encodeSnapshot(copied, sharedDocumentId));
      }
    }
    if (source.kind === "folder") folderIds.push(id);
    server.nodes.push({ ...source, id, parentId, name, sharedDocumentId, state: "active", revision: 1 });
    for (const child of children) clone(child, id, child.name);
    return id;
  };
  const source = findNode(sourceId);
  if (!source) throw new Error(`missing copy source: ${sourceId}`);
  const rootId = clone(source, newParentId, rootName);
  return { rootId, ids, fileIds, folderIds };
}

function buildPlan(request: PlanRequest): Record<string, unknown> | null {
  const planId = `plan_${++server.planSequence}`;
  const operationId = randomUUID();
  const common = {
    planId,
    operationId,
    ownerId: server.identity.userId,
    initialScope: server.identity.nodeIds,
  };
  if (request.action === "create-workspace") {
    if (!request.name) return null;
    return {
      ...common,
      action: request.action,
      organizationId: request.organizationId ?? null,
      target: { name: request.name },
      name: request.name,
      counts: { files: 0, folders: 0 },
      restorable: false,
      collisions: [],
      scopeChanged: false,
      allowed: true,
      reason: null,
    };
  }
  const node = findNode(request.targetId ?? "");
  if (!node) return null;
  return {
    ...common,
    action: request.action,
    target: { id: node.id, name: request.name ?? node.name, parent: request.parent ?? node.parentId },
    targetId: node.id,
    counts: subtreeCounts(node.id),
    restorable: true,
    collisions: [],
    scopeChanged: false,
    allowed: true,
    reason: null,
  };
}

function applyCommit(body: CommitRequest): Record<string, unknown> | null {
  const { operationId, planId, request } = body;
  if (request.action === "create-workspace") {
    const workspaceId = randomUUID();
    server.nodes.push(makeNode("workspace", workspaceId, null, request.name ?? "ワークスペース"));
    server.revision += 1;
    return {
      operationId, planId, action: request.action, workspaceId,
      targetId: workspaceId, nodeId: workspaceId, createdIds: [workspaceId],
    };
  }
  const node = findNode(request.targetId ?? "");
  if (!node) return null;
  if (request.action === "rename") {
    node.name = request.name ?? node.name;
    node.revision += 1;
    refreshSnapshot(node);
    server.revision += 1;
    return { operationId, planId, action: request.action, targetId: node.id, nodeId: node.id };
  }
  if (request.action === "move") {
    node.parentId = request.parent ?? node.parentId;
    node.revision += 1;
    server.revision += 1;
    return { operationId, planId, action: request.action, targetId: node.id, nodeId: node.id };
  }
  if (request.action === "copy") {
    const copied = cloneSubtree(node.id, request.parent ?? node.parentId, request.name ?? node.name);
    server.revision += 1;
    return {
      operationId, planId, action: request.action,
      targetId: copied.rootId, nodeId: copied.rootId,
      ids: copied.ids, nodeIds: copied.ids, createdIds: copied.ids,
      fileIds: copied.fileIds, folderIds: copied.folderIds,
    };
  }
  const deletedIds = subtreeIds(node.id);
  for (const id of deletedIds) {
    const target = findNode(id);
    if (target) target.state = "deleted";
  }
  server.revision += 1;
  return { operationId, planId, action: request.action, targetId: node.id, nodeId: node.id, deletedIds };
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

/** What the CLI prints for a failure: the thrown error, or a returned failure result, described as sigma-main does. */
async function reportedFailure(command: Promise<CliResult>): Promise<{ exitCode: number; error: CliFailure }> {
  try {
    const result = await command;
    const output = result?.output as { error?: CliFailure } | undefined;
    if (!output?.error) throw new Error("Command unexpectedly succeeded");
    return { exitCode: result?.exitCode ?? 0, error: output.error };
  } catch (error) {
    if (error instanceof Error && error.message === "Command unexpectedly succeeded") throw error;
    return { exitCode: 1, error: describeFailure(error) };
  }
}

function outputData<T>(result: CliResult): T {
  const output = result?.output as { ok?: boolean; data?: T } | undefined;
  expect(output?.ok).toBe(true);
  if (!output?.data) throw new Error("CLI command did not return data");
  return output.data;
}

function listedOverview(result: CliResult): ListedOverview {
  const output = result?.output as { ok?: boolean; data?: { overview?: { overview?: ListedOverview } } } | undefined;
  expect(output?.ok).toBe(true);
  const overview = output?.data?.overview?.overview;
  if (!overview) throw new Error("list overview missing");
  return overview;
}

async function organizeWithPlan(...args: string[]) {
  const preview = await sigma("organize", ...args);
  const plan = outputData<PlannedData>(preview);
  const applied = await sigma("organize", ...args, "--yes", "--plan", plan.planId, "--operation-id", plan.operationId);
  return { plan, receipt: outputData<ReceiptData>(applied) };
}

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), "sigma-catalog-actions-"));
  server = createServerState();
  vi.stubEnv("SIGMA_COLLABORATION_URL", collaborationUrl);
  vi.stubEnv("SIGMA_COLLABORATION_REVISION", revision);
  vi.stubEnv("SIGMA_AGENT_TOKEN", token);
  for (const name of [
    "SIGMA_STUDIO_USER_DATA_DIR", "SIGMA_STUDIO_DATA_DIR", "SIGMA_STUDIO_RUN_CONTEXT_FILE",
    "SIGMA_STUDIO_RENDER_BRIDGE_FILE", "SIGMA_STUDIO_MCP_PROVIDER", "SIGMA_STUDIO_EXTERNAL_AGENT", "SIGMA_STUDIO_UI_LOCALE",
  ]) vi.stubEnv(name, undefined);
  vi.stubGlobal("fetch", async (input: URL, init: RequestInit = {}) => {
    if (input.origin !== collaborationUrl) throw new Error(`unexpected fetch origin: ${input.origin}`);
    const route = input.pathname;
    const body = typeof init.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : {};
    if (route === "/agent/whoami") return reply(server.identity);
    if (route === "/catalog/delta") return reply({ revision: server.revision, nodes: server.nodes, tombstones: [] });
    const snapshotMatch = /^\/documents\/([^/]+)\/snapshot$/u.exec(route);
    if (snapshotMatch) {
      const fileId = decodeURIComponent(snapshotMatch[1]!);
      const state = server.snapshots.get(fileId);
      return state
        ? reply({ state, role: "editor", epoch: 1, protocol: 1 })
        : reply({ error: "NOT_FOUND" }, 404);
    }
    const initializeMatch = /^\/documents\/([^/]+)\/initialize$/u.exec(route);
    if (initializeMatch) {
      const fileId = decodeURIComponent(initializeMatch[1]!);
      const document = parseSigmaDocument(body.document);
      server.documents.set(fileId, document);
      server.snapshots.set(fileId, encodeSnapshot(document, fileId));
      return reply({ seq: 0 });
    }
    if (route === "/agent/catalog/plan") {
      const request = body as unknown as PlanRequest;
      server.planRequests.push(request);
      if (server.planStatus !== undefined) return reply({ error: server.planError ?? "NOT_FOUND" }, server.planStatus);
      const candidate = buildPlan(request);
      if (!candidate) return reply({ error: "NOT_FOUND" }, 404);
      const plan = server.planOverride ? server.planOverride(request, candidate) : candidate;
      if (plan instanceof Response) return plan;
      if (typeof plan.planId === "string" && typeof plan.operationId === "string") {
        server.issuedPlans.set(plan.planId, { request, operationId: plan.operationId });
      }
      return reply(plan);
    }
    if (route === "/agent/catalog/commit") {
      const commit = body as unknown as CommitRequest;
      server.commitRequests.push(commit);
      if (server.commitStatus !== undefined) return reply({ error: server.commitError ?? "NOT_FOUND" }, server.commitStatus);
      const replyWithOverride = (receipt: Record<string, unknown>) => {
        const overridden = server.commitOverride ? server.commitOverride(commit, receipt) : receipt;
        return overridden instanceof Response ? overridden : reply(overridden);
      };
      const existing = server.commitsByOperation.get(commit.operationId);
      if (existing) return replyWithOverride(existing);
      const issued = server.issuedPlans.get(commit.planId);
      if (!issued || issued.operationId !== commit.operationId || JSON.stringify(issued.request) !== JSON.stringify(commit.request)) {
        return reply({ error: "PLAN_NOT_FOUND" }, 409);
      }
      const receipt = applyCommit(commit);
      if (!receipt) return reply({ error: "NOT_FOUND" }, 404);
      server.commitsByOperation.set(commit.operationId, receipt);
      if (server.loseNextCommitResponse) {
        server.loseNextCommitResponse = false;
        return new Response("{", { status: 200, headers: { "content-type": "application/json" } });
      }
      return replyWithOverride(receipt);
    }
    if (route === "/catalog/nodes") {
      const nodeId = randomUUID();
      const parentId = typeof body.parentId === "string" ? body.parentId : null;
      const name = typeof body.name === "string" ? body.name : "";
      server.nodes.push(makeNode("folder", nodeId, parentId, name));
      server.revision += 1;
      return reply({ nodeId, sharedDocumentId: null, state: "active" });
    }
    if (route === "/documents") {
      const nodeId = randomUUID();
      const sharedDocumentId = randomUUID();
      const parentId = typeof body.parentId === "string" ? body.parentId : null;
      const title = typeof body.title === "string" ? body.title : "";
      const document = parseSigmaDocument(createBlankDocument(title));
      server.documents.set(sharedDocumentId, document);
      server.snapshots.set(sharedDocumentId, encodeSnapshot(document, sharedDocumentId));
      server.nodes.push(makeNode("document", nodeId, parentId, title, sharedDocumentId));
      server.revision += 1;
      return reply({ nodeId, sharedDocumentId, state: "initializing" });
    }
    return reply({ error: "NOT_FOUND" }, 404);
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await rm(directory, { recursive: true, force: true });
});

it("previews an organize action, requires --yes with the reviewed plan and operation IDs, and commits the same request", async () => {
  const workspaceId = addWorkspace("数学");
  const folderId = addFolder("単元", workspaceId);
  const { nodeId } = addDocumentNode({ name: "教材", parentId: folderId, document: makeDocument("教材", "本文") });

  const preview = await sigma("organize", "rename", nodeId, "--name", "改訂教材");
  const plan = outputData<PlannedData>(preview);
  expect(plan).toMatchObject({
    action: "rename",
    dryRun: true,
    applied: false,
    ownerId: owner.userId,
    initialScope: null,
    target: { id: nodeId, name: "改訂教材" },
    counts: { files: 1, folders: 0 },
  });
  expect(plan.planId).toEqual(expect.any(String));
  expect(plan.operationId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu);
  expect(server.planRequests).toEqual([{ action: "rename", targetId: nodeId, name: "改訂教材" }]);
  expect(server.commitRequests).toEqual([]);

  expect((await failureOf(sigma("organize", "rename", nodeId, "--name", "改訂教材", "--yes"))).code).toBe("INVALID_INPUT");
  expect((await failureOf(sigma("organize", "rename", nodeId, "--name", "改訂教材", "--yes", "--plan", plan.planId))).code).toBe("INVALID_INPUT");
  expect((await failureOf(sigma(
    "organize", "rename", nodeId, "--name", "改訂教材", "--yes", "--plan", plan.planId, "--operation-id", "not-a-uuid",
  ))).code).toBe("INVALID_INPUT");
  expect(server.commitRequests).toEqual([]);
  expect(server.nodes.find((node) => node.id === nodeId)?.name).toBe("教材");

  const applied = await sigma(
    "organize", "rename", nodeId, "--name", "改訂教材", "--yes", "--plan", plan.planId, "--operation-id", plan.operationId,
  );
  expect(outputData<ReceiptData>(applied)).toMatchObject({
    action: "rename",
    targetId: nodeId,
    nodeId,
    planId: plan.planId,
    operationId: plan.operationId,
    dryRun: false,
    applied: true,
  });
  expect(server.commitRequests).toEqual([{
    operationId: plan.operationId,
    planId: plan.planId,
    request: { action: "rename", targetId: nodeId, name: "改訂教材" },
  }]);
  expect(server.nodes.find((node) => node.id === nodeId)?.name).toBe("改訂教材");
});

it("does not commit during --dry-run even when --yes is given", async () => {
  const workspaceId = addWorkspace("数学");
  const folderId = addFolder("単元", workspaceId);
  const { nodeId } = addDocumentNode({ name: "教材", parentId: folderId });

  const result = await sigma("organize", "move", nodeId, "--parent", workspaceId, "--dry-run", "--yes");
  expect(outputData<PlannedData>(result)).toMatchObject({
    action: "move",
    target: { id: nodeId, parent: workspaceId },
    dryRun: true,
    applied: false,
  });
  expect(server.planRequests).toEqual([{ action: "move", targetId: nodeId, parent: workspaceId }]);
  expect(server.commitRequests).toEqual([]);
  expect(server.nodes.find((node) => node.id === nodeId)?.parentId).toBe(folderId);
});

it("keeps IDs through rename and move and reloads the node with list and read", async () => {
  const workspaceId = addWorkspace("数学");
  const folderId = addFolder("単元", workspaceId);
  const childFolderId = addFolder("第1章", folderId);
  const { nodeId, fileId } = addDocumentNode({
    name: "教材",
    parentId: childFolderId,
    document: makeDocument("教材", "移動する本文"),
  });

  const renamed = await organizeWithPlan("rename", nodeId, "--name", "改訂教材");
  expect(renamed.plan.target).toMatchObject({ id: nodeId, name: "改訂教材" });
  expect(renamed.receipt).toMatchObject({
    planId: renamed.plan.planId,
    operationId: renamed.plan.operationId,
    targetId: nodeId,
    nodeId,
    applied: true,
  });

  let overview = listedOverview(await sigma("list", "--workspace", workspaceId));
  expect(overview.files).toEqual([expect.objectContaining({
    fileId,
    nodeId,
    title: "改訂教材",
    workspaceId,
    folderId: childFolderId,
  })]);
  let read = outputData<ReadData>(await sigma("read", fileId, "--full"));
  expect(read.file).toMatchObject({ fileId, nodeId, title: "改訂教材", workspaceId, folderId: childFolderId });
  expect(read.document.metadata.title).toBe("改訂教材");
  expect(read.document.content).toEqual([expect.objectContaining({ id: "p_1" })]);

  const moved = await organizeWithPlan("move", nodeId, "--parent", folderId);
  expect(moved.plan.target).toMatchObject({ id: nodeId, name: "改訂教材", parent: folderId });
  expect(moved.receipt).toMatchObject({
    planId: moved.plan.planId,
    operationId: moved.plan.operationId,
    targetId: nodeId,
    nodeId,
    applied: true,
  });

  overview = listedOverview(await sigma("list", "--workspace", workspaceId));
  expect(overview.files).toEqual([expect.objectContaining({
    fileId,
    nodeId,
    title: "改訂教材",
    workspaceId,
    folderId,
  })]);
  read = outputData<ReadData>(await sigma("read", fileId, "--full"));
  expect(read.file).toMatchObject({ fileId, nodeId, title: "改訂教材", workspaceId, folderId });
  expect(read.document.content).toEqual([expect.objectContaining({ id: "p_1" })]);
});

it("copies a folder with documents, images and child folders using fresh IDs while keeping the originals", async () => {
  const workspaceId = addWorkspace("数学");
  const sourceFolderId = addFolder("原本", workspaceId);
  const childFolderId = addFolder("章", sourceFolderId);
  const imageDoc = addDocumentNode({
    name: "画像教材",
    parentId: childFolderId,
    document: documentWithImage("画像教材"),
  });
  const textDoc = addDocumentNode({
    name: "本文教材",
    parentId: sourceFolderId,
    document: makeDocument("本文教材", "本文"),
  });

  const preview = await sigma("organize", "copy", sourceFolderId, "--parent", workspaceId, "--name", "複製");
  const plan = outputData<PlannedData>(preview);
  expect(plan).toMatchObject({
    action: "copy",
    target: { id: sourceFolderId, name: "複製", parent: workspaceId },
    counts: { files: 2, folders: 2 },
    dryRun: true,
    applied: false,
  });
  expect(server.planRequests).toEqual([{
    action: "copy", targetId: sourceFolderId, parent: workspaceId, name: "複製",
  }]);

  const applied = await sigma(
    "organize", "copy", sourceFolderId, "--parent", workspaceId, "--name", "複製",
    "--yes", "--plan", plan.planId, "--operation-id", plan.operationId,
  );
  const receipt = outputData<ReceiptData>(applied);
  expect(receipt).toMatchObject({ action: "copy", applied: true, dryRun: false });
  expect(receipt.operationId).toBe(plan.operationId);
  expect(receipt.planId).toBe(plan.planId);
  expect(receipt.targetId).not.toBe(sourceFolderId);
  expect(receipt.ids).toHaveLength(4);
  expect(new Set(receipt.ids).size).toBe(4);
  expect(receipt.folderIds).toHaveLength(2);
  expect(receipt.fileIds).toHaveLength(2);

  const originals = new Set([
    sourceFolderId, childFolderId, imageDoc.nodeId, textDoc.nodeId, imageDoc.fileId, textDoc.fileId,
  ]);
  for (const id of [...(receipt.ids ?? []), ...(receipt.folderIds ?? []), ...(receipt.fileIds ?? [])]) {
    expect(originals.has(id)).toBe(false);
  }
  expect(server.commitRequests).toEqual([{
    operationId: plan.operationId,
    planId: plan.planId,
    request: { action: "copy", targetId: sourceFolderId, parent: workspaceId, name: "複製" },
  }]);

  const overview = listedOverview(await sigma("list", "--workspace", workspaceId));
  const copiedRoot = overview.folders.find((folder) => folder.name === "複製" && folder.parentFolderId === null);
  expect(copiedRoot).toMatchObject({ name: "複製", workspaceId, parentFolderId: null });
  expect(copiedRoot!.id).not.toBe(sourceFolderId);
  expect(overview.folders).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: sourceFolderId, name: "原本", parentFolderId: null }),
    expect.objectContaining({ id: childFolderId, name: "章", parentFolderId: sourceFolderId }),
    expect.objectContaining({ id: copiedRoot!.id, name: "複製", parentFolderId: null }),
  ]));
  const copiedChild = overview.folders.find((folder) => folder.name === "章" && folder.parentFolderId === copiedRoot!.id);
  expect(copiedChild).toMatchObject({ name: "章", workspaceId, parentFolderId: copiedRoot!.id });
  expect(copiedChild!.id).not.toBe(childFolderId);

  const copiedImage = overview.files.find((file) => file.title === "画像教材" && file.fileId !== imageDoc.fileId);
  expect(copiedImage).toMatchObject({
    title: "画像教材",
    workspaceId,
    folderId: copiedChild!.id,
  });
  expect(copiedImage!.nodeId).not.toBe(imageDoc.nodeId);
  expect(receipt.fileIds).toContain(copiedImage!.fileId);
  const copiedText = overview.files.find((file) => file.title === "本文教材" && file.fileId !== textDoc.fileId);
  expect(copiedText).toMatchObject({ title: "本文教材", workspaceId, folderId: copiedRoot!.id });
  expect(copiedText!.fileId).not.toBe(textDoc.fileId);
  expect(overview.files).toEqual(expect.arrayContaining([
    expect.objectContaining({ fileId: imageDoc.fileId, nodeId: imageDoc.nodeId, title: "画像教材" }),
    expect.objectContaining({ fileId: textDoc.fileId, nodeId: textDoc.nodeId, title: "本文教材" }),
  ]));

  const copiedRead = outputData<ReadData>(await sigma("read", copiedImage!.fileId, "--full"));
  expect(copiedRead.file).toMatchObject({
    fileId: copiedImage!.fileId,
    nodeId: copiedImage!.nodeId,
    title: "画像教材",
    workspaceId,
    folderId: copiedChild!.id,
  });
  const overlay = copiedRead.document.pageLayout?.overlay as {
    overlaySnapshot?: {
      shapes?: Record<string, unknown>[];
      assets?: Record<string, { props?: { src?: string } }>;
    };
  } | undefined;
  expect(overlay?.overlaySnapshot?.shapes?.[0]).toMatchObject({
    id: "image_1", type: "image", props: { assetId: "a" },
  });
  expect(overlay?.overlaySnapshot?.assets?.a?.props?.src).toBe(imageSource);

  const originalRead = outputData<ReadData>(await sigma("read", imageDoc.fileId, "--full"));
  expect(originalRead.file).toMatchObject({ fileId: imageDoc.fileId, nodeId: imageDoc.nodeId, title: "画像教材" });
  expect(JSON.stringify(originalRead.document)).toContain(imageSource);
});

it("deletes only after explicit confirmation and previews a non-restorable delete without committing", async () => {
  const workspaceId = addWorkspace("数学");
  const folderId = addFolder("消す単元", workspaceId);
  const childFolderId = addFolder("章", folderId);
  const { nodeId, fileId } = addDocumentNode({
    name: "消す教材",
    parentId: childFolderId,
    document: makeDocument("消す教材", "削除本文"),
  });

  const preview = await sigma("organize", "delete", folderId);
  const plan = outputData<PlannedData>(preview);
  expect(plan).toMatchObject({
    action: "delete",
    restorable: true,
    counts: { files: 1, folders: 2 },
    dryRun: true,
    applied: false,
  });
  expect(server.commitRequests).toEqual([]);
  expect(server.nodes.find((node) => node.id === folderId)?.state).toBe("active");

  server.planOverride = (_request, candidate) => ({ ...candidate, restorable: false });
  const permanent = await sigma("organize", "delete", folderId);
  expect(outputData<PlannedData>(permanent)).toMatchObject({
    action: "delete",
    restorable: false,
    dryRun: true,
    applied: false,
  });
  expect(server.commitRequests).toEqual([]);
  expect(server.nodes.find((node) => node.id === folderId)?.state).toBe("active");
  server.planOverride = undefined;

  const applied = await sigma(
    "organize", "delete", folderId, "--yes", "--plan", plan.planId, "--operation-id", plan.operationId,
  );
  const receipt = outputData<ReceiptData>(applied);
  expect(receipt).toMatchObject({
    action: "delete",
    targetId: folderId,
    nodeId: folderId,
    planId: plan.planId,
    operationId: plan.operationId,
    applied: true,
    dryRun: false,
  });
  expect(receipt.deletedIds).toEqual(expect.arrayContaining([folderId, childFolderId, nodeId]));
  expect(server.commitRequests).toEqual([{
    operationId: plan.operationId,
    planId: plan.planId,
    request: { action: "delete", targetId: folderId },
  }]);

  const overview = listedOverview(await sigma("list", "--workspace", workspaceId));
  expect(overview.folders).toEqual([]);
  expect(overview.files).toEqual([]);
  expect(server.nodes.find((node) => node.id === folderId)?.state).toBe("deleted");
  expect(server.nodes.find((node) => node.id === childFolderId)?.state).toBe("deleted");
  expect(server.nodes.find((node) => node.id === nodeId)?.state).toBe("deleted");
  expect((await failureOf(sigma("read", fileId, "--full"))).code).toBe("NOT_FOUND");
});

it("reports access denied, legacy servers and invalid scopes without committing", async () => {
  const workspaceId = addWorkspace("数学");
  const sourceFolderId = addFolder("移動元", workspaceId);
  const targetFolderId = addFolder("移動先", workspaceId);
  const { nodeId } = addDocumentNode({ name: "教材", parentId: sourceFolderId });

  server.identity = { ...owner, access: "read" };
  const forbidden = await failureOf(sigma("organize", "move", nodeId, "--parent", targetFolderId));
  expect(forbidden.code).toBe("CATALOG_ACTION_FORBIDDEN");
  expect(server.planRequests).toEqual([]);
  expect(server.commitRequests).toEqual([]);
  server.identity = { ...owner };

  server.planOverride = (_request, candidate) => ({ ...candidate, allowed: false, reason: "共有範囲外" });
  const denied = await failureOf(sigma("organize", "move", nodeId, "--parent", targetFolderId));
  expect(denied.code).toBe("CATALOG_ACTION_NOT_ALLOWED");
  expect(denied.message).toContain("共有範囲外");
  expect(server.commitRequests).toEqual([]);
  server.planOverride = undefined;

  server.planRequests = [];
  server.planOverride = (_request, candidate) => ({ ...candidate, scopeChanged: true });
  const scopeChanged = await failureOf(sigma("organize", "move", nodeId, "--parent", targetFolderId));
  expect(scopeChanged.code).toBe("CATALOG_SCOPE_CHANGED");
  expect(server.commitRequests).toEqual([]);
  server.planOverride = undefined;

  server.planOverride = (_request, candidate) => ({ ...candidate, initialScope: 42 });
  const invalidScope = await failureOf(sigma("organize", "move", nodeId, "--parent", targetFolderId));
  expect(invalidScope.code).toBe("INVALID_CATALOG_RESPONSE");
  expect(server.commitRequests).toEqual([]);
  server.planOverride = undefined;

  server.planStatus = 404;
  server.planError = "NOT_FOUND";
  const legacyPlan = await failureOf(sigma("organize", "move", nodeId, "--parent", targetFolderId));
  expect(legacyPlan.code).toBe("CATALOG_ACTIONS_UNSUPPORTED");
  expect(server.commitRequests).toEqual([]);
  server.planStatus = undefined;
  server.planError = undefined;

  const preview = await sigma("organize", "move", nodeId, "--parent", targetFolderId);
  const plan = outputData<PlannedData>(preview);
  server.commitStatus = 405;
  server.commitError = "HTTP_405";
  const legacyCommit = await failureOf(sigma(
    "organize", "move", nodeId, "--parent", targetFolderId,
    "--yes", "--plan", plan.planId, "--operation-id", plan.operationId,
  ));
  expect(legacyCommit.code).toBe("CATALOG_ACTIONS_UNSUPPORTED");
  expect(server.nodes.find((node) => node.id === nodeId)?.parentId).toBe(sourceFolderId);
  server.commitStatus = undefined;
  server.commitError = undefined;
});

it("stops without committing or changing anything when the server refuses copy with COPY_UNSUPPORTED", async () => {
  const workspaceId = addWorkspace("数学");
  const { nodeId } = addDocumentNode({ name: "教材", parentId: workspaceId });
  const nodesBefore = structuredClone(server.nodes);
  server.planOverride = (_request, candidate) => ({ ...candidate, allowed: false, reason: "COPY_UNSUPPORTED" });

  const failure = await reportedFailure(sigma("organize", "copy", nodeId, "--name", "控え", "--dry-run"));
  expect(failure.exitCode).toBe(1);
  expect(failure.error).toMatchObject({
    code: "CATALOG_ACTION_NOT_ALLOWED",
    retryable: false,
    details: { reason: "COPY_UNSUPPORTED" },
  });
  expect(failure.error.message).toContain("COPY_UNSUPPORTED");
  expect(failure.error.message).toContain("接続先の共有サーバーは、教材やフォルダーの複製にまだ対応していません");
  expect(failure.error.message).toContain("共有ライブラリは変更していません。");
  expect(failure.error.nextAction).toContain("organize rename / move / delete");
  expect(server.planRequests).toEqual([{ action: "copy", targetId: nodeId, name: "控え" }]);
  expect(server.commitRequests).toEqual([]);
  expect(server.nodes).toEqual(nodesBefore);
  server.planOverride = undefined;
});

it("stops without committing or changing anything when the server refuses an organization workspace with ORGANIZATION_UNSUPPORTED", async () => {
  const organizationId = randomUUID();
  const nodesBefore = structuredClone(server.nodes);
  server.planOverride = (_request, candidate) => ({ ...candidate, allowed: false, reason: "ORGANIZATION_UNSUPPORTED" });

  const failure = await reportedFailure(sigma("create-workspace", "数学", "--organization", organizationId, "--dry-run"));
  expect(failure.exitCode).toBe(1);
  expect(failure.error).toMatchObject({
    code: "CATALOG_ACTION_NOT_ALLOWED",
    retryable: false,
    details: { reason: "ORGANIZATION_UNSUPPORTED" },
  });
  expect(failure.error.message).toContain("ORGANIZATION_UNSUPPORTED");
  expect(failure.error.message).toContain("接続先の共有サーバーは、組織のワークスペースの作成にまだ対応していません");
  expect(failure.error.message).toContain("ワークスペースは作成していません。");
  expect(failure.error.nextAction).toContain("`--organization` を付けずに実行すると、個人のワークスペースとして作れます。");
  expect(server.planRequests).toEqual([{ action: "create-workspace", name: "数学", organizationId }]);
  expect(server.commitRequests).toEqual([]);
  expect(server.nodes).toEqual(nodesBefore);
  server.planOverride = undefined;
});

it("stops without committing or changing anything when the server refuses copy with only a refusal response", async () => {
  const workspaceId = addWorkspace("数学");
  const { nodeId } = addDocumentNode({ name: "教材", parentId: workspaceId });
  const nodesBefore = structuredClone(server.nodes);
  server.planOverride = () => ({ action: "copy", allowed: false, reason: "COPY_UNSUPPORTED" });

  const failure = await reportedFailure(sigma("organize", "copy", nodeId, "--name", "控え", "--dry-run"));
  expect(failure.exitCode).toBe(1);
  expect(failure.error).toMatchObject({
    code: "CATALOG_ACTION_NOT_ALLOWED",
    retryable: false,
    details: { reason: "COPY_UNSUPPORTED" },
  });
  expect(failure.error.message).toContain("COPY_UNSUPPORTED");
  expect(failure.error.message).toContain("接続先の共有サーバーは、教材やフォルダーの複製にまだ対応していません");
  expect(failure.error.message).toContain("共有ライブラリは変更していません。");
  expect(failure.error.nextAction).toContain("organize rename / move / delete");
  expect(server.planRequests).toEqual([{ action: "copy", targetId: nodeId, name: "控え" }]);
  expect(server.commitRequests).toEqual([]);
  expect(server.nodes).toEqual(nodesBefore);
  server.planOverride = undefined;
});

it("previews workspace creation with its owner, applies it, and then lists, creates folder and document, and reads them under it", async () => {
  const preview = await sigma("create-workspace", "数学");
  const plan = outputData<PlannedData>(preview);
  expect(plan).toMatchObject({
    action: "create-workspace",
    ownerId: owner.userId,
    initialScope: null,
    target: { name: "数学" },
    counts: { files: 0, folders: 0 },
    dryRun: true,
    applied: false,
  });
  expect(server.planRequests).toEqual([{ action: "create-workspace", name: "数学" }]);
  expect(server.commitRequests).toEqual([]);

  const applied = await sigma(
    "create-workspace", "数学", "--yes", "--plan", plan.planId, "--operation-id", plan.operationId,
  );
  const receipt = outputData<ReceiptData>(applied);
  expect(receipt).toMatchObject({
    action: "create-workspace",
    planId: plan.planId,
    operationId: plan.operationId,
    applied: true,
    dryRun: false,
  });
  expect(receipt.workspaceId).toEqual(expect.any(String));
  const workspaceId = receipt.workspaceId!;
  expect(server.commitRequests).toEqual([{
    operationId: plan.operationId,
    planId: plan.planId,
    request: { action: "create-workspace", name: "数学" },
  }]);

  const initial = listedOverview(await sigma("list", "--workspace", workspaceId));
  expect(initial.workspaces).toEqual([expect.objectContaining({ id: workspaceId, name: "数学" })]);
  expect(initial.folders).toEqual([]);
  expect(initial.files).toEqual([]);

  const folderResult = await sigma("create-folder", "単元", "--parent", workspaceId);
  const folder = outputData<{ nodeId: string; sharedDocumentId: null; state: string; operationId: string }>(folderResult);
  expect(folder).toMatchObject({ sharedDocumentId: null, state: "active" });
  const folderId = folder.nodeId;

  const createResult = await sigma("create", "教材", "--parent", folderId);
  const created = outputData<{ nodeId: string; fileId: string; sharedDocumentId: string; state: string; operationId: string }>(createResult);
  expect(created).toMatchObject({ state: "active" });
  expect(created.sharedDocumentId).toBe(created.fileId);
  const fileId = created.fileId;

  const listed = listedOverview(await sigma("list", "--workspace", workspaceId));
  expect(listed.workspaces).toEqual([expect.objectContaining({ id: workspaceId, name: "数学" })]);
  expect(listed.folders).toEqual([expect.objectContaining({
    id: folderId, name: "単元", workspaceId, parentFolderId: null,
  })]);
  expect(listed.files).toEqual([expect.objectContaining({
    fileId, nodeId: created.nodeId, title: "教材", workspaceId, folderId,
  })]);

  const read = outputData<ReadData>(await sigma("read", fileId, "--full"));
  expect(read.file).toMatchObject({
    fileId, nodeId: created.nodeId, title: "教材", workspaceId, folderId,
  });
  expect(read.document.metadata.title).toBe("教材");
});

it("retries a lost commit response with the same plan and operation IDs without duplicating the copy", async () => {
  const workspaceId = addWorkspace("数学");
  const sourceFolderId = addFolder("原本", workspaceId);
  addDocumentNode({ name: "教材", parentId: sourceFolderId, document: makeDocument("教材", "本文") });

  const preview = await sigma("organize", "copy", sourceFolderId, "--parent", workspaceId, "--name", "複製");
  const plan = outputData<PlannedData>(preview);
  const applyArgs = [
    "organize", "copy", sourceFolderId, "--parent", workspaceId, "--name", "複製",
    "--yes", "--plan", plan.planId, "--operation-id", plan.operationId,
  ];

  server.loseNextCommitResponse = true;
  const lost = await failureOf(sigma(...applyArgs));
  expect(lost.code).toBe("CATALOG_COMMIT_UNCONFIRMED");
  expect(server.commitRequests).toHaveLength(1);
  const copiedBeforeRetry = server.nodes.filter((node) => node.kind === "folder" && node.name === "複製");
  expect(copiedBeforeRetry).toHaveLength(1);
  const nodeCountAfterFirst = server.nodes.length;

  const retried = await sigma(...applyArgs);
  const receipt = outputData<ReceiptData>(retried);
  expect(receipt).toMatchObject({
    planId: plan.planId,
    operationId: plan.operationId,
    applied: true,
    dryRun: false,
  });
  expect(server.commitRequests).toHaveLength(2);
  expect(server.commitRequests[1]).toEqual(server.commitRequests[0]);
  expect(server.commitRequests[1]?.operationId).toBe(plan.operationId);
  expect(server.commitRequests[1]?.planId).toBe(plan.planId);
  expect(server.nodes.length).toBe(nodeCountAfterFirst);
  expect(server.nodes.filter((node) => node.kind === "folder" && node.name === "複製")).toHaveLength(1);
  expect(receipt.targetId).toBe(copiedBeforeRetry[0]!.id);
});

it("refuses commit receipts whose planId or operationId is mismatched or missing", async () => {
  const workspaceId = addWorkspace("数学");
  const folderId = addFolder("単元", workspaceId);
  const { nodeId } = addDocumentNode({ name: "教材", parentId: folderId });

  const preview = await sigma("organize", "rename", nodeId, "--name", "改訂教材");
  const plan = outputData<PlannedData>(preview);
  const applyArgs = [
    "organize", "rename", nodeId, "--name", "改訂教材",
    "--yes", "--plan", plan.planId, "--operation-id", plan.operationId,
  ];

  server.commitOverride = (_body, receipt) => ({ ...receipt, operationId: randomUUID() });
  const mismatchedOperation = await failureOf(sigma(...applyArgs));
  expect(mismatchedOperation.code).toBe("CATALOG_RECEIPT_MISMATCH");
  expect(mismatchedOperation.message).toContain("operationId");

  server.commitOverride = (_body, receipt) => ({ ...receipt, planId: "plan_other" });
  const mismatchedPlan = await failureOf(sigma(...applyArgs));
  expect(mismatchedPlan.code).toBe("CATALOG_RECEIPT_MISMATCH");
  expect(mismatchedPlan.message).toContain("planId");

  server.commitOverride = (_body, receipt) => {
    const copy = { ...receipt };
    delete copy.planId;
    return copy;
  };
  const missingPlan = await failureOf(sigma(...applyArgs));
  expect(missingPlan.code).toBe("INVALID_CATALOG_RESPONSE");

  server.commitOverride = (_body, receipt) => {
    const copy = { ...receipt };
    delete copy.operationId;
    return copy;
  };
  const missingOperation = await failureOf(sigma(...applyArgs));
  expect(missingOperation.code).toBe("INVALID_CATALOG_RESPONSE");

  server.commitOverride = undefined;
  const applied = await sigma(...applyArgs);
  expect(outputData<ReceiptData>(applied)).toMatchObject({
    action: "rename",
    planId: plan.planId,
    operationId: plan.operationId,
    targetId: nodeId,
    nodeId,
    applied: true,
    dryRun: false,
  });
});

it("retries a lost workspace creation response with the same plan and operation IDs without creating a second workspace", async () => {
  const preview = await sigma("create-workspace", "数学");
  const plan = outputData<PlannedData>(preview);
  const applyArgs = [
    "create-workspace", "数学",
    "--yes", "--plan", plan.planId, "--operation-id", plan.operationId,
  ];

  server.loseNextCommitResponse = true;
  const lost = await failureOf(sigma(...applyArgs));
  expect(lost.code).toBe("CATALOG_COMMIT_UNCONFIRMED");
  expect(server.commitRequests).toHaveLength(1);
  expect(server.nodes.filter((node) => node.kind === "workspace" && node.name === "数学")).toHaveLength(1);

  const retried = await sigma(...applyArgs);
  const receipt = outputData<ReceiptData>(retried);
  expect(receipt).toMatchObject({
    action: "create-workspace",
    planId: plan.planId,
    operationId: plan.operationId,
    applied: true,
    dryRun: false,
  });
  expect(receipt.workspaceId).toEqual(expect.any(String));
  const workspaceId = receipt.workspaceId!;
  expect(server.commitRequests).toHaveLength(2);
  expect(server.commitRequests[1]).toEqual(server.commitRequests[0]);
  expect(server.nodes.filter((node) => node.kind === "workspace" && node.name === "数学")).toHaveLength(1);
  const overview = listedOverview(await sigma("list", "--workspace", workspaceId));
  expect(overview.workspaces).toEqual([expect.objectContaining({ id: workspaceId, name: "数学" })]);
});
