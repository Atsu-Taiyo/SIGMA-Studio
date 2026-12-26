import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SigmaDocument } from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";
import { AgentClient, type AgentIdentity } from "./agent-client";
import { responseError } from "@/features/collaboration/client/transport";
import { describeFailure } from "./server-failure";
import { createShared } from "./create-shared";
import { runSigma } from "./sigma";
import { readSkill } from "./skill";
import { methanol } from "../tests/helpers/chemistry";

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

it("checks the 2.2 contract before reserving or initializing a paper note", async () => {
  const document = createBlankDocument();
  document.version = "2.1";
  document.pageLayout!.background = "cornell";
  const create = () => createShared(new AgentClient(token), owner, directory, "document", { title: "用紙", document });
  const sigmaDocVersions = ["2.0", "2.1"];
  handle = (route, body) => {
    if (route === "/contract") return reply({ sigmaDocVersions });
    if (route === "/documents") return reply({ nodeId, sharedDocumentId, state: "initializing" });
    expect(route).toBe(`/documents/${sharedDocumentId}/initialize`);
    expect(body.document).toMatchObject({ version: "2.2", pageLayout: { background: "cornell", overlay: { overlaySnapshot: { shapes: [] } } } });
    return reply({ seq: 0 });
  };
  await expect(create()).rejects.toMatchObject({ code: "AGENT_CREATION_UNSUPPORTED" });
  expect(routes).not.toContain("/documents");
  sigmaDocVersions.push("2.2");
  await expect(create()).resolves.toMatchObject({ fileId: sharedDocumentId });
});

