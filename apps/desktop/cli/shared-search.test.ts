import { mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { toBase64 } from "@/features/collaboration/model/protocol";
import { SharedDocument } from "@/features/collaboration/model/shared-document";
import type { ObjectValue } from "@/features/collaboration/model/value";
import { createBlankDocument } from "@/lib/blank-document";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import type { SigmaDocument } from "@/types/sigma-doc";
import { runSigma } from "./sigma";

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
  nodeIds: null,
  expiresAt: "2027-01-01T00:00:00Z",
  serverRevision: revision,
};

interface SearchMatch {
  blockId: string;
  blockType: string;
  areaPath: string;
  field: string;
  excerpt: string;
}
interface SearchDocument {
  fileId: string;
  title: string;
  updatedAt: string;
  score: number;
  workspaceId: string | null;
  folderId: string | null;
  matches: SearchMatch[];
}
interface SearchData {
  query: string;
  scope: string;
  limit: number;
  documents: SearchDocument[];
  totalMatchingDocuments: number;
  truncated: boolean;
  hasMore: boolean;
  nextCursor?: string;
  scanned: number;
  total: number;
  unread: number;
  errors: { fileId: string; title: string; code: string; message: string }[];
}
interface SearchOutput {
  ok: boolean;
  data?: SearchData;
  error?: { code: string; message: string; nextAction?: string; retryable?: boolean };
}
type CliResult = Awaited<ReturnType<typeof runSigma>>;

let directory: string;
let catalog: { revision: number; tombstones: never[]; nodes: Record<string, unknown>[] };
let snapshots: Map<string, string>;
let snapshotRequests: string[];
let catalogRequests: number;

const json = (value: unknown, status = 200) => Response.json(value, { status });
const sigma = (...args: string[]) => runSigma(["--state-dir", directory, ...args]);
const outputOf = (result: CliResult) => result?.output as SearchOutput;
const search = (...args: string[]) => sigma("search", ...args).then(outputOf);

const paragraph = (id: string, text: string) => ({ id, type: "paragraph", children: [{ type: "text", text }] });

function makeDocument(title: string, text: string, extraBlocks: Record<string, unknown>[] = []): SigmaDocument {
  return parseSigmaDocument({
    ...createBlankDocument(title),
    content: [paragraph("p_text", text), ...extraBlocks],
  });
}

function problemDocument(title: string, promptText: string): SigmaDocument {
  return parseSigmaDocument({
    ...createBlankDocument(title),
    content: [
      paragraph("p_body", "通常本文"),
      {
        type: "problem",
        id: "q_1",
        tags: [],
        lead: [],
        prompt: [paragraph("p_prompt", promptText)],
        solution: [],
        hints: [],
      },
    ],
  });
}

function encodeSnapshot(document: unknown, sharedDocumentId: string): string {
  const shared = new SharedDocument();
  try {
    shared.initialize(JSON.parse(JSON.stringify(document)) as ObjectValue, { sharedDocumentId, epoch: 1 });
    return toBase64(shared.snapshot());
  } finally {
    shared.destroy();
  }
}

function catalogNode(
  kind: "workspace" | "folder" | "document",
  id: string,
  parentId: string | null,
  name: string,
  extra: Record<string, unknown> = {},
) {
  return {
    id,
    kind,
    parentId,
    isShareRoot: kind === "document",
    ownerId: auth.userId,
    createdBy: auth.userId,
    name,
    sharedDocumentId: null,
    state: "active",
    role: "editor",
    capabilities: accessCapabilities,
    titleVersion: 1,
    revision: 1,
    ...extra,
  };
}

function addWorkspace(id: string, name: string) {
  catalog.nodes.push(catalogNode("workspace", id, null, name));
}

function addFolder(id: string, parentId: string, name: string) {
  catalog.nodes.push(catalogNode("folder", id, parentId, name));
}

