import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { toBase64 } from "@/features/collaboration/model/protocol";
import { SharedDocument } from "@/features/collaboration/model/shared-document";
import type { ObjectValue } from "@/features/collaboration/model/value";
import { createBlankDocument } from "@/lib/blank-document";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import type { AgentIdentity } from "./agent-client";
import * as pdfExport from "./pdf-export";
import type { DocumentPreviewResult } from "./pdf-export";
import { runSigma } from "./sigma";

vi.mock("./pdf-export", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./pdf-export")>();
  return { ...actual, renderDocumentPreview: vi.fn() };
});

const fileId = "44444444-4444-4444-8444-444444444444";
const nodeId = "33333333-3333-4333-8333-333333333333";
const token = "sga_" + "a".repeat(43);
const serverRevision = "print-inspection-test";
const collaborationUrl = "http://127.0.0.1:43125";
const capabilityKeys = [
  "read", "editDocument", "createChildren", "rename", "move", "deleteDescendants",
  "invite", "manageEditorViewer", "appointAdmin", "stopRootShare", "deleteRootShare", "restoreDocument", "startHierarchyShare",
];

interface RequestRecord {
  method: string;
  path: string;
}

type CliResult = Awaited<ReturnType<typeof runSigma>>;

const reply = (value: unknown, status = 200) => Response.json(value, { status });
const paragraph = (id: string, text: string) => ({ id, type: "paragraph", children: [{ type: "text", text }] });
const sigma = (...args: string[]) => runSigma(["--state-dir", directory, ...args]);
const outputText = (result: CliResult | undefined) => JSON.stringify(result?.output ?? null);

function capabilitiesFor(canEdit: boolean): Record<string, boolean> {
  return Object.fromEntries(capabilityKeys.map((key) => [key, key === "read" ? true : key === "editDocument" ? canEdit : false]));
}

const identity: AgentIdentity = {
  userId: "11111111-1111-4111-8111-111111111111",
  tokenId: "22222222-2222-4222-8222-222222222222",
  label: "Print inspection test",
  access: "write",
  canCreate: true,
  nodeIds: null,
  expiresAt: "2030-01-01T00:00:00Z",
  serverRevision,
};

const catalog = {
  revision: 1,
  tombstones: [],
  nodes: [{
    id: nodeId, kind: "document", parentId: null, name: "印刷検査", isShareRoot: true,
    ownerId: identity.userId, createdBy: identity.userId, sharedDocumentId: fileId,
    state: "active", role: "editor", capabilities: capabilitiesFor(true), titleVersion: 1, revision: 1,
  }],
};

function previewResult(): DocumentPreviewResult {
  return {
    pageCount: 2,
    pageWidthMm: 210,
    pageHeightMm: 297,
    inspection: {
      issues: [
        { code: "overlap", id: "blk_a", otherId: "blk_b", page: 1 },
        { code: "overlap", id: "blk_c", otherId: "blk_d", page: 2 },
        { code: "clip", id: "shape_fixture", otherId: "blk_geometry", page: 2, message: "fixture-clip-warning" },
      ],
      blocks: [{ id: "blk_geometry", page: 1, left: 1357, width: 2468, textBottom: 2222 }],
      shapes: [{ id: "shape_fixture", page: 2, x: 9753, y: 8642, left: 9753, right: 9853, top: 8642 }],
    },
  };
}

let directory: string;
let shared: SharedDocument;
let requests: RequestRecord[];
const renderPreview = vi.mocked(pdfExport.renderDocumentPreview);

function revisionOf(): number {
  return Number.parseInt(createHash("sha256").update(shared.snapshot()).digest("hex").slice(0, 13), 16) || 1;
}

function appendParagraph(id: string, text: string): void {
  const before = shared.project();
  const current = parseSigmaDocument(before);
  const next = { ...current, content: [...current.content, paragraph(id, text)] };
  shared.change(before, JSON.parse(JSON.stringify(next)) as ObjectValue);
}