it("sends chemical structures when initializing a shared material", async () => {
  const document = createBlankDocument();
  document.pageLayout!.overlay = { overlaySnapshot: { version: 1, shapes: [methanol], assets: {} } };
  handle = (route, body) => {
    if (route === "/documents") return reply({ nodeId, sharedDocumentId, state: "initializing" });
    expect(route).toBe(`/documents/${sharedDocumentId}/initialize`);
    expect(body.document).toMatchObject({ pageLayout: { overlay: { overlaySnapshot: { shapes: [methanol] } } } });
    return reply({ seq: 0 });
  };
  await expect(createShared(new AgentClient(token), owner, directory, "document", { title: "化学", document }))
    .resolves.toMatchObject({ fileId: sharedDocumentId });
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

it("creates a material that refers to one shared material twice, and sends the same content again after a lost reply", async () => {
  const reference = { kind: "document" as const, id: `catalog_${nodeId}` };
  const document: SigmaDocument = { ...createBlankDocument("参照"), content: [{ type: "paragraph", id: "p", children: [
    { type: "text", text: "鉄則1", reference }, { type: "text", text: "と" }, { type: "text", text: "鉄則1", reference },
  ] }] };
  const sent: unknown[] = [];
  handle = (route, body) => {
    if (route === "/documents") return reply({ nodeId, sharedDocumentId, state: "initializing" });
    sent.push(body);
    return sent.length === 1 ? reply({ error: "UNAVAILABLE" }, 503) : reply({ seq: 0 });
  };
  const create = () => createShared(new AgentClient(token), owner, directory, "document", { title: "参照", document });
  await expect(create()).rejects.toThrow();
  expect(await create()).toMatchObject({ nodeId });
  expect(sent[1]).toEqual(sent[0]);
  expect((sent[0] as { document: SigmaDocument }).document.content).toEqual([{ type: "paragraph", id: "p", children: [
    { type: "text", text: "鉄則1", reference }, { type: "text", text: "と" }, { type: "text", text: "鉄則1", reference: { ...reference, id: `${reference.id}#2` } },
  ] }]);
});

describe("create --from with repeated curve IDs", () => {
  const graph = (id: string, ...expressions: string[]) => ({
    id, type: "graph2dShape", x: 10, y: 20, props: { w: 360, h: 240, boundsMode: "plot", spec: {
      kind: "cartesian", title: "", width: 300, height: 200, viewBox: { xMin: "-5", xMax: "5", yMin: "-5", yMax: "5" },
      axes: { grid: false }, curves: expressions.map(expr => ({ id: "curve1", color: "#111111", expr })),
    } },
  });
  const source = async (...shapes: ReturnType<typeof graph>[]) => {
    const document = createBlankDocument("グラフ");
    const file = path.join(directory, "graphs.sigma");
    const original = JSON.stringify({ ...document, pageLayout: { ...document.pageLayout, overlay: { overlaySnapshot: { version: 1, shapes, assets: {} } } } });
    await writeFile(file, original);
    return { file, original, create: () => runSigma(["--state-dir", directory, "create", "グラフ", "--from", file]) };
  };

  it("renumbers across graphs consistently on retry and leaves the source file alone", async () => {
    const { create, file, original } = await source(graph("first", "x"), graph("second", "x^2"));
    const sent: unknown[] = [];
    handle = (route, body) => {
      if (route === "/documents") return reply({ nodeId, sharedDocumentId, state: "initializing" });
      sent.push(body);
      return reply({ seq: 0 });
    };
    await create();
    await create();
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
    expect(sent[0]).toMatchObject({ document: { pageLayout: { overlay: { overlaySnapshot: { shapes: [
      { id: "first", props: { spec: { curves: [{ id: "curve1", expr: "x" }] } } },
      { id: "second", props: { spec: { curves: [{ id: "second_curve1", expr: "x^2" }] } } },
    ] } } } } });
    expect(await readFile(file, "utf8")).toBe(original);
  });

  it("locates ambiguous IDs in one graph before reserving a document", async () => {
    const { create } = await source(graph("first", "x"), graph("second", "x", "x^2"));
    await expect(create()).rejects.toMatchObject({
      code: "INVALID_INPUT", message: expect.stringMatching(/「curve1」.*shapes\[1\].*curves\[0\].*curves\[1\].*重複/u),
    });
    expect(routes).not.toContain("/documents");
  });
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
  const [, asset, initialize] = routes.filter((route) => route !== "/agent/whoami");
  expect(asset).toMatch(/\/assets\/[a-f0-9]{64}$/);
  expect(initialize).toMatch(/\/initialize$/);
  expect(initialized).toContain("sigma-doc-storage://" + asset.split("/").pop());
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

describe("a server that changes while a creation is on its way", () => {
  const files = { "src/lib/sigma-doc-schema.ts": "a".repeat(40) };
  const deployed = { files: { "src/lib/sigma-doc-schema.ts": "b".repeat(40) } };
  const created = { output: { ok: true, data: { fileId: sharedDocumentId } } };
  const writes = () => routes.filter((route) => !["/agent/whoami", "/contract", "/health"].includes(route));
  const sigma = (...args: string[]) => runSigma(["--state-dir", directory, ...args]);
  const call = (tool: string, input: object) => sigma("call", tool, "--input", JSON.stringify(input));
  /** The outcome, whether the command fails as a whole or answers as a tool. */
  const outcome = (command: Promise<unknown>) => command.then((result) => {
    const { error } = (result as { output: { error?: { code: string } } }).output;
    return error?.code ?? "created";
  }, (error: { code?: string }) => error.code);
  let contract: object;
  let contractReads: number;

  beforeEach(() => {
    vi.stubEnv("SIGMA_COLLABORATION_REVISION", undefined);
    vi.stubGlobal("__SIGMA_CLI_CONTRACT_FILES__", files);
    contract = { files };
    contractReads = 0;
    const connected = fetch;
    vi.stubGlobal("fetch", async (input: URL, init: RequestInit) => {
      if (input.pathname === "/contract") {
        routes.push(input.pathname);
        contractReads += 1;
        return reply(contract);
      }
      if (input.pathname === "/health") {
        routes.push(input.pathname);
        return reply({ protocol: 1, revision: "fixture" });
      }
      return connected(input, init);
    });
    handle = (route) => route === "/documents" ? reply({ nodeId, sharedDocumentId, state: "initializing" })
      : route === "/catalog/nodes" ? reply({ nodeId, sharedDocumentId: null, state: "active" }) : reply({ seq: 0 });
  });

  it.each([
    { name: "create", command: () => sigma("create", "問題") },
    { name: "create --from", command: () => sigma("create", "問題", "--from", path.join(directory, "source.sigma")) },
    { name: "create-folder", command: () => sigma("create-folder", "数学", "--parent", parentId) },
    { name: "create_shared_document", command: () => call("create_shared_document", { title: "問題" }) },
    { name: "create_shared_folder", command: () => call("create_shared_folder", { title: "数学", parentId }) },
  ])("sends nothing to create when it changed after $name connected", async ({ command }) => {
    await writeFile(path.join(directory, "source.sigma"), JSON.stringify(createBlankDocument("原本")));
    const connected = fetch;
    vi.stubGlobal("fetch", async (input: URL, init: RequestInit) => {
      const response = await connected(input, init);
      if (input.pathname === "/contract") contract = deployed;
      return response;
    });
    expect(await outcome(command())).toBe("SERVER_CONTRACT_MISMATCH");
    expect(writes()).toEqual([]);
    // Nothing is lost: the same command creates it once the two agree again.
    contract = { files };
    vi.stubGlobal("fetch", connected);
    expect(await outcome(command())).toBe("created");
  });

  it("checks again after waiting for the same creation in another process", async () => {
    let release = () => {};
    const released = new Promise<void>((resolve) => { release = resolve; });
    const connected = fetch;
    vi.stubGlobal("fetch", async (input: URL, init: RequestInit) => {
      const response = await connected(input, init);
      if (input.pathname === "/documents") await released;
      return response;
    });
    const first = outcome(sigma("create", "問題"));
    await vi.waitFor(() => expect(writes()).toEqual(["/documents"]));
    const before = contractReads;
    const second = outcome(sigma("create", "問題"));
    await vi.waitFor(() => expect(contractReads).toBeGreaterThan(before));
    contract = deployed;
    release();
    expect(await Promise.all([first, second])).toEqual(["SERVER_CONTRACT_MISMATCH", "SERVER_CONTRACT_MISMATCH"]);
    // The first had already reserved its place. Neither sent a material.
    expect(writes()).toEqual(["/documents"]);
    contract = { files };
    expect(await sigma("create", "問題")).toMatchObject(created);
    expect(writes()).toEqual(["/documents", "/documents", `/documents/${sharedDocumentId}/initialize`]);
  });

  it("checks again before it reserves a second time", async () => {
    handle = (route) => {
      expect(route).toBe("/documents");
      contract = deployed;
      return reply({ error: "CREATION_EXPIRED" }, 410);
    };
    expect(await outcome(sigma("create", "問題"))).toBe("SERVER_CONTRACT_MISMATCH");
    expect(writes()).toEqual(["/documents"]);
  });

  it("does not create on a server whose protocol only /health tells", async () => {
    const connected = fetch;
    vi.stubGlobal("fetch", async (input: URL, init: RequestInit) =>
      input.pathname === "/health" ? reply({ protocol: 2, revision: "fixture" }) : connected(input, init));
    expect(await outcome(sigma("create", "問題"))).toBe("SERVER_CONTRACT_MISMATCH");
    expect(writes()).toEqual([]);
  });
});

describe("a material written by a newer app", () => {
  const text = { type: "text", text: "本文" };
  const paragraph = { type: "paragraph", id: "p_1", children: [text] };
  const source = (change: (document: SigmaDocument) => object | void) => {
    const document = createBlankDocument("原本");
    return change(document) ?? document;
  };
  const withContent = (...content: object[]) => source((document) => { document.content = content as SigmaDocument["content"]; });
  const withOverlay = (overlaySnapshot: object) => source((document) => {
    document.pageLayout!.overlay = { overlaySnapshot } as NonNullable<SigmaDocument["pageLayout"]>["overlay"];
  });
  const box = { id: "box_1", type: "geo", x: 0, y: 0, props: {
    w: 20, h: 20, geo: "rectangle", fill: "none", color: "black", labelColor: "black", dash: "solid", size: "m",
  } };
  const create = async (document: object) => {
    const file = path.join(directory, "source.sigma");
    await writeFile(file, JSON.stringify(document));
    return runSigma(["--state-dir", directory, "create", "演習", "--from", file]);
  };

  it.each([
    { name: "a field of a block", document: withContent({ ...paragraph, addedLater: "keep" }), problem: "content[0].addedLater" },
    { name: "a field of a run of text", document: withContent({ ...paragraph, children: [{ ...text, addedLater: true }] }), problem: "content[0].children[0].addedLater" },
    {
      name: "a field inside a problem's box",
      document: withContent({ type: "problem", id: "q_1", tags: [], prompt: [{ type: "boxBlock", id: "b_1", styleId: "plain", blocks: [paragraph], frame: { addedLater: 1 } }], solution: [], hints: [] }),
      problem: "content[0].prompt[0].frame.addedLater",
    },
    { name: "a page list that is not of a header", document: withContent({ ...paragraph, hiddenPages: [2] }), problem: "content[0].hiddenPages" },
    { name: "a page break setting", document: withContent({ ...paragraph, pagination: { addedLater: true } }), problem: "content[0].pagination.addedLater" },
    { name: "a list marker", document: withContent({ type: "list", id: "l_1", listType: "ordered", markerStyle: "addedLater", items: [{ type: "listItem", id: "i_1", children: [text] }] }), problem: "content[0].markerStyle" },
    { name: "a spacing that is not a number", document: withContent({ ...paragraph, spaceAfterPx: { em: 1 } }), problem: "content[0].spaceAfterPx" },
    { name: "a field of the document", document: source((document) => ({ ...document, addedLater: [] })), problem: "addedLater" },
    { name: "a field of the metadata", document: source((document) => ({ ...document, metadata: { ...document.metadata, addedLater: "x" } })), problem: "metadata.addedLater" },
    { name: "a field of the page", document: source((document) => { document.pageLayout = { ...document.pageLayout!, addedLater: 1 } as SigmaDocument["pageLayout"]; }), problem: "pageLayout.addedLater" },
    { name: "another way to number pages", document: source((document) => { document.pageLayout = { ...document.pageLayout!, pageNumberStart: "i" } as unknown as SigmaDocument["pageLayout"]; }), problem: "pageLayout.pageNumberStart" },
    { name: "a field of a figure", document: withOverlay({ version: 1, shapes: [{ ...box, props: { ...box.props, addedLater: 1 } }], assets: {} }), problem: "pageLayout.overlay.overlaySnapshot.shapes[0].props.addedLater" },
    { name: "a colour only a newer app reads", document: withOverlay({ version: 1, shapes: [{ ...box, props: { ...box.props, color: "oklch(0.7 0.1 200)" } }], assets: {} }), problem: "pageLayout.overlay.overlaySnapshot.shapes[0].props.color" },
    {
      name: "an image from a place this CLI does not read",
      document: withOverlay({ version: 1, shapes: [], assets: { a: { id: "a", type: "image", props: { w: 1, h: 1, mimeType: "image/png", name: "figure", fileSize: 68, isAnimated: false, src: "https://example.invalid/a.png" } } } }),
      problem: "pageLayout.overlay.overlaySnapshot.assets.a",
    },
  ])("is not created without $name", async ({ document, problem }) => {
    handle = () => { throw new Error("nothing may be created"); };
    await expect(create(document)).rejects.toMatchObject({ code: "DOCUMENT_UNSUPPORTED", details: { problems: [problem], problemCount: 1 } });
    expect(await runSigma(["--state-dir", directory, "call", "create_shared_document", "--input", JSON.stringify({ title: "演習", document })]))
      .toMatchObject({ exitCode: 1, output: { ok: false, error: { code: "DOCUMENT_UNSUPPORTED", retryable: false, nextAction: expect.not.stringContaining("--allow-loss") } } });
    expect(new Set(routes)).toEqual(new Set(["/agent/whoami"]));
  });

  it.each([
    { name: "defaults left out", document: source(({ docId, version, outputProfiles }) => ({ docId, version, outputProfiles, metadata: { title: "原本" }, content: [paragraph] })) },
    { name: "sizes in px", document: source((document) => ({ ...document, metadata: { title: "原本" }, content: [{ ...paragraph, children: [{ ...text, fontSize: 16 }] }] })) },
    { name: "chapters", document: source((document) => ({ ...document, content: undefined, chapters: [{ id: "c_1", content: [paragraph] }, { id: "c_2", content: [{ ...paragraph, id: "p_2" }] }] })) },
    { name: "settings that say nothing", document: withContent({ ...paragraph, pagination: {}, spaceAfterPx: 0, lineHeight: "1.50" }) },
    { name: "rounded spacing", document: withContent({ ...paragraph, spaceAfterPx: 12.4 }) },
    { name: "page breaks the app no longer has", document: withContent({ ...paragraph, pagination: { break: true, keepTogether: true, keepWithNext: true } }) },
    {
      name: "the first page number and page lists written out",
      document: source((document) => {
        const { header } = document.pageLayout!;
        document.pageLayout = { ...document.pageLayout!, pageNumberStart: 1, header: { ...header!, showOnLaterPages: true, hiddenPages: [3, 1, 3], shownPages: [2], pageContents: [
          { page: 4, blocks: [{ ...paragraph, id: "h_4" }] }, { page: 2, blocks: [{ ...paragraph, id: "h_2", children: [{ ...text, marks: [] }] }] },
        ] } } as SigmaDocument["pageLayout"];
      }),
    },
    {
      name: "a drawing kept in place of the figures",
      document: source((document) => { document.pageLayout = { ...document.pageLayout!, overlay: { previewSvg: "<svg/>", updatedAt: "2026-07-01T00:00:00.000Z" } } as SigmaDocument["pageLayout"]; }),
    },
    {
      name: "a numbering format with a new name",
      document: withContent({ type: "problem", id: "q_1", tags: [], prompt: [paragraph], solution: [], hints: [], numbering: { format: "fullwidthSingleDigit" } }),
    },
    {
      name: "old figure notes and groups",
      document: withOverlay({ version: 1, shapes: [
        { ...box, meta: { source: "pptx" }, groupId: "g_1" }, { ...box, id: "box_2", x: 40, meta: {}, groupId: "g_1" }, { ...box, id: "box_3", parentId: "gone" },
      ], assets: {} }),
    },
  ])("is created when reading it only rewrites $name", async ({ document }) => {
    handle = (route) => route === "/documents" ? reply({ nodeId, sharedDocumentId, state: "initializing" }) : reply({ seq: 0 });
    const created = await create(document).catch((error: { details?: unknown }) => error.details);
    expect(created).toMatchObject({ output: { ok: true, data: { fileId: sharedDocumentId } } });
  });
});

it("asks again whether it may create before it does", async () => {
  handle = () => { throw new Error("nothing may be created"); };
  const connected = fetch;
  let checks = 0;
  vi.stubGlobal("fetch", async (input: URL, init: RequestInit) => {
    if (input.pathname === "/agent/whoami" && ++checks > 1) return reply({ ...owner, canCreate: false });
    return connected(input, init);
  });
  expect(await runSigma(["--state-dir", directory, "call", "create_shared_folder", "--input", JSON.stringify({ title: "数学", parentId })]))
    .toMatchObject({ exitCode: 1, output: { ok: false, error: { code: "AGENT_CREATION_FORBIDDEN" } } });
  expect(checks).toBe(2);
});

it.each([["FREE_DOCUMENT_LIMIT", null, false], ["FREE_DOCUMENT_LIMIT", "2030-01-01T00:00:00Z", true],
  ["AGENT_CREATION_LIMIT", "2030-01-01T00:00:00Z", true]] as const)("explains %s and retryAt %s", async (error, retryAt, retryable) => {
  const failure = await responseError(reply({ error, retryAt }, error === "FREE_DOCUMENT_LIMIT" ? 409 : 429));
  expect(describeFailure(failure)).toMatchObject({ code: error, retryable, details: { retryAt } });
});