function addDocument(options: {
  fileId: string;
  nodeId: string;
  title: string;
  document: unknown;
  folderId: string | null;
  workspaceId: string;
  read?: boolean;
  state?: string;
}) {
  catalog.nodes.push(catalogNode("document", options.nodeId, options.folderId ?? options.workspaceId, options.title, {
    sharedDocumentId: options.fileId,
    capabilities: { ...accessCapabilities, read: options.read !== false },
    state: options.state ?? "active",
  }));
  snapshots.set(options.fileId, encodeSnapshot(options.document, options.fileId));
}

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), "sigma-shared-search-"));
  catalog = { revision: 1, tombstones: [], nodes: [] };
  snapshots = new Map();
  snapshotRequests = [];
  catalogRequests = 0;
  vi.stubEnv("SIGMA_COLLABORATION_URL", "https://test.invalid");
  vi.stubEnv("SIGMA_COLLABORATION_REVISION", revision);
  vi.stubEnv("SIGMA_AGENT_TOKEN", token);
  for (const name of [
    "SIGMA_STUDIO_USER_DATA_DIR", "SIGMA_STUDIO_DATA_DIR", "SIGMA_STUDIO_RUN_CONTEXT_FILE",
    "SIGMA_STUDIO_RENDER_BRIDGE_FILE", "SIGMA_STUDIO_MCP_PROVIDER", "SIGMA_STUDIO_EXTERNAL_AGENT", "SIGMA_STUDIO_UI_LOCALE",
  ]) vi.stubEnv(name, undefined);
  vi.stubGlobal("fetch", async (input: URL) => {
    const route = input.pathname;
    if (route === "/agent/whoami") return json(auth);
    if (route === "/catalog/delta") {
      catalogRequests += 1;
      return json(catalog);
    }
    const match = /^\/documents\/([^/]+)\/snapshot$/u.exec(route);
    if (match) {
      const fileId = decodeURIComponent(match[1]!);
      snapshotRequests.push(fileId);
      const state = snapshots.get(fileId);
      return state
        ? json({ state, role: "editor", epoch: 1, protocol: 1 })
        : json({ error: "NOT_FOUND" }, 404);
    }
    return json({ error: "NOT_FOUND" }, 404);
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await rm(directory, { recursive: true, force: true });
});

