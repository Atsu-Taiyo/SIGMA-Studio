import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { beforeEach, describe, expect, it } from "vitest";
import type { ObjectValue } from "@/features/collaboration/model/value";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { FakeChatGptAppServer as FakeServer, paragraph } from "../../../tests/helpers/chatgpt-app-server";
import { callChatGptAppTool, createChatGptAppTools, registerSigmaChatGptTools, type ChatGptAppTool } from "./index";

let server: FakeServer;
let tools: Map<string, ChatGptAppTool>;
const call = (name: string, input: unknown = {}) => callChatGptAppTool(tools.get(name)!, input, "en");
const openUrl = (id: string) => `https://studio.example/open/${id}`;
const INTERNAL = /user-internal|grant-internal|owner-internal|"(?:nodeId|userId|tokenId|ownerId|docId|blockId)"/u;

beforeEach(() => {
  server = new FakeServer();
  tools = new Map(createChatGptAppTools({ collaboration: (path, init) => server.request(path, init), openUrl, locale: "en", now: () => new Date("2026-12-17T03:00:00Z") }).map((tool) => [tool.name, tool]));
});

describe("tool definitions", () => {
  it("publishes the six tools of the plan with its hints, verb names and output schemas", () => {
    const expected = {
      list_materials: [true, false, false], search_materials: [true, false, false], read_material: [true, false, false],
      create_material: [false, false, false], add_to_material: [false, false, false], get_profile: [true, false, false],
    };
    expect([...tools.keys()]).toEqual(Object.keys(expected));
    for (const [name, [readOnlyHint, destructiveHint, openWorldHint]] of Object.entries(expected)) {
      const tool = tools.get(name)!;
      expect(tool.annotations).toEqual({ readOnlyHint, destructiveHint, openWorldHint });
      expect(Object.keys(tool.outputSchema).length).toBeGreaterThan(0);
      expect(name).toMatch(/^(list|search|read|create|add|get)_/u);
    }
  });

  it("offers nothing that deletes, moves or rewrites", () => {
    for (const tool of tools.values()) {
      expect(tool.name).not.toMatch(/delete|remove|move|rename|edit|update|replace/u);
      expect(tool.description).not.toMatch(/\$|price|plan|upgrade|subscri|MCP/iu);
    }
  });

  it("lists the annotations and output schemas over MCP and validates the structured result", async () => {
    server.addMaterial("二次関数", [paragraph("p1", "頂点は ", "(1,2)")]);
    const mcp = new McpServer({ name: "sigma-studio", version: "1.0.0" });
    registerSigmaChatGptTools(mcp, { collaboration: (path, init) => server.request(path, init), openUrl, locale: "ja" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await mcp.connect(serverTransport);
    const client = new Client({ name: "test", version: "1.0.0" });
    await client.connect(clientTransport);
    try {
      const { tools: listed } = await client.listTools();
      expect(listed.map((tool) => tool.name)).toEqual([...tools.keys()]);
      for (const tool of listed) {
        expect(tool.outputSchema?.type).toBe("object");
        expect(tool.annotations).toMatchObject(tools.get(tool.name)!.annotations);
      }
      const result = await client.callTool({ name: "list_materials", arguments: {} });
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toMatchObject({ total: 1, materials: [{ title: "二次関数" }] });
    } finally {
      await client.close();
      await mcp.close();
    }
  });
});

describe("list_materials", () => {
  it("lists materials newest first with folder paths and no internal IDs", async () => {
    const workspace = server.addNode({ kind: "workspace", name: "数学" });
    const folder = server.addNode({ kind: "folder", name: "高1", parentId: workspace.id });
    server.addMaterial("古い", [paragraph("p1", "a")], { parentId: folder.id, updatedAt: "2026-11-01T00:00:00.000Z" });
    server.addMaterial("新しい", [paragraph("p1", "b")], { parentId: folder.id, updatedAt: "2026-12-10T00:00:00.000Z" });
    const result = await call("list_materials");
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      total: 2, truncated: false,
      materials: [{ title: "新しい", folderPath: "数学 / 高1", canEdit: true }, { title: "古い" }],
    });
    expect(JSON.stringify(result)).not.toMatch(INTERNAL);
    const one = await call("list_materials", { folderId: folder.id, limit: 1 });
    expect(one.structuredContent).toMatchObject({ total: 2, truncated: true, materials: [{ title: "新しい" }] });
  });

  it("refuses a folder it cannot see and input it does not take", async () => {
    expect(await call("list_materials", { folderId: "missing" })).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("NOT_FOUND") }] });
    expect(await call("list_materials", { limit: 0 })).toMatchObject({ isError: true });
    expect(await call("list_materials", { everything: true })).toMatchObject({ isError: true });
  });
});

