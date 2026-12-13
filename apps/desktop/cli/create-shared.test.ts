import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createBlankDocument } from "@/lib/blank-document";
import { AgentClient, type AgentIdentity } from "./agent-client";
import { responseError } from "@/features/collaboration/client/transport";
import { describeFailure } from "./server-failure";
import { createShared } from "./create-shared";
import { runSigma } from "./sigma";
import { readSkill } from "./skill";

const owner: AgentIdentity = { access: "write", tokenId: randomUUID(), userId: randomUUID(), label: "test",
  canCreate: true, expiresAt: "2030-01-01T00:00:00Z", nodeIds: null, serverRevision: "fixture" };
const nodeId = randomUUID();
const sharedDocumentId = randomUUID();
const parentId = randomUUID();
let directory: string;
const routes: string[] = [];
const token = "sga_" + "a".repeat(43);
const reply = (value: unknown, status = 200) => Response.json(value, { status });
let handle: (route: string, body: Record<string, unknown>) => Response;

beforeEach(async () => {
  routes.length = 0;
  directory = await mkdtemp(path.join(os.tmpdir(), "sigma-create-test-"));
  vi.stubEnv("SIGMA_COLLABORATION_URL", "https://test.invalid");
  vi.stubEnv("SIGMA_COLLABORATION_REVISION", "fixture");
  vi.stubEnv("SIGMA_AGENT_TOKEN", token);
  for (const name of ["USER_DATA_DIR", "DATA_DIR", "RUN_CONTEXT_FILE", "RENDER_BRIDGE_FILE", "MCP_PROVIDER", "EXTERNAL_AGENT", "UI_LOCALE"]) {
    vi.stubEnv("SIGMA_STUDIO_" + name, undefined);
  }
  vi.stubGlobal("fetch", async (input: URL, init: RequestInit) => {
    const route = input.pathname;
    routes.push(route);
    if (route === "/agent/whoami") return reply(owner);
    return handle(route, typeof init.body === "string" ? JSON.parse(init.body) : {});
  });
});
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await rm(directory, { force: true, recursive: true });
});

it("requires an explicit creation grant and distinguishes a legacy server", async () => {
  for (const [canCreate, code] of [[false, "AGENT_CREATION_FORBIDDEN"], [undefined, "AGENT_CREATION_UNSUPPORTED"]] as const) {
    await expect(createShared(new AgentClient(token), { ...owner, canCreate }, directory, "document", { title: "問題" })).rejects.toMatchObject({ code });
  }
  expect(routes).toEqual([]);
});

it("rotates only a confirmed expired operation and resumes a lost initialize reply without duplication", async () => {
  const ids: unknown[] = [];
  let active = false;
  let count = 0;
  handle = (route, body) => {
    if (route === "/documents") {
      ids.push(body.operationId);
      if (ids.length === 1) return reply({ error: "CREATION_EXPIRED" }, 410);
      expect(body).toMatchObject({ parentId, title: "問題" });
      return reply({ nodeId, sharedDocumentId, state: active ? "active" : "initializing" });
    }
    expect(route).toBe(`/documents/${sharedDocumentId}/initialize`);
    expect(body).toMatchObject({ operationId: ids[1], document: { metadata: { title: "問題" } } });
    active = true;
    count++;
    throw new Error("response lost");
  };
  const command = () => runSigma(["--state-dir", directory, "create", " 問題 ", "--parent", parentId]);
  await expect(command()).rejects.toMatchObject({ code: "SERVER_UNAVAILABLE" });
  expect(await command()).toMatchObject({ output: { ok: true, data: { fileId: sharedDocumentId } } });
  expect(ids).toHaveLength(3);
  expect(ids[0]).not.toEqual(ids[1]);
  expect(ids[1]).toEqual(ids[2]);
  expect(count).toBe(1);
});