it("searches 21+ shared documents with paging, same names, unreadable files and wrong scopes excluded before snapshot", async () => {
  const workspaceMain = "workspace_main";
  const workspaceOther = "workspace_other";
  const folderMain = "folder_main";
  addWorkspace(workspaceMain, "数学");
  addWorkspace(workspaceOther, "別ワークスペース");
  addFolder(folderMain, workspaceMain, "教材");

  const fileIds: string[] = [];
  for (let index = 0; index < 23; index += 1) {
    const fileId = `file_${String(index).padStart(2, "0")}`;
    const title = index < 2 ? "同名教材" : `教材${index}`;
    fileIds.push(fileId);
    addDocument({
      fileId,
      nodeId: `node_${index}`,
      title,
      document: makeDocument(title, `共通語 本文${index}`),
      folderId: folderMain,
      workspaceId: workspaceMain,
    });
  }

  const unreadableId = "file_unreadable";
  addDocument({
    fileId: unreadableId,
    nodeId: "node_unreadable",
    title: "読めない教材",
    document: { ...createBlankDocument("読めない教材"), content: [{ type: "unknownBlock", id: "bad_1" }] },
    folderId: folderMain,
    workspaceId: workspaceMain,
  });
  const hiddenId = "file_hidden";
  addDocument({
    fileId: hiddenId,
    nodeId: "node_hidden",
    title: "権限外教材",
    document: makeDocument("権限外教材", "共通語 権限外"),
    folderId: folderMain,
    workspaceId: workspaceMain,
    read: false,
  });
  const otherWorkspaceId = "file_other_workspace";
  addDocument({
    fileId: otherWorkspaceId,
    nodeId: "node_other_workspace",
    title: "別WS教材",
    document: makeDocument("別WS教材", "共通語 別WS"),
    folderId: null,
    workspaceId: workspaceOther,
  });

  const page1 = await search("共通語", "--workspace", workspaceMain, "--limit", "20");
  expect(page1.ok).toBe(true);
  expect(page1.data).toMatchObject({
    query: "共通語",
    scope: "all",
    limit: 20,
    totalMatchingDocuments: 23,
    truncated: true,
    hasMore: true,
    scanned: 24,
    total: 24,
    unread: 1,
  });
  expect(page1.data!.documents).toHaveLength(20);
  expect(page1.data!.nextCursor).toEqual(expect.any(String));
  expect(page1.data!.errors).toEqual([
    expect.objectContaining({ fileId: unreadableId, code: "DOCUMENT_UNSUPPORTED" }),
  ]);
  expect(catalogRequests).toBe(1);
  expect(snapshotRequests).not.toContain(hiddenId);
  expect(snapshotRequests).not.toContain(otherWorkspaceId);
  expect(snapshotRequests).toContain(unreadableId);
  for (const document of page1.data!.documents) {
    expect(document).toMatchObject({
      workspaceId: workspaceMain,
      folderId: folderMain,
      fileId: expect.any(String),
      matches: [expect.objectContaining({ areaPath: expect.any(String), excerpt: expect.stringContaining("共通語") })],
    });
  }

  const firstFileId = page1.data!.documents[0]!.fileId;
  expect(await sigma("read", firstFileId)).toMatchObject({
    output: { ok: true, data: { file: { fileId: firstFileId } } },
  });

  const page2 = await search("共通語", "--workspace", workspaceMain, "--limit", "20", "--cursor", page1.data!.nextCursor!);
  expect(page2.ok).toBe(true);
  expect(page2.data).toMatchObject({
    totalMatchingDocuments: 23,
    truncated: false,
    hasMore: false,
    scanned: 24,
    total: 24,
    unread: 1,
  });
  expect(page2.data!.documents).toHaveLength(3);
  expect(page2.data!.nextCursor).toBeUndefined();

  const all = [...page1.data!.documents, ...page2.data!.documents];
  expect(all.map((document) => document.fileId).sort()).toEqual([...fileIds].sort());
  expect(new Set(all.map((document) => document.fileId)).size).toBe(23);
  const sameName = all.filter((document) => document.title === "同名教材");
  expect(sameName).toHaveLength(2);
  expect(new Set(sameName.map((document) => document.fileId)).size).toBe(2);

  snapshotRequests = [];
  const excluded = await search("共通語", "--workspace", workspaceMain, "--exclude-file-id", fileIds[0]!, "--limit", "20");
  expect(excluded.ok).toBe(true);
  expect(excluded.data).toMatchObject({ totalMatchingDocuments: 22, scanned: 23, total: 23 });
  expect(snapshotRequests).not.toContain(fileIds[0]);
  expect(snapshotRequests).toContain(unreadableId);
});