function installServer(): void {
  vi.stubGlobal("fetch", async (input: URL, init: RequestInit = {}) => {
    if (input.origin !== collaborationUrl) throw new Error(`unexpected fetch origin: ${input.origin}`);
    const method = init.method ?? "GET";
    const route = input.pathname;
    requests.push({ method, path: route });
    if (route === "/agent/whoami") return reply(identity);
    if (route === "/catalog/delta") return reply(catalog);
    if (route === `/documents/${fileId}/snapshot`) {
      return reply({ state: toBase64(shared.snapshot()), role: "editor", epoch: 1, protocol: 1 });
    }
    if (route === `/documents/${fileId}/approve`) return reply({ error: "UNEXPECTED_WRITE" }, 500);
    return reply({ error: "NOT_FOUND" }, 404);
  });
}

function expectOk(result: CliResult | undefined): CliResult {
  expect(result, JSON.stringify(result ?? null)).toBeDefined();
  expect(result!.exitCode ?? 0, JSON.stringify(result!.output)).toBe(0);
  return result!;
}

async function errorOf(command: Promise<CliResult>): Promise<Record<string, unknown>> {
  try {
    const result = await command;
    const output = result?.output as { ok?: boolean; error?: Record<string, unknown> } | undefined;
    if (output?.error) return output.error;
    throw new Error(`expected failure, got ${JSON.stringify(result)}`);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("expected failure")) throw error;
    if (error && typeof error === "object") return error as Record<string, unknown>;
    throw error;
  }
}

function expectNoWrites(revision: number, bytes: Uint8Array): void {
  expect(requests.filter((request) => (
    request.path.includes("/approve") ||
    (request.method !== "GET" && !(request.method === "POST" && request.path === "/catalog/delta"))
  ))).toEqual([]);
  expect(revisionOf()).toBe(revision);
  expect(shared.snapshot()).toEqual(bytes);
}

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), "sigma-print-inspection-"));
  requests = [];
  shared = new SharedDocument();
  const initial = parseSigmaDocument({
    ...createBlankDocument("印刷検査"),
    content: [paragraph("p_fixture", "式 x+2=5 を解く。")],
  });
  shared.initialize(JSON.parse(JSON.stringify(initial)) as ObjectValue, { sharedDocumentId: fileId, epoch: 1 });
  vi.stubEnv("SIGMA_COLLABORATION_URL", collaborationUrl);
  vi.stubEnv("SIGMA_COLLABORATION_REVISION", serverRevision);
  vi.stubEnv("SIGMA_AGENT_TOKEN", token);
  for (const name of [
    "SIGMA_STUDIO_USER_DATA_DIR", "SIGMA_STUDIO_DATA_DIR", "SIGMA_STUDIO_RUN_CONTEXT_FILE",
    "SIGMA_STUDIO_RENDER_BRIDGE_FILE", "SIGMA_STUDIO_MCP_PROVIDER", "SIGMA_STUDIO_EXTERNAL_AGENT", "SIGMA_STUDIO_UI_LOCALE",
  ]) vi.stubEnv(name, undefined);
  installServer();
  renderPreview.mockReset();
  renderPreview.mockImplementation(async () => previewResult());
});

afterEach(async () => {
  shared?.destroy();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  renderPreview.mockReset();
  await rm(directory, { recursive: true, force: true });
});

it("adds print inspection to get_document_outline and get_edit_context without writing", async () => {
  const revision = revisionOf();
  const bytes = shared.snapshot();

  const outline = expectOk(await sigma("call", "get_document_outline", "--input", JSON.stringify({ fileId }), "--inspect"));
  const outlineText = outputText(outline);
  expect(outlineText).toContain("p_fixture");
  expect(outlineText).toContain("blk_geometry");
  expect(outlineText).toContain("1357");
  expect(outlineText).toContain("2468");
  expect(outlineText).toContain("shape_fixture");
  expect(outlineText).toContain("9753");
  expect(outlineText).toContain("8642");
  expect(outlineText).toContain("fixture-clip-warning");

  const context = expectOk(await sigma("call", "get_edit_context", "--input", JSON.stringify({ fileId }), "--inspect"));
  const contextText = outputText(context);
  expect(contextText).toContain("blk_geometry");
  expect(contextText).toContain("1357");
  expect(contextText).toContain("shape_fixture");
  expect(contextText).toContain("8642");
  expect(contextText).toContain("fixture-clip-warning");

  expectNoWrites(revision, bytes);
});