describe("search_materials", () => {
  it("finds words and TeX in the body and tells the block", async () => {
    const { id } = server.addMaterial("微分", [paragraph("p1", "導入"), paragraph("p2", "導関数は ", "f'(x)=2x")]);
    server.addMaterial("英語", [paragraph("p1", "grammar")]);
    const result = await call("search_materials", { query: "2x" });
    expect(result.structuredContent).toMatchObject({ results: [{ materialId: id, title: "微分", matches: [{ block: 2 }] }], bodySearched: 2, total: 2 });
    expect(JSON.stringify(result)).not.toMatch(INTERNAL);
    expect((await call("search_materials", { query: "存在しない語" })).structuredContent).toMatchObject({ results: [], totalMatching: 0 });
  });

  it("refuses an empty query", async () => {
    expect(await call("search_materials", { query: "  " })).toMatchObject({ isError: true });
  });
});

describe("read_material", () => {
  it("returns Markdown with TeX, an outline and paging", async () => {
    const { id, node } = server.addMaterial("確率", [
      { type: "heading", id: "h1", level: 1, children: [{ type: "text", text: "確率の基本" }] },
      paragraph("p1", "確率は ", "\\frac{1}{6}"),
      { type: "problem", id: "q1", tags: ["基本"], lead: [], prompt: [paragraph("q1p", "さいころを1回投げる。")], solution: [paragraph("q1s", "答え ", "\\frac{1}{2}")], hints: [] },
    ]);
    const first = await call("read_material", { materialId: id, maxBlocks: 2 });
    expect(first.structuredContent).toMatchObject({
      title: "確率", blockCount: 3, nextBlock: 3,
      outline: [{ block: 1, kind: "heading", text: "確率の基本" }, { block: 3, kind: "problem", text: "Problem 1: さいころを1回投げる。" }],
      blocks: [{ block: 1, text: "# 確率の基本" }, { block: 2, text: "確率は $\\frac{1}{6}$" }],
      openUrl: openUrl(node.id),
    });
    const rest = await call("read_material", { materialId: id, fromBlock: 3 });
    expect(rest.structuredContent).toMatchObject({ nextBlock: null, blocks: [{ block: 3, kind: "problem" }] });
    const problem = (rest.structuredContent as { blocks: { text: string }[] }).blocks[0].text;
    expect(problem).toContain("**Problem:**\nさいころを1回投げる。");
    expect(problem).toContain("**Solution:**\n答え $\\frac{1}{2}$");
    expect(JSON.stringify(first)).not.toMatch(INTERNAL);
  });

  it("refuses a material it cannot see and a block past the end", async () => {
    const { id } = server.addMaterial("短い", [paragraph("p1", "a")]);
    expect(await call("read_material", { materialId: randomUUID() })).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("NOT_FOUND") }] });
    expect(await call("read_material", { materialId: id, fromBlock: 5 })).toMatchObject({ isError: true });
  });
});

describe("create_material", () => {
  it("creates a material from Markdown and problems and links to it", async () => {
    const result = await call("create_material", {
      title: "ChatGPT の問題",
      content: "# 二次方程式\n解の公式は $x=\\frac{-b\\pm\\sqrt{b^2-4ac}}{2a}$ です。",
      problems: [{ prompt: "$x^2-3x+2=0$ を解け。", solution: "$x=1,2$", tags: ["方程式"] }],
    });
    expect(result.isError).toBeFalsy();
    const { materialId, openUrl: url } = result.structuredContent as { materialId: string; openUrl: string };
    const node = server.nodes.find((item) => item.sharedDocumentId === materialId)!;
    expect(url).toBe(openUrl(node.id));
    expect(result.content[0].text).toContain(url);
    const document = server.project(materialId);
    expect(document.metadata.title).toBe("ChatGPT の問題");
    expect(document.content.map((block) => block.type)).toEqual(["heading", "paragraph", "problem", "paragraph"]);
    expect(JSON.stringify(document.content[1])).toContain("x=\\\\frac{-b\\\\pm\\\\sqrt{b^2-4ac}}{2a}");
    expect(document.content[2]).toMatchObject({ type: "problem", tags: ["方程式"], solution: [{ type: "paragraph" }] });
    expect(JSON.stringify(result)).not.toMatch(INTERNAL);
  });

  it("treats the same request on the same day as a retry, not a copy", async () => {
    const input = { title: "同じ", content: "本文" };
    const first = await call("create_material", input);
    const second = await call("create_material", input);
    expect((second.structuredContent as { materialId: string }).materialId).toBe((first.structuredContent as { materialId: string }).materialId);
    expect(server.requests.filter((request) => request.route.endsWith("/initialize"))).toHaveLength(1);
    const other = await call("create_material", { ...input, title: "別の題名" });
    expect((other.structuredContent as { materialId: string }).materialId).not.toBe((first.structuredContent as { materialId: string }).materialId);
  });

  it("refuses without permission to create, or without a folder when limited to some", async () => {
    server.identity = { ...server.identity, access: "read" };
    expect(await call("create_material", { title: "a" })).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("CREATION_FORBIDDEN") }] });
    server.identity = { ...server.identity, access: "write", canCreate: true, nodeIds: ["some-folder"] };
    expect(await call("create_material", { title: "a" })).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("FOLDER_REQUIRED") }] });
    expect(server.requests.some((request) => request.route === "/documents")).toBe(false);
  });

  it("creates in a chosen folder and refuses one it cannot add to", async () => {
    const folder = server.addNode({ kind: "folder", name: "配布" });
    const created = await call("create_material", { title: "入れる", folderId: folder.id });
    expect(created.structuredContent).toMatchObject({ folderPath: "配布" });
    const locked = server.addNode({ kind: "folder", name: "閲覧のみ" });
    locked.capabilities = { ...locked.capabilities, createChildren: false };
    expect(await call("create_material", { title: "入れない", folderId: locked.id })).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("FORBIDDEN") }] });
  });

  it("states a reached limit without naming a price or a plan", async () => {
    server.refuse.set("/documents", { status: 409, error: "FREE_DOCUMENT_LIMIT" });
    const result = await call("create_material", { title: "上限" });
    expect(result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("FREE_DOCUMENT_LIMIT") }] });
    expect(result.content[0].text).not.toMatch(/pro|price|plan|upgrade|subscri|円|\$/iu);
  });
});