it("scopes folder searches to direct or nested documents and avoids snapshots outside the scope", async () => {
  const workspaceMain = "workspace_main";
  const workspaceOther = "workspace_other";
  const folderDirect = "folder_direct";
  const folderNested = "folder_nested";
  const folderOther = "folder_other";
  addWorkspace(workspaceMain, "数学");
  addWorkspace(workspaceOther, "別WS");
  addFolder(folderDirect, workspaceMain, "数学");
  addFolder(folderNested, folderDirect, "微分");
  addFolder(folderOther, workspaceMain, "英語");

  const directId = "file_direct";
  const nestedId = "file_nested";
  const otherFolderId = "file_other_folder";
  const rootId = "file_root";
  addDocument({
    fileId: directId, nodeId: "node_direct", title: "直接教材",
    document: makeDocument("直接教材", "フォルダ語 直接"), folderId: folderDirect, workspaceId: workspaceMain,
  });
  addDocument({
    fileId: nestedId, nodeId: "node_nested", title: "入れ子教材",
    document: makeDocument("入れ子教材", "フォルダ語 入れ子"), folderId: folderNested, workspaceId: workspaceMain,
  });
  addDocument({
    fileId: otherFolderId, nodeId: "node_other_folder", title: "別フォルダ教材",
    document: makeDocument("別フォルダ教材", "フォルダ語 別"), folderId: folderOther, workspaceId: workspaceMain,
  });
  addDocument({
    fileId: rootId, nodeId: "node_root", title: "直下教材",
    document: makeDocument("直下教材", "フォルダ語 直下"), folderId: null, workspaceId: workspaceMain,
  });

  snapshotRequests = [];
  catalogRequests = 0;
  const direct = await search("フォルダ語", "--folder", folderDirect);
  expect(direct.ok).toBe(true);
  expect(direct.data!.documents.map((document) => document.fileId)).toEqual([directId]);
  expect(direct.data!.documents[0]).toMatchObject({ workspaceId: workspaceMain, folderId: folderDirect });
  expect(snapshotRequests).toEqual([directId]);
  expect(catalogRequests).toBe(1);

  snapshotRequests = [];
  catalogRequests = 0;
  const nested = await search("フォルダ語", "--workspace", workspaceMain, "--folder", folderDirect, "--recursive");
  expect(nested.ok).toBe(true);
  expect(nested.data!.documents).toHaveLength(2);
  expect(nested.data!.documents.map((document) => document.fileId).sort()).toEqual([directId, nestedId].sort());
  expect(nested.data!.documents).toEqual(expect.arrayContaining([
    expect.objectContaining({ fileId: directId, workspaceId: workspaceMain, folderId: folderDirect }),
    expect.objectContaining({ fileId: nestedId, workspaceId: workspaceMain, folderId: folderNested }),
  ]));
  expect(snapshotRequests.sort()).toEqual([directId, nestedId].sort());
  expect(snapshotRequests).not.toContain(otherFolderId);
  expect(snapshotRequests).not.toContain(rootId);
  expect(catalogRequests).toBe(1);

  snapshotRequests = [];
  catalogRequests = 0;
  const mismatch = await search("フォルダ語", "--workspace", workspaceOther, "--folder", folderDirect);
  expect(mismatch).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
  expect(snapshotRequests).toEqual([]);
  expect(catalogRequests).toBe(1);
});

it("searches problem blocks only with --scope problems", async () => {
  const workspaceId = "workspace_main";
  const problemId = "file_problem";
  const paragraphId = "file_paragraph";
  addWorkspace(workspaceId, "数学");
  addDocument({
    fileId: problemId,
    nodeId: "node_problem",
    title: "問題教材",
    document: problemDocument("問題教材", "問題文キーワード"),
    folderId: null,
    workspaceId,
  });
  addDocument({
    fileId: paragraphId,
    nodeId: "node_paragraph",
    title: "通常教材",
    document: makeDocument("通常教材", "問題文キーワード 通常本文"),
    folderId: null,
    workspaceId,
  });

  snapshotRequests = [];
  const result = await search("問題文キーワード", "--scope", "problems");
  expect(result.ok).toBe(true);
  expect(result.data).toMatchObject({ scope: "problems", totalMatchingDocuments: 1 });
  expect(result.data!.documents).toHaveLength(1);
  expect(result.data!.documents[0]).toMatchObject({
    fileId: problemId,
    workspaceId,
    folderId: null,
    matches: [expect.objectContaining({
      blockType: "problem",
      areaPath: "problem_1",
      excerpt: expect.stringContaining("問題文キーワード"),
    })],
  });
  expect(snapshotRequests.sort()).toEqual([paragraphId, problemId].sort());
});