it("accepts the shared quick start and returns the activated material's fileId", async () => {
  const start = (await readSkill()).split("node sigma.cjs create ")[1].split("`")[0];
  handle = (route, body) => {
    if (route === "/documents") {
      expect(body).toMatchObject({ parentId, title: "方程式" });
      return reply({ nodeId, sharedDocumentId, state: "initializing" });
    }
    expect(route).toBe(`/documents/${sharedDocumentId}/initialize`);
    expect(body.document).toMatchObject({ metadata: { title: "方程式" } });
    return reply({ seq: 0 });
  };
  const args = start.replace("<共有フォルダのID>", parentId).split(" ");
  expect(await runSigma(["--state-dir", directory, "create", ...args]))
    .toMatchObject({ output: { ok: true, data: { fileId: sharedDocumentId } } });
});

it("uploads embedded images before initialization and preserves their references", async () => {
  const file = path.join(directory, "source.sigma");
  const doc = createBlankDocument("原本");
  doc.pageLayout!.overlay = { updatedAt: new Date().toISOString(), overlaySnapshot: { version: 1, shapes: [
    { id: "image_1", type: "image", x: 100, y: 100, rotation: 0, props: { assetId: "a", w: 20, h: 20 } },
  ], assets: { a: { id: "a", type: "image", props: { w: 1, h: 1, mimeType: "image/png", name: "figure", fileSize: 68,
    isAnimated: false, src: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4//8/AwAI/AL+KDvprgAAAABJRU5ErkJggg==" } } } } };
  await writeFile(file, JSON.stringify(doc));
  let initialized = "";
  handle = (route, body) => {
    if (route === "/documents") return reply({ nodeId, sharedDocumentId, state: "initializing" });
    if (route.includes("/assets/")) return reply({});
    initialized = JSON.stringify(body.document);
    return reply({ seq: 0 });
  };
  expect(await runSigma(["--state-dir", directory, "create", "演習", "--from", file])).toMatchObject({ output: { ok: true } });
  expect(routes[2]).toMatch(/\/assets\/[a-f0-9]{64}$/);
  expect(routes[3]).toMatch(/\/initialize$/);
  expect(initialized).toContain("sigma-doc-storage://" + routes[2].split("/").pop());
  expect(initialized).not.toContain("data:image");
});

it("exposes creation to MCP and supports folders under an existing parent", async () => {
  handle = (route, body) => {
    expect(route).toBe("/catalog/nodes");
    expect(body).toMatchObject({ name: "数学", kind: "folder", parentId });
    return reply({ nodeId, sharedDocumentId: null, state: "active" });
  };
  const command = (...args: string[]) => runSigma(["--state-dir", directory, ...args]);
  expect(await command("tools", "create_shared_document")).toMatchObject({ output: { ok: true } });
  expect(await command("call", "create_shared_folder", "--input", JSON.stringify({ title: "数学", parentId })))
    .toMatchObject({ output: { ok: true, data: { nodeId } } });
});

it("checks the server again before creating from a session that outlived a deployment", async () => {
  handle = () => { throw new Error("nothing may be created"); };
  const connected = fetch;
  let checks = 0;
  vi.stubGlobal("fetch", async (input: URL, init: RequestInit) => {
    if (input.pathname === "/agent/whoami" && ++checks > 1) return reply({ ...owner, serverRevision: "deployed-later" });
    return connected(input, init);
  });
  expect(await runSigma(["--state-dir", directory, "call", "create_shared_folder", "--input", JSON.stringify({ title: "数学", parentId })]))
    .toMatchObject({ exitCode: 1, output: { ok: false, error: { code: "SERVER_REVISION_MISMATCH" } } });
  expect(checks).toBe(2);
});

it.each([["FREE_DOCUMENT_LIMIT", null, false], ["FREE_DOCUMENT_LIMIT", "2030-01-01T00:00:00Z", true],
  ["AGENT_CREATION_LIMIT", "2030-01-01T00:00:00Z", true]] as const)("explains %s and retryAt %s", async (error, retryAt, retryable) => {
  const failure = await responseError(reply({ error, retryAt }, error === "FREE_DOCUMENT_LIMIT" ? 409 : 429));
  expect(describeFailure(failure)).toMatchObject({ code: error, retryable, details: { retryAt } });
});