describe("add_to_material", () => {
  it("adds at the end and leaves what was there unchanged", async () => {
    const original = [paragraph("p1", "一行目"), paragraph("p2", "二行目", "a^2")];
    const { id, node } = server.addMaterial("追記先", original);
    const before = server.project(id).content;
    const result = await call("add_to_material", { materialId: id, content: "## 追加\n$\\int_0^1 x\\,dx$", problems: [{ prompt: "問い" }] });
    expect(result).toMatchObject({ structuredContent: { title: "追記先", addedBlocks: 3, openUrl: openUrl(node.id) } });
    const after = server.project(id).content;
    expect(after.slice(0, 2)).toEqual(before);
    expect(after.slice(2).map((block) => block.type)).toEqual(["heading", "paragraph", "problem", "paragraph"]);
    const approval = server.requests.find((request) => request.route.endsWith("/approve"))!.body!;
    expect(approval).toMatchObject({ epoch: 1, protocol: 1, preconditions: [{ id: "p2" }] });
    expect(JSON.stringify(result)).not.toMatch(INTERNAL);
  });

  it("refuses without content, without edit rights, or for a read-only connection", async () => {
    const { id, node } = server.addMaterial("見るだけ", [paragraph("p1", "a")]);
    expect(await call("add_to_material", { materialId: id })).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("NOTHING_TO_ADD") }] });
    node.capabilities = { ...node.capabilities, editDocument: false };
    expect(await call("add_to_material", { materialId: id, content: "x" })).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("EDITOR_REQUIRED") }] });
    server.identity = { ...server.identity, access: "read" };
    expect(await call("add_to_material", { materialId: id, content: "x" })).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("READ_ONLY") }] });
    expect(server.requests.some((request) => request.route.endsWith("/approve"))).toBe(false);
  });

  it("refuses when the snapshot says the person only views it", async () => {
    const { id } = server.addMaterial("閲覧者", [paragraph("p1", "a")]);
    server.roles.set(id, "viewer");
    expect(await call("add_to_material", { materialId: id, content: "x" })).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("EDITOR_REQUIRED") }] });
  });

  it("explains a change made by someone else in between", async () => {
    const { id } = server.addMaterial("競合", [paragraph("p1", "a")]);
    const original = server.request.bind(server);
    server.request = async (route, init) => {
      if (route.endsWith("/approve")) {
        const shared = server.documents.get(id)!;
        const before = shared.project();
        const next = parseSigmaDocument(before);
        next.content = [paragraph("p1", "書き換えた")];
        shared.change(before, JSON.parse(JSON.stringify(next)) as ObjectValue);
      }
      return original(route, init);
    };
    expect(await call("add_to_material", { materialId: id, content: "x" })).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("PROPOSAL_CONFLICT") }] });
  });
});

describe("get_profile", () => {
  it("tells what the connection may do without internal IDs or an email", async () => {
    server.identity = { ...server.identity, displayName: "木村" };
    server.addMaterial("一つ", [paragraph("p1", "a")]);
    const result = await call("get_profile");
    expect(result.structuredContent).toEqual({ displayName: "木村", canRead: true, canCreate: true, canAdd: true, folders: "all", materialCount: 1 });
    expect(JSON.stringify(result)).not.toMatch(INTERNAL);
    expect(JSON.stringify(result)).not.toContain("@");
  });

  it("reports an expired connection in the session's language", async () => {
    server.refuse.set("/agent/whoami", { status: 401, error: "AUTH_REQUIRED" });
    expect(await call("get_profile")).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("Reconnect") }] });
    const ja = createChatGptAppTools({ collaboration: (path, init) => server.request(path, init), openUrl, locale: "ja" })
      .find((tool) => tool.name === "get_profile")!;
    expect(await callChatGptAppTool(ja, {}, "ja")).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("接続し直して") }] });
  });
});