it("rejects mismatched or stale cursors before reading snapshots", async () => {
  const workspaceId = "workspace_main";
  addWorkspace(workspaceId, "数学");
  for (let index = 0; index < 4; index += 1) {
    addDocument({
      fileId: `file_${index}`,
      nodeId: `node_${index}`,
      title: `教材${index}`,
      document: makeDocument(`教材${index}`, "共通語 本文"),
      folderId: null,
      workspaceId,
    });
  }

  const page = await search("共通語", "--limit", "2");
  expect(page.ok).toBe(true);
  const cursor = page.data!.nextCursor;
  expect(cursor).toEqual(expect.any(String));

  snapshotRequests = [];
  catalogRequests = 0;
  const malformed = await search("共通語", "--limit", "2", "--cursor", "not-a-valid-cursor");
  expect(malformed).toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
  expect(snapshotRequests).toEqual([]);
  expect(catalogRequests).toBe(0);

  snapshotRequests = [];
  catalogRequests = 0;
  const mismatched = await search("別の語", "--limit", "2", "--cursor", cursor!);
  expect(mismatched).toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
  expect(catalogRequests).toBe(1);

  snapshotRequests = [];
  catalogRequests = 0;
  addDocument({
    fileId: "file_added",
    nodeId: "node_added",
    title: "追加教材",
    document: makeDocument("追加教材", "共通語 追加"),
    folderId: null,
    workspaceId,
  });
  const stale = await search("共通語", "--limit", "2", "--cursor", cursor!);
  expect(stale).toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
  expect(catalogRequests).toBe(1);
});

it("rejects unsupported or contradictory options without silently ignoring them", async () => {
  const workspaceId = "workspace_main";
  addWorkspace(workspaceId, "数学");
  addDocument({
    fileId: "file_a",
    nodeId: "node_a",
    title: "教材",
    document: makeDocument("教材", "共通語"),
    folderId: null,
    workspaceId,
  });

  expect(await search("共通語", "--recursive")).toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
  expect(await search("共通語", "--full")).toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
  expect(await search("共通語", "--scope", "bad")).toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
  expect(await search("共通語", "--limit", "0")).toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
  expect(await search("共通語", "--limit", "21")).toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
  expect(await search("共通語", "--folder", "missing")).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });

  expect(await sigma("list", "--recursive")).toMatchObject({
    exitCode: 1,
    output: { ok: false, error: { code: "INVALID_INPUT" } },
  });
  expect(await sigma("read", "file_a", "--limit", "1")).toMatchObject({
    exitCode: 1,
    output: { ok: false, error: { code: "INVALID_INPUT" } },
  });

  await expect(sigma("local", "list", directory, "--folder", "folder_main")).rejects.toMatchObject({ code: "INVALID_INPUT" });
  await expect(sigma("local", "search", directory, "共通語", "--workspace", workspaceId)).rejects.toMatchObject({ code: "INVALID_INPUT" });
  await expect(sigma("local", "search", directory, "共通語", "--progress")).rejects.toMatchObject({ code: "INVALID_INPUT" });

  const localRoot = path.join(directory, "local-root");
  await mkdir(localRoot, { recursive: true });
  expect(await sigma("local", "search", localRoot, "共通語", "--recursive")).toMatchObject({ output: { ok: true } });
});

