import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ToolListChangedNotificationSchema, type Tool } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { sampleDocument } from "@/lib/sample-document";
import { LocalSigmaDocStore } from "../electron/local-sigma-doc-store";
import { LOAD_TOOLS_NAME, SIGMA_STUDIO_MCP_ON_DEMAND_ENV, SIGMA_STUDIO_MCP_PRELOADED_TOOLS_ENV } from "../electron/sigma-studio-mcp-launch";
import { ON_DEMAND_TOOL_NAMES } from "./sigma-doc-mcp-on-demand-tools";
import { createSigmaDocMcpServer } from "./sigma-doc-mcp-server-core";

const names = (tools: Tool[]) => tools.map(tool => tool.name);
const sizeOf = (tools: Tool[]) => JSON.stringify(tools).length;

describe("on-demand MCP tools", () => {
  let userDataDir: string;
  const clients: Client[] = [];

  beforeEach(async () => {
    userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "sigma-on-demand-"));
    vi.stubEnv("SIGMA_STUDIO_USER_DATA_DIR", userDataDir);
    vi.stubEnv("SIGMA_STUDIO_MCP_PROVIDER", "sigma");
    vi.stubEnv(SIGMA_STUDIO_MCP_ON_DEMAND_ENV, "1");
  });
  afterEach(async () => {
    for (const client of clients.splice(0)) await client.close();
    vi.unstubAllEnvs();
    await fs.rm(userDataDir, { recursive: true, force: true });
  });

  /** dsh と同じく、知らせを受けたら一覧を取り直すクライアント。取り直した一覧を lists に残す。 */
  async function connect() {
    const lists: string[][] = [];
    const client: Client = new Client({ name: "on-demand-test", version: "1" }, {
      listChanged: { tools: { autoRefresh: false, debounceMs: 0, onChanged: () => {
        void client.listTools().then(({ tools }) => lists.push(names(tools)));
      } } },
    });
    clients.push(client);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([client.connect(clientTransport), createSigmaDocMcpServer().connect(serverTransport)]);
    return { client, lists };
  }
  const load = (client: Client, tools: string[]) => client.callTool({ name: LOAD_TOOLS_NAME, arguments: { tools } });

  it("publishes every tool unchanged, and no load_tools, unless the launcher asks for on-demand tools", async () => {
    const { tools: initial } = await (await connect()).client.listTools();
    vi.stubEnv(SIGMA_STUDIO_MCP_ON_DEMAND_ENV, undefined);
    const { tools: all } = await (await connect()).client.listTools();
    expect(names(all)).not.toContain(LOAD_TOOLS_NAME);
    expect(names(all)).toEqual(expect.arrayContaining([...ON_DEMAND_TOOL_NAMES]));
    // 一覧に書いた名前はすべて実在し、残りはすべて最初から公開される。
    expect(names(initial).filter(name => name !== LOAD_TOOLS_NAME)).toEqual(names(all).filter(name => !ON_DEMAND_TOOL_NAMES.includes(name)));
    expect(new Set(ON_DEMAND_TOOL_NAMES).size).toBe(ON_DEMAND_TOOL_NAMES.length);
    // 毎ステップ送る量の歯止め。最初から公開するツールが増えて元へ戻ったら落ちる。
    expect(sizeOf(initial)).toBeLessThan(sizeOf(all) * 0.45);
  });

  it("names every deferred tool in the description the model always sees", async () => {
    const { tools } = await (await connect()).client.listTools();
    const description = tools.find(tool => tool.name === LOAD_TOOLS_NAME)!.description!;
    for (const name of ON_DEMAND_TOOL_NAMES) expect(description).toContain(name);
  });

  it("publishes the asked row with its original definition before the call returns, after the unchanged initial tools", async () => {
    const { client, lists } = await connect();
    const { tools: initial } = await client.listTools();
    expect((await client.callTool({ name: "insert_graph", arguments: {} })).isError).toBe(true);

    const result = await load(client, ["insert_graph"]);
    expect(result.structuredContent).toMatchObject({ ok: true, data: { loaded: ["insert_graph", "update_graph"] } });
    // 結果が返った時点で、クライアントは新しい一覧を持っている (取り直しは 1 回だけ)。
    expect(lists).toEqual([[...names(initial), "insert_graph", "update_graph"]]);

    await load(client, ["insert_table"]);
    const { tools } = await client.listTools();
    expect(names(tools)).toEqual([...names(initial), "insert_graph", "update_graph", "insert_table", "update_table"]);
    expect(tools.slice(0, initial.length)).toEqual(initial);

    vi.stubEnv(SIGMA_STUDIO_MCP_ON_DEMAND_ENV, undefined);
    const { tools: all } = await (await connect()).client.listTools();
    for (const name of ["insert_graph", "update_table"]) {
      expect(tools.find(tool => tool.name === name)).toEqual(all.find(tool => tool.name === name));
    }
  });

  it("does not announce a change when everything asked for is already loaded", async () => {
    const { client, lists } = await connect();
    await client.listTools();
    await load(client, ["insert_graph3d"]);
    const again = await load(client, ["insert_graph3d"]);
    expect(again.structuredContent).toMatchObject({ data: { loaded: [], alreadyLoaded: ["insert_graph3d"] } });
    expect(lists).toHaveLength(1);
  });

  it("lists the current workspace when the built-in AI makes up a workspace id, and still refuses it for every other client", async () => {
    const store = new LocalSigmaDocStore(userDataDir);
    await store.initializeWorkspace({ initialDocument: sampleDocument });
    const fileId = (await store.listFiles())[0]!.fileId;
    const list = async () => (await connect()).client.callTool({ name: "list_local_documents", arguments: { workspaceId: "none" } });
    const forBuiltInAi = await list();
    expect(forBuiltInAi.structuredContent).toMatchObject({ ok: true, message: expect.stringContaining("ワークスペースは無い") });
    expect(JSON.stringify(forBuiltInAi.structuredContent)).toContain(fileId);
    vi.stubEnv(SIGMA_STUDIO_MCP_ON_DEMAND_ENV, undefined);
    expect((await list()).isError).toBe(true);
  });

  it("announces again when the client has not listed the tools it asked for yet", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      // 知らせを受けても一覧を取り直さないクライアント。
      const client = new Client({ name: "on-demand-ignoring", version: "1" });
      clients.push(client);
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      await Promise.all([client.connect(clientTransport), createSigmaDocMcpServer().connect(serverTransport)]);
      let announcements = 0;
      client.setNotificationHandler(ToolListChangedNotificationSchema, () => { announcements += 1; });
      const first = load(client, ["insert_graph3d"]);
      await vi.advanceTimersByTimeAsync(5_000);
      expect((await first).structuredContent).toMatchObject({ data: { warning: expect.any(String) } });
      const again = load(client, ["insert_graph3d"]);
      await vi.advanceTimersByTimeAsync(0);
      await client.listTools();
      expect((await again).structuredContent).toMatchObject({ data: { alreadyLoaded: ["insert_graph3d"] } });
      expect((await again).structuredContent).not.toMatchObject({ data: { warning: expect.anything() } });
      expect(announcements).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("starts with the tools the conversation loaded before, and ignores names it does not know", async () => {
    vi.stubEnv(SIGMA_STUDIO_MCP_PRELOADED_TOOLS_ENV, "insert_table,no_such_tool,insert_graph");
    const { tools } = await (await connect()).client.listTools();
    expect(names(tools).slice(-4)).toEqual(["insert_table", "update_table", "insert_graph", "update_graph"]);
  });
});