it("inspects a dry-run draft preview without a PDF and rejects a stale draft", async () => {
  const revision = revisionOf();
  const bytes = shared.snapshot();
  const draftFile = path.join(directory, "draft.json");
  expectOk(await sigma(
    "call", "insert_content",
    "--input", JSON.stringify({
      fileId,
      expectedRevision: revision,
      targetId: "END_OF_DOCUMENT",
      content: { format: "markdown", markdown: "追記する段落" },
    }),
    "--dry-run", "--draft-out", draftFile,
  ));
  expectNoWrites(revision, bytes);

  const preview = expectOk(await sigma("preview", draftFile, "--inspect"));
  const previewText = outputText(preview);
  expect(previewText).toContain("blk_geometry");
  expect(previewText).toContain("1357");
  expect(previewText).toContain("shape_fixture");
  expect(previewText).toContain("8642");
  expect(previewText).toContain("fixture-clip-warning");
  expectNoWrites(revision, bytes);

  appendParagraph("p_remote", "別の利用者の編集");
  const staleRevision = revisionOf();
  expect(staleRevision).not.toBe(revision);
  const stale = await errorOf(sigma("preview", draftFile, "--inspect"));
  expect(stale).toMatchObject({ code: "REVISION_MISMATCH" });
  expectNoWrites(staleRevision, shared.snapshot());
});

it("ignores only the requested overlap pair and keeps unrelated inspection warnings", async () => {
  const revision = revisionOf();
  const bytes = shared.snapshot();
  const draftFile = path.join(directory, "draft.json");
  expectOk(await sigma(
    "call", "insert_content",
    "--input", JSON.stringify({
      fileId,
      expectedRevision: revision,
      targetId: "END_OF_DOCUMENT",
      content: { format: "markdown", markdown: "重なりを確認する段落" },
    }),
    "--dry-run", "--draft-out", draftFile,
  ));

  const preview = expectOk(await sigma(
    "preview", draftFile, "--inspect", "--ignore-overlap", "blk_a,blk_b",
  ));
  const text = outputText(preview);
  const inspection = (JSON.parse(text) as { inspection: { issues: { id: string; otherId?: string }[]; ignoredOverlaps?: unknown } }).inspection;
  const issueIds = inspection.issues.flatMap((issue) => [issue.id, issue.otherId]);
  expect(issueIds).not.toContain("blk_a");
  expect(issueIds).not.toContain("blk_b");
  // The approved pair is echoed back once so the caller can see what was left out.
  expect(inspection.ignoredOverlaps).toEqual([{ id: "blk_a", otherId: "blk_b" }]);
  expect(text).toContain("blk_c");
  expect(text).toContain("blk_d");
  expect(text).toContain("shape_fixture");
  expect(text).toContain("fixture-clip-warning");
  expectNoWrites(revision, bytes);
});

it("rejects --inspect on a writing call before sending a write", async () => {
  const revision = revisionOf();
  const bytes = shared.snapshot();
  const before = requests.length;
  const rejected = await errorOf(sigma(
    "call", "insert_content",
    "--input", JSON.stringify({
      fileId,
      expectedRevision: revision,
      targetId: "END_OF_DOCUMENT",
      content: { format: "markdown", markdown: "書かない" },
    }),
    "--inspect",
  ));
  expect(rejected).toMatchObject({ code: "INVALID_INPUT" });
  const during = requests.slice(before);
  expect(during.every((request) => request.method === "GET")).toBe(true);
  expect(during.some((request) => request.path.includes("/documents/"))).toBe(false);
  expectNoWrites(revision, bytes);
});