it("writes --progress only to stderr and keeps the structured response unchanged", async () => {
  const workspaceId = "workspace_main";
  addWorkspace(workspaceId, "数学");
  for (const [index, fileId] of ["file_p1", "file_p2"].entries()) {
    addDocument({
      fileId,
      nodeId: `node_p${index}`,
      title: `教材${index}`,
      document: makeDocument(`教材${index}`, `進捗語 本文${index}`),
      folderId: null,
      workspaceId,
    });
  }

  const stderrChunks: string[] = [];
  vi.spyOn(process.stderr, "write").mockImplementation((chunk: string | Uint8Array) => {
    stderrChunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
    return true;
  });

  const result = await search("進捗語", "--progress");
  expect(result.ok).toBe(true);
  expect(result.data!.documents).toHaveLength(2);
  expect(stderrChunks.join("")).toContain("1/2");
  expect(stderrChunks.join("")).toContain("2/2");
  expect(JSON.stringify(result)).not.toContain("検索中");
  expect(JSON.stringify(result)).not.toContain("1/2");

  stderrChunks.length = 0;
  const quiet = await search("進捗語");
  expect(quiet.ok).toBe(true);
  expect(stderrChunks).toEqual([]);
});

it("lists only the selected readable folder by ID without reading bodies", async () => {
  addWorkspace("workspace_other", "別");
  addWorkspace("workspace_main", "数学");
  addFolder("folder_main", "workspace_main", "教材");
  addFolder("folder_other", "workspace_main", "教材");
  addFolder("folder_child", "folder_main", "子");
  addFolder("folder_leaf", "folder_child", "孫");
  for (const id of ["main", "leaf", "other", "hidden"]) {
    addDocument({
      fileId: `file_${id}`, nodeId: `node_${id}`, title: id, document: makeDocument(id, "本文"),
      folderId: id === "hidden" ? "folder_main" : `folder_${id}`, workspaceId: "workspace_main", read: id !== "hidden",
    });
  }
  const list = (...options: string[]) => sigma("list", "--folder", "folder_main", ...options);
  expect(await list()).toMatchObject({ output: { ok: true, data: { overview: { overview: {
    activeWorkspaceId: "workspace_main", workspaces: [{ id: "workspace_main" }],
    folders: [{ id: "folder_main" }, { id: "folder_child" }], files: [{ fileId: "file_main" }],
  } } } } });
  expect(await list("--recursive", "--workspace", "workspace_main")).toMatchObject({ output: { data: { overview: { overview: {
    folders: [{ id: "folder_main" }, { id: "folder_child" }, { id: "folder_leaf" }],
    files: [{ fileId: "file_main" }, { fileId: "file_leaf" }],
  } } } } });
  expect(catalogRequests).toBe(2);
  expect(await list("--workspace", "workspace_other")).toMatchObject({ output: { error: { code: "NOT_FOUND" } } });
  expect(await sigma("list", "--folder", "missing")).toMatchObject({ output: { error: { code: "NOT_FOUND" } } });
  expect(await sigma("list", "--folder", " ")).toMatchObject({ output: { error: { code: "INVALID_INPUT" } } });
  expect(await list("--limit", "1")).toMatchObject({ output: { error: { code: "INVALID_INPUT" } } });
  expect(snapshotRequests).toEqual([]);
});

it("rejects ambiguous folder listing arguments before opening the catalog", async () => {
  for (const [args, message] of [
    [["--folder", " "], "--folder にフォルダ ID を指定してください。"],
    [["--folder", "d", "--workspace", " "], "--workspace にワークスペース ID を指定してください。"],
    [["--folder", "d", "extra"], "使い方: node sigma.cjs list [--workspace <id>] [--folder <id> [--recursive]]"],
    [["--folder", "d", "--full"], "list では --full を使えません。"],
    [["--folder=d", "--folder", "other"], "--folder は一度だけ指定してください。"],
    [["--folder", "d", "--workspace", "a", "--workspace=b"], "--workspace は一度だけ指定してください。"],
    [["--recursive"], "--recursive は --folder と一緒に指定してください。"],
  ] as const) {
    expect(await sigma("list", ...args)).toMatchObject({
      exitCode: 1,
      output: { ok: false, error: { code: "INVALID_INPUT", message, nextAction: expect.stringContaining("node sigma.cjs help list") } },
    });
  }
  expect(catalogRequests).toBe(0);
  expect(snapshotRequests).toEqual([]);
});
