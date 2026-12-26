import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { ClaudeStreamClient, parseClaudeModelAliasesFromHelp } from "./claude-stream-client";

const tempDirs: string[] = [];

interface ClientFixture {
  client: ClaudeStreamClient;
  modelCatalogDir: string;
  dir: string;
  claudeConfigDir: string;
  fakeClaudeBin: string;
}

interface FakeCapture {
  argv: string[];
  env: Record<string, string | undefined>;
  pid: number;
  cwd: string;
}

const MCP_CONFIG = {
  mcpServers: {
    "sigma-studio-local": { command: "node", args: ["/tmp/sigma-doc-mcp-server.cjs"] },
  },
};

/** Every sigma-studio-local tool, by the server-level rule Claude Code matches against each tool name. */
const ALLOWED_TOOLS = "mcp__sigma-studio-local__* Skill Read";

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("ClaudeStreamClient", () => {
  it("reports available and logged in optimistically without spawning a turn", async () => {
    const { client } = createClient();

    const status = await client.getStatus();
    client.dispose();

    expect(status.available).toBe(true);
    expect(status.loggedIn).toBe(true);
    expect(status.error).toBeNull();
  });

  it("falls back to the latest-model aliases advertised by the CLI when no catalog is cached", async () => {
    const { client } = createClient();

    const catalog = await client.listModels();
    client.dispose();

    expect(catalog.models.map((model) => model.id)).toEqual(["fable", "opus", "sonnet"]);
    expect(catalog.models.find((model) => model.id === "sonnet")?.isDefault).toBe(true);
    // 版番号を固定しない (新しい Sonnet が出ても表示が嘘にならない)。
    expect(catalog.models.find((model) => model.id === "sonnet")?.label).toBe("Claude Sonnet (latest)");
  });

  it("lists the models Claude Code itself cached, labelled with their current versions", async () => {
    const { client, modelCatalogDir } = createClient();
    mkdirSync(modelCatalogDir, { recursive: true });
    writeFileSync(path.join(modelCatalogDir, "org-cc.json"), JSON.stringify({
      version: 2,
      fetchedAt: 200,
      catalog: {
        surface: "cc",
        config: {
          models: [
            {
              id: "claude-sonnet-9-1",
              name: "Sonnet 9.1",
              short_name: "Sonnet",
              section: "main",
              thinking: {
                type: "effort",
                effort_options: [{ id: "low" }, { id: "medium", badge: { message: "Recommended" } }, { id: "high" }],
              },
            },
            { id: "claude-haiku-4-5-20251001", name: "Haiku 4.5", short_name: "Haiku", section: "main", thinking: { type: "none" } },
            { id: "claude-sonnet-5", name: "Sonnet 5", short_name: "Sonnet", section: "overflow", thinking: { type: "effort", effort_options: [{ id: "high" }] } },
          ],
        },
      },
    }));

    const catalog = await client.listModels();
    client.dispose();

    expect(catalog.models.map((model) => [model.id, model.label])).toEqual([
      ["sonnet", "Claude Sonnet 9.1"],
      ["claude-haiku-4-5-20251001", "Claude Haiku 4.5"],
      ["claude-sonnet-5", "Claude Sonnet 5"],
    ]);
    expect(catalog.models[0]).toMatchObject({ isDefault: true, defaultReasoningEffort: "medium" });
    expect(catalog.models[0].supportedReasoningEfforts).toEqual([{ id: "low" }, { id: "medium" }, { id: "high" }]);
    expect(catalog.models[1].supportedReasoningEfforts).toEqual([]);
  });

  it("parses wrapped --model help without treating the full model example as an alias", () => {
    expect(parseClaudeModelAliasesFromHelp([
      "--model <model> Model for the current session. Provide an alias for the latest model",
      "  (e.g. 'fable', 'opus', or 'sonnet') or a model's full name",
      "  (e.g. 'claude-fable-5').",
    ].join("\n"))).toEqual(["fable", "opus", "sonnet"]);
  });

  it("parses the real --help layout where the sentence wraps across indented lines", () => {
    expect(parseClaudeModelAliasesFromHelp([
      "  --model <model>                       Model for the current session. Provide",
      "                                        an alias for the latest model (e.g.",
      "                                        'fable', 'opus', or 'sonnet') or a",
      "                                        model's full name.",
      "  -n, --name <name>                     Set a display name",
    ].join("\n"))).toEqual(["fable", "opus", "sonnet"]);
  });

  it("reports unavailable when the claude binary is missing", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "fake-claude-stream-"));
    tempDirs.push(dir);
    const client = new ClaudeStreamClient({
      claudeConfigDir: path.join(dir, "claude-home"),
      mcpConfig: MCP_CONFIG,
      claudeBin: path.join(dir, "claude"),
    });

    const status = await client.getStatus();
    client.dispose();

    expect(status.available).toBe(false);
    expect(status.loggedIn).toBe(false);
  });

  it("runs a turn, accumulates assistant text, and terminates on the result event", async () => {
    const { client } = createClient();

    const result = await client.runTurn({ instruction: "hello world" });
    client.dispose();

    expect(result.finalText).toBe("ECHO:hello world");
    expect(result.isError).toBe(false);
    expect(result.permissionDenials).toEqual([]);
    expect(result.sessionId).toMatch(/^sess_/);
  });

  it("treats the turn timeout as an idle timeout and keeps an active long turn alive", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "fake-claude-stream-"));
    tempDirs.push(dir);
    const fakeClaudeBin = path.join(dir, "claude");
    writeFileSync(fakeClaudeBin, PROGRESS_BIN, "utf8");
    chmodSync(fakeClaudeBin, 0o755);
    const client = new ClaudeStreamClient({
      claudeConfigDir: path.join(dir, "claude-home"),
      mcpConfig: MCP_CONFIG,
      claudeBin: fakeClaudeBin,
      turnIdleTimeoutMs: 500,
      turnMaxTimeoutMs: 2000,
    });

    const result = await client.runTurn({ instruction: "long active turn" });
    client.dispose();

    expect(result.finalText).toBe("ACTIVE_DONE");
    expect(result.isError).toBe(false);
  });

  it("enforces an absolute turn limit even while stdout progress continues", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "fake-claude-stream-"));
    tempDirs.push(dir);
    const fakeClaudeBin = path.join(dir, "claude");
    writeFileSync(fakeClaudeBin, CONTINUOUS_PROGRESS_BIN, "utf8");
    chmodSync(fakeClaudeBin, 0o755);
    const client = new ClaudeStreamClient({
      claudeConfigDir: path.join(dir, "claude-home"),
      mcpConfig: MCP_CONFIG,
      claudeBin: fakeClaudeBin,
      turnIdleTimeoutMs: 200,
      turnMaxTimeoutMs: 450,
      cancelGraceMs: 100,
    });

    await expect(client.runTurn({ instruction: "keep emitting" }))
      .rejects.toThrow("処理時間が上限に達した");
    client.dispose();
  });

  it("times out a turn that stops emitting stdout events", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "fake-claude-stream-"));
    tempDirs.push(dir);
    const fakeClaudeBin = path.join(dir, "claude");
    writeFileSync(fakeClaudeBin, HANG_BIN, "utf8");
    chmodSync(fakeClaudeBin, 0o755);
    const client = new ClaudeStreamClient({
      claudeConfigDir: path.join(dir, "claude-home"),
      mcpConfig: MCP_CONFIG,
      claudeBin: fakeClaudeBin,
      turnIdleTimeoutMs: 100,
    });

    await expect(client.runTurn({ instruction: "hang please" }))
      .rejects.toThrow("一定時間応答がなかった");
    client.dispose();
  });

  it("escalates an idle timeout to SIGKILL when Claude ignores SIGTERM", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "fake-claude-stream-"));
    tempDirs.push(dir);
    const fakeClaudeBin = path.join(dir, "claude");
    writeFileSync(fakeClaudeBin, HANG_IGNORE_SIGTERM_BIN, "utf8");
    chmodSync(fakeClaudeBin, 0o755);
    const client = new ClaudeStreamClient({
      claudeConfigDir: path.join(dir, "claude-home"),
      mcpConfig: MCP_CONFIG,
      claudeBin: fakeClaudeBin,
      turnIdleTimeoutMs: 100,
      turnMaxTimeoutMs: 1000,
      cancelGraceMs: 100,
    });

    await expect(client.runTurn({ instruction: "hang past timeout" }))
      .rejects.toThrow("一定時間応答がなかった");
    await new Promise((resolve) => setTimeout(resolve, 200));
    const status = await client.getStatus();
    client.dispose();

    expect(status.running).toBe(false);
  });

  it("ends the turn's process once its result arrives instead of leaving it waiting on stdin", async () => {
    const { client, dir } = createClient();

    await client.runTurn({ instruction: "hello world" });
    // The fake, like the real stream-json CLI, keeps reading stdin after its result until stdin closes.
    const { pid } = readFakeCapture(dir);
    await expect.poll(() => isProcessAlive(pid), { timeout: 2_000 }).toBe(false);
    const status = await client.getStatus();
    client.dispose();

    expect(status.running).toBe(false);
  });

  it("stops a process that is still alive a grace period after its result", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "fake-claude-stream-"));
    tempDirs.push(dir);
    const fakeClaudeBin = path.join(dir, "claude");
    writeFileSync(fakeClaudeBin, LINGER_AFTER_RESULT_BIN, "utf8");
    chmodSync(fakeClaudeBin, 0o755);
    const client = new ClaudeStreamClient({
      claudeConfigDir: path.join(dir, "claude-home"),
      mcpConfig: MCP_CONFIG,
      claudeBin: fakeClaudeBin,
      cancelGraceMs: 100,
    });

    await client.runTurn({ instruction: "linger after result" });
    const pid = Number(readFileSync(path.join(dir, "linger-pid"), "utf8"));
    expect(isProcessAlive(pid)).toBe(true);
    await expect.poll(() => isProcessAlive(pid), { timeout: 2_000 }).toBe(false);
    client.dispose();
  });

  it("spawns with a per-run cwd override instead of claudeConfigDir when provided, and creates the directory", async () => {
    const { client, dir, claudeConfigDir } = createClient();
    const perRunCwd = path.join(dir, "agent-workspaces", "ws_1", "claude");

    await client.runTurn({ instruction: "hello world", cwd: perRunCwd });
    client.dispose();

    // FAKE_CLAUDE_BIN writes fake-capture.json to `<spawn cwd>/../fake-capture.json`.
    const capture = readFakeCapture(path.dirname(perRunCwd));
    expect(realpathSync(capture.cwd)).toBe(realpathSync(perRunCwd));
    expect(perRunCwd).not.toBe(claudeConfigDir);
  });

  it("sends image content blocks alongside the text block when images are provided", async () => {
    const { client, dir } = createClient();

    await client.runTurn({
      instruction: "describe this",
      images: [
        { mediaType: "image/png", dataBase64: "AAAA" },
        { mediaType: "image/jpeg", dataBase64: "BBBB" },
      ],
    });
    const message = JSON.parse(readFileSync(path.join(dir, "fake-last-message.json"), "utf8")) as {
      message: { content: Array<Record<string, unknown>> };
    };
    client.dispose();

    const content = message.message.content;
    expect(content[0]).toEqual({ type: "text", text: "describe this" });
    expect(content.slice(1)).toEqual([
      { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } },
      { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "BBBB" } },
    ]);
  });

  it("sends PDF document blocks alongside images and forwards the selected Fable model", async () => {
    const { client, dir } = createClient();
    // 読む単位 (3MB) をまたいでも、base64 の境目がずれないこと。
    const large = Buffer.alloc(3 * 1024 * 1024 + 1, 7);
    writeFileSync(path.join(dir, "worksheet.pdf"), "%PDF");
    writeFileSync(path.join(dir, "large.pdf"), large);
    await client.runTurn({
      instruction: "Read the worksheet",
      model: "claude-fable-5-1",
      images: [{ mediaType: "image/png", dataBase64: "AAAA" }],
      documents: [
        { title: "worksheet.pdf", filePath: path.join(dir, "worksheet.pdf") },
        { title: "large.pdf", filePath: path.join(dir, "large.pdf") },
      ],
    });
    client.dispose();
    const message = JSON.parse(readFileSync(path.join(dir, "fake-last-message.json"), "utf8"));
    expect(message.message.content).toEqual([
      { type: "text", text: "Read the worksheet" },
      { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } },
      { type: "document", title: "worksheet.pdf", source: { type: "base64", media_type: "application/pdf", data: "JVBERg==" } },
      { type: "document", title: "large.pdf", source: { type: "base64", media_type: "application/pdf", data: large.toString("base64") } },
    ]);
    expect(readFakeCapture(dir).argv).toContain("claude-fable-5-1");
  });

  it("fails the turn instead of hanging when an attached PDF can no longer be read", async () => {
    const { client, dir } = createClient();
    await expect(client.runTurn({
      instruction: "Read the worksheet",
      documents: [{ title: "gone.pdf", filePath: path.join(dir, "gone.pdf") }],
    })).rejects.toThrow("ENOENT");
    client.dispose();
  });

  it("sends only a text block when no images are provided", async () => {
    const { client, dir } = createClient();

    await client.runTurn({ instruction: "text only" });
    const message = JSON.parse(readFileSync(path.join(dir, "fake-last-message.json"), "utf8")) as {
      message: { content: unknown[] };
    };
    client.dispose();

    expect(message.message.content).toEqual([{ type: "text", text: "text only" }]);
  });

  it("streams text_delta chunks to onDelta", async () => {
    const { client } = createClient();
    const deltas: string[] = [];

    await client.runTurn({ instruction: "please DELTA now", onDelta: (d) => deltas.push(d) });
    client.dispose();

    expect(deltas.join("")).toContain("DELTA_CHUNK");
  });

  it("streams the summarized thinking to onThinkingDelta only when asked for, and skips empty thinking blocks", async () => {
    const { client, dir } = createClient();
    const asked: string[] = [];
    await client.runTurn({
      instruction: "please THINKING now",
      thinkingDisplay: "summarized",
      onThinkingDelta: (d) => asked.push(d),
    });
    const capture = readFakeCapture(dir);
    expect(asked).toEqual(["THINK_A", "THINK_B"]);
    expect(capture.argv.slice(capture.argv.indexOf("--thinking-display"), capture.argv.indexOf("--thinking-display") + 2))
      .toEqual(["--thinking-display", "summarized"]);

    const notAsked: string[] = [];
    await client.runTurn({ instruction: "please THINKING now", onThinkingDelta: (d) => notAsked.push(d) });
    client.dispose();
    expect(readFakeCapture(dir).argv).not.toContain("--thinking-display");
    expect(notAsked).toEqual([]);
  });

  it("parses image content blocks out of a tool_result (stream-json type:\"user\") into onToolResult", async () => {
    const { client } = createClient();
    const results: Array<{ toolUseId?: string; images: Array<{ dataUrl: string }> }> = [];

    await client.runTurn({ instruction: "please TOOL_RESULT_IMAGE now", onToolResult: (result) => results.push(result) });
    client.dispose();

    expect(results).toEqual([
      { toolUseId: "toolu_123", images: [{ dataUrl: "data:image/png;base64,IMGDATA" }] },
    ]);
  });

  it("does not call onToolResult for a tool_result with only text content", async () => {
    const { client } = createClient();
    const results: unknown[] = [];

    await client.runTurn({ instruction: "please TOOL_RESULT_NO_IMAGE now", onToolResult: (result) => results.push(result) });
    client.dispose();

    expect(results).toEqual([]);
  });

  it("reports the conversation's context size, learning the model's window from the first result", async () => {
    const { client } = createClient();
    const first: unknown[] = [];
    await client.runTurn({ instruction: "please USAGE now", onContextUsage: (usage) => first.push(usage) });
    // 上限は最初の result で分かる。それまでは使用量だけ、分かった時点で割合つきで知らせ直す。
    // サブエージェントの応答 (別のコンテキスト) は数えない。
    expect(first).toEqual([
      { usedTokens: 4157, windowTokens: null },
      { usedTokens: 4157, windowTokens: 1_000_000 },
    ]);

    const second: unknown[] = [];
    await client.runTurn({ instruction: "please USAGE again", onContextUsage: (usage) => second.push(usage) });
    client.dispose();
    // 同じモデルの次の turn では、最初の応答から上限つきで出る (同じ値を 2 度は知らせない)。
    expect(second).toEqual([{ usedTokens: 4157, windowTokens: 1_000_000 }]);
  });

  it("passes the account's usage limits on as they arrive, apart from any one turn", async () => {
    const { client } = createClient();
    const limits: unknown[] = [];
    client.on("rateLimit", (info) => limits.push(info));
    await client.runTurn({ instruction: "please USAGE now" });
    client.dispose();
    expect(limits).toEqual([{
      status: "allowed", resetsAt: 1796371200, rateLimitType: "seven_day", isUsingOverage: false,
      unifiedWindows: { seven_day: { utilization: 0.07, resetsAt: 1796371200, status: "allowed" } },
    }]);
  });

  it("never leaks ANTHROPIC_API_KEY and uses the default claude config (no CLAUDE_CONFIG_DIR override)", async () => {
    const previousApiKey = process.env.ANTHROPIC_API_KEY;
    const secretKey = "SECRET_FOR_CLAUDE_STREAM_CLIENT_TEST";
    const previousSecret = process.env[secretKey];
    const previousLocale = process.env.LC_CLAUDE_CLIENT_TEST;
    process.env.ANTHROPIC_API_KEY = "sk-should-not-leak";
    process.env[secretKey] = "should-not-leak";
    process.env.LC_CLAUDE_CLIENT_TEST = "ja_JP.UTF-8";

    const { client, dir } = createClient();
    try {
      await client.runTurn({ instruction: "capture env" });
      const capture = readFakeCapture(dir);

      expect(capture.env.ANTHROPIC_API_KEY).toBeUndefined();
      expect(capture.env.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
      expect(capture.env[secretKey]).toBeUndefined();
      expect(capture.env.CLAUDE_CONFIG_DIR).toBeUndefined();
      expect(capture.env.LC_CLAUDE_CLIENT_TEST).toBe("ja_JP.UTF-8");
    } finally {
      restoreEnv("ANTHROPIC_API_KEY", previousApiKey);
      restoreEnv(secretKey, previousSecret);
      restoreEnv("LC_CLAUDE_CLIENT_TEST", previousLocale);
      client.dispose();
    }
  });

  it("reports logged out when a turn result is a not-logged-in auth error", async () => {
    const { client } = createClient(AUTH_ERROR_RESULT_BIN);

    const turn = await client.runTurn({ instruction: "hi" });
    const status = await client.getStatus();
    client.dispose();

    expect(turn.isError).toBe(true);
    expect(status.loggedIn).toBe(false);
    expect(status.error).toContain("ログイン");
  });

  it("rejects a turn when the process exits without responding", async () => {
    const { client } = createClient(EXIT_BIN);

    await expect(client.runTurn({ instruction: "hi" })).rejects.toThrow();
    client.dispose();
  });

  it("passes the required permission and mcp flags to claude", async () => {
    const { client, dir } = createClient();

    await client.runTurn({ instruction: "flags", model: "claude-sonnet-4-6" });
    const capture = readFakeCapture(dir);
    client.dispose();

    const argv = capture.argv;
    expect(argv).toContain("--print");
    expect(argv).toContain("--input-format");
    expect(argv).toContain("stream-json");
    expect(argv).toContain("--output-format");
    expect(argv).toContain("--strict-mcp-config");
    expect(argv).toContain("--permission-mode");
    expect(argv).toContain("dontAsk");
    expect(argv).toContain("--allowedTools");
    expect(argv).toContain(ALLOWED_TOOLS);
    expect(argv).toContain("--disallowedTools");
    expect(argv).toContain("Bash");
    expect(argv).toContain("--model");
    expect(argv).toContain("claude-sonnet-4-6");
    const mcpConfigIndex = argv.indexOf("--mcp-config");
    expect(mcpConfigIndex).toBeGreaterThanOrEqual(0);
    expect(JSON.parse(argv[mcpConfigIndex + 1])).toEqual(MCP_CONFIG);
  });

  it("keeps WebSearch/WebFetch disallowed by default (webSearchEnabled omitted)", async () => {
    const { client, dir } = createClient();

    await client.runTurn({ instruction: "no web" });
    const capture = readFakeCapture(dir);
    client.dispose();

    const argv = capture.argv;
    const allowedTools = argv[argv.indexOf("--allowedTools") + 1];
    expect(allowedTools).toBe(ALLOWED_TOOLS);
    const disallowed = argv.slice(argv.indexOf("--disallowedTools") + 1, argv.indexOf("--model"));
    expect(disallowed).toEqual(["Bash", "Write", "Edit", "WebFetch", "WebSearch", "Task"]);
  });

  it("allows WebSearch/WebFetch for a turn with webSearchEnabled: true, keeping Bash/Write/Edit/Task disallowed", async () => {
    const { client, dir } = createClient();

    await client.runTurn({ instruction: "with web", webSearchEnabled: true });
    const capture = readFakeCapture(dir);
    client.dispose();

    const argv = capture.argv;
    const allowedTools = argv[argv.indexOf("--allowedTools") + 1];
    expect(allowedTools).toBe(`${ALLOWED_TOOLS} WebSearch WebFetch`);
    const disallowed = argv.slice(argv.indexOf("--disallowedTools") + 1, argv.indexOf("--model"));
    expect(disallowed).toEqual(["Bash", "Write", "Edit", "Task"]);
  });

  it("treats webSearchEnabled: false the same as omitted (web tools disallowed)", async () => {
    const { client, dir } = createClient();

    await client.runTurn({ instruction: "web off", webSearchEnabled: false });
    const capture = readFakeCapture(dir);
    client.dispose();

    const argv = capture.argv;
    expect(argv[argv.indexOf("--allowedTools") + 1]).toBe(ALLOWED_TOOLS);
    expect(argv).toContain("WebSearch");
    expect(argv).toContain("WebFetch");
  });

  it("keeps the Agent tool disallowed when subagents are omitted or turned off, and sets no subagent env", async () => {
    const { client, dir } = createClient();

    await client.runTurn({ instruction: "no subagents" });
    const omitted = readFakeCapture(dir);
    await client.runTurn({ instruction: "subagents off", subagents: { enabled: false, maxDepth: 3, maxConcurrent: 5 } });
    const off = readFakeCapture(dir);
    client.dispose();

    for (const capture of [omitted, off]) {
      expect(allowedToolsOf(capture)).toBe(ALLOWED_TOOLS);
      expect(disallowedToolsOf(capture)).toContain("Task");
      expect(capture.env.CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH).toBeUndefined();
      expect(capture.env.CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS).toBeUndefined();
      expect(capture.env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS).toBeUndefined();
    }
  });

  it("allows the Agent tool and passes the depth and concurrency limits when subagents are on", async () => {
    const { client, dir } = createClient();

    await client.runTurn({
      instruction: "with subagents",
      webSearchEnabled: true,
      subagents: { enabled: true, maxDepth: 2, maxConcurrent: 4 },
    });
    const capture = readFakeCapture(dir);
    client.dispose();

    expect(allowedToolsOf(capture)).toBe(`${ALLOWED_TOOLS} WebSearch WebFetch Agent Task`);
    // Bash / Write / Edit stay blocked: a subagent inherits the parent's permission rules.
    expect(disallowedToolsOf(capture)).toEqual(["Bash", "Write", "Edit"]);
    expect(capture.env.CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH).toBe("2");
    expect(capture.env.CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS).toBe("4");
    // Subagents must finish inside the turn: the process is ended as soon as the result arrives.
    expect(capture.env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS).toBe("1");
  });

  it("reports a subagent's tool calls but keeps its text out of the main reply", async () => {
    const { client } = createClient();
    const toolUses: Array<{ id?: string; name?: string }> = [];
    const toolResults: Array<string | undefined> = [];
    const deltas: string[] = [];

    const result = await client.runTurn({
      instruction: "SUBAGENT",
      subagents: { enabled: true, maxDepth: 1, maxConcurrent: 3 },
      onToolUse: (tool) => toolUses.push({ id: tool.id, name: tool.name }),
      onToolResult: (toolResult) => toolResults.push(toolResult.toolUseId),
      onDelta: (delta) => deltas.push(delta),
    });
    client.dispose();

    // A subagent's result is reported even without images, so its activity row can be closed;
    // an ordinary text-only tool result still is not.
    expect(toolResults).toEqual(["toolu_agent"]);

    expect(toolUses).toEqual([
      { id: "toolu_agent", name: "Agent" },
      { id: "toolu_sub_tool", name: "mcp__sigma-studio-local__insert_content" },
    ]);
    expect(deltas).toEqual(["MAIN_DELTA"]);
    expect(result.finalText).toBe("MAIN_TEXT");
  });

  it("allows every sigma-studio-local tool on every turn, whatever the instruction or an earlier refusal", async () => {
    const { client, dir } = createClient();

    const first = await client.runTurn({ instruction: "full prompt mentioning insert_graph and 二次関数のグラフを追加して" });
    const afterGraph = readFakeCapture(dir);
    await client.runTurn({ instruction: "問題1の解答の数値を3から5に直して" });
    const afterBody = readFakeCapture(dir);
    // A refusal is still reported to the caller, but it changes nothing on the session's later turns.
    const refused = await client.runTurn({
      instruction: "DENY:mcp__sigma-studio-local__insert_table,Bash",
      resumeSessionId: first.sessionId,
    });
    expect(refused.permissionDenials).toHaveLength(2);
    await client.runTurn({ instruction: "続けて", resumeSessionId: refused.sessionId });
    const afterRefusal = readFakeCapture(dir);
    await client.runTurn({ instruction: "続けて", resumeSessionId: refused.sessionId, webSearchEnabled: true });
    const afterRefusalWithWeb = readFakeCapture(dir);
    client.dispose();

    for (const capture of [afterGraph, afterBody, afterRefusal]) {
      expect(allowedToolsOf(capture)).toBe(ALLOWED_TOOLS);
      expect(disallowedToolsOf(capture)).toEqual(["Bash", "Write", "Edit", "WebFetch", "WebSearch", "Task"]);
    }
    expect(allowedToolsOf(afterRefusalWithWeb)).toBe(`${ALLOWED_TOOLS} WebSearch WebFetch`);
    expect(disallowedToolsOf(afterRefusalWithWeb)).toEqual(["Bash", "Write", "Edit", "Task"]);
  });

  it("uses a per-turn mcpConfig override instead of the constructor default when provided", async () => {
    const { client, dir } = createClient();
    const perRunConfig = {
      mcpServers: {
        "sigma-studio-local": { command: "node", args: ["/tmp/sigma-doc-mcp-server.cjs"], env: { SIGMA_STUDIO_RUN_CONTEXT_FILE: "/data/ai-run-context/claude-run_123.run-context.json" } },
      },
    };

    await client.runTurn({ instruction: "flags", mcpConfig: perRunConfig });
    const capture = readFakeCapture(dir);
    client.dispose();

    const mcpConfigIndex = capture.argv.indexOf("--mcp-config");
    expect(mcpConfigIndex).toBeGreaterThanOrEqual(0);
    expect(JSON.parse(capture.argv[mcpConfigIndex + 1])).toEqual(perRunConfig);
  });

  it("falls back to the constructor default mcpConfig when no per-turn override is given", async () => {
    const { client, dir } = createClient();

    await client.runTurn({ instruction: "no override" });
    const capture = readFakeCapture(dir);
    client.dispose();

    const mcpConfigIndex = capture.argv.indexOf("--mcp-config");
    expect(JSON.parse(capture.argv[mcpConfigIndex + 1])).toEqual(MCP_CONFIG);
  });

  it("spawns a fresh process per turn, and resumes via --resume when a sessionId is passed back", async () => {
    const { client, dir } = createClient();

    const first = await client.runTurn({ instruction: "turn one" });
    const second = await client.runTurn({ instruction: "turn two", resumeSessionId: first.sessionId });
    const capture = readFakeCapture(dir);
    client.dispose();

    // Every turn is its own process (this is what makes concurrent turns from
    // different chat rooms safe), so pids differ even though the fake binary
    // echoes back the same sessionId for --resume calls.
    expect(second.finalText).toBe("ECHO:turn two");
    expect(capture.argv).toContain("--resume");
    expect(capture.argv).toContain(first.sessionId);
  });

  it("does not pass --resume on a fresh turn with no prior session", async () => {
    const { client, dir } = createClient();

    await client.runTurn({ instruction: "turn one" });
    const capture = readFakeCapture(dir);
    client.dispose();

    expect(capture.argv).not.toContain("--resume");
  });

  it("uses the requested model and effort for each turn independently", async () => {
    const { client, dir } = createClient();

    const first = await client.runTurn({ instruction: "turn one", model: "claude-opus-4-8" });
    const second = await client.runTurn({
      instruction: "turn two",
      model: "claude-sonnet-5",
      reasoningEffort: "high",
    });
    const capture = readFakeCapture(dir);
    client.dispose();

    expect(first.finalText).toBe("ECHO:turn one");
    expect(second.finalText).toBe("ECHO:turn two");
    expect(capture.argv).toContain("claude-sonnet-5");
    expect(capture.argv.slice(capture.argv.indexOf("--effort"), capture.argv.indexOf("--effort") + 2))
      .toEqual(["--effort", "high"]);
  });

  it("runs two turns concurrently without one blocking or corrupting the other", async () => {
    const { client } = createClient();

    const [first, second] = await Promise.all([
      client.runTurn({ instruction: "room A" }),
      client.runTurn({ instruction: "room B" }),
    ]);
    client.dispose();

    expect(first.finalText).toBe("ECHO:room A");
    expect(second.finalText).toBe("ECHO:room B");
    expect(first.sessionId).not.toBe(second.sessionId);
  });

  it("cancels an in-flight turn via cancelRun and resolves with cancelled: true", async () => {
    const { client } = createClient(HANG_BIN);
    // Warm the availability cache first so the timed wait below only has to
    // cover spawn + cancel-handle registration, not the `claude --version` probe.
    await client.getStatus();

    const runTurnPromise = client.runTurn({ instruction: "hang please", runId: "run_claude_cancel_1" });
    await new Promise((resolve) => setTimeout(resolve, 200));
    const cancelled = client.cancelRun("run_claude_cancel_1");
    expect(cancelled).toBe(true);

    const result = await runTurnPromise;
    client.dispose();

    expect(result.cancelled).toBe(true);
    expect(result.isError).toBe(false);
  }, 20000);

  it("cancelRun returns false for an unknown runId", async () => {
    const { client } = createClient();

    expect(client.cancelRun("no-such-run")).toBe(false);
    client.dispose();
  });

  it("escalates to SIGKILL when the process ignores SIGTERM past the cancel grace period", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "fake-claude-stream-"));
    tempDirs.push(dir);
    const fakeClaudeBin = path.join(dir, "claude");
    writeFileSync(fakeClaudeBin, HANG_IGNORE_SIGTERM_BIN, "utf8");
    chmodSync(fakeClaudeBin, 0o755);
    const client = new ClaudeStreamClient({
      claudeConfigDir: path.join(dir, "claude-home"),
      mcpConfig: MCP_CONFIG,
      claudeBin: fakeClaudeBin,
      cancelGraceMs: 150,
    });
    await client.getStatus();

    const runTurnPromise = client.runTurn({ instruction: "hang please", runId: "run_claude_cancel_2" });
    await new Promise((resolve) => setTimeout(resolve, 200));
    client.cancelRun("run_claude_cancel_2");

    const result = await runTurnPromise;
    client.dispose();

    expect(result.cancelled).toBe(true);
  }, 20000);

  it("reprobes availability after an unavailable result", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "fake-claude-stream-"));
    tempDirs.push(dir);
    const fakeClaudeBin = path.join(dir, "claude");
    const client = new ClaudeStreamClient({
      claudeConfigDir: path.join(dir, "claude-home"),
      mcpConfig: MCP_CONFIG,
      claudeBin: fakeClaudeBin,
    });

    const unavailable = await client.getStatus();
    expect(unavailable.available).toBe(false);

    writeFileSync(fakeClaudeBin, FAKE_CLAUDE_BIN, "utf8");
    chmodSync(fakeClaudeBin, 0o755);

    const available = await client.getStatus();
    client.dispose();

    expect(available.available).toBe(true);
    expect(available.loggedIn).toBe(true);
  });
});

function createClient(binSource = FAKE_CLAUDE_BIN): ClientFixture {
  const dir = mkdtempSync(path.join(tmpdir(), "fake-claude-stream-"));
  tempDirs.push(dir);
  const fakeClaudeBin = path.join(dir, "claude");
  const claudeConfigDir = path.join(dir, "claude-home");
  const modelCatalogDir = path.join(dir, "model-catalog");
  writeFileSync(fakeClaudeBin, binSource, "utf8");
  chmodSync(fakeClaudeBin, 0o755);

  return {
    dir,
    claudeConfigDir,
    fakeClaudeBin,
    modelCatalogDir,
    client: new ClaudeStreamClient({
      claudeConfigDir,
      // 実ホームの ~/.claude を読まない。
      modelCatalogDir,
      mcpConfig: MCP_CONFIG,
      claudeBin: fakeClaudeBin,
      defaultModel: "claude-opus-4-8",
      availabilityProbeTimeoutMs: 10_000,
    }),
  };
}

function readFakeCapture(dir: string): FakeCapture {
  return JSON.parse(readFileSync(path.join(dir, "fake-capture.json"), "utf8")) as FakeCapture;
}

function allowedToolsOf(capture: FakeCapture): string {
  return capture.argv[capture.argv.indexOf("--allowedTools") + 1];
}

function disallowedToolsOf(capture: FakeCapture): string[] {
  return capture.argv.slice(capture.argv.indexOf("--disallowedTools") + 1, capture.argv.indexOf("--model"));
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function restoreEnv(key: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[key];
    return;
  }
  process.env[key] = value;
}

// 実機の claude を模す: stream-json モードでは stdin に最初のメッセージが来るまで
// system/init を出さない (init を startup で出さないのが重要 — デッドロック退行検知のため)。
const FAKE_CLAUDE_BIN = `#!/usr/bin/env node
const readline = require("node:readline");
const fs = require("node:fs");
const path = require("node:path");

if (process.argv.includes("--version")) {
  console.log("claude-fake 2.1.195 (Claude Code)");
  process.exit(0);
}
if (process.argv.includes("--help")) {
  console.log("--model <model> Model for the current session. Provide an alias for the latest model (e.g. 'fable', 'opus', or 'sonnet') or a model's full name (e.g. 'claude-fable-5').");
  process.exit(0);
}
if (!process.argv.includes("stream-json")) {
  process.exit(2);
}

const capturePath = path.join(process.cwd(), "..", "fake-capture.json");
fs.writeFileSync(capturePath, JSON.stringify({
  argv: process.argv.slice(2),
  env: process.env,
  pid: process.pid,
  cwd: process.cwd(),
}, null, 2));

function send(message) { process.stdout.write(JSON.stringify(message) + "\\n"); }
// Like the real CLI without --fork-session, --resume keeps the resumed session's id.
const resumeIndex = process.argv.indexOf("--resume");
const sessionId = resumeIndex >= 0 ? process.argv[resumeIndex + 1] : "sess_" + process.pid;

// The real result's permission_denials entries: { tool_name, tool_use_id, tool_input }.
// "DENY:<tool_name>,<tool_name>" in the turn's text makes the turn report those tools as refused.
function permissionDenials(text) {
  const match = text.match(/DENY:(\\S+)/);
  return match
    ? match[1].split(",").map((name, index) => ({ tool_name: name, tool_use_id: "toolu_denied_" + index, tool_input: { fileId: "file_1" } }))
    : [];
}

let initSent = false;
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  fs.writeFileSync(path.join(process.cwd(), "..", "fake-last-message.json"), JSON.stringify(msg));
  if (!initSent) {
    initSent = true;
    send({ type: "system", subtype: "init", session_id: sessionId, apiKeySource: "none", model: "claude-opus-4-8" });
  }
  const text = (msg && msg.message && msg.message.content && msg.message.content[0] && msg.message.content[0].text) || "";
  if (text.includes("DELTA")) {
    send({ type: "stream_event", event: { delta: { type: "text_delta", text: "DELTA_CHUNK" } } });
  }
  if (text.includes("THINKING")) {
    // Without --thinking-display the CLI still opens thinking blocks, but their text is empty.
    const shown = process.argv.includes("--thinking-display");
    send({ type: "stream_event", event: { delta: { type: "thinking_delta", thinking: shown ? "THINK_A" : "" } } });
    send({ type: "stream_event", event: { delta: { type: "thinking_delta", thinking: shown ? "THINK_B" : "" } } });
    send({ type: "stream_event", event: { delta: { type: "signature_delta", signature: "sig" } } });
  }
  if (text.includes("TOOL_RESULT_IMAGE")) {
    send({
      type: "user",
      message: {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "toolu_123",
            content: [
              { type: "text", text: "検証OK" },
              { type: "image", source: { type: "base64", media_type: "image/png", data: "IMGDATA" } },
            ],
          },
        ],
      },
    });
  }
  if (text.includes("TOOL_RESULT_NO_IMAGE")) {
    send({
      type: "user",
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "toolu_999", content: [{ type: "text", text: "OK" }] }],
      },
    });
  }
  if (text.includes("SUBAGENT")) {
    // The real CLI: the launch is a main-conversation tool_use named Agent; everything the
    // subagent does carries parent_tool_use_id = that tool_use's id.
    send({ type: "assistant", parent_tool_use_id: null, message: { role: "assistant", content: [
      { type: "tool_use", id: "toolu_agent", name: "Agent", input: { description: "図の下書き", subagent_type: "general-purpose", prompt: "..." } },
    ] }, session_id: sessionId });
    send({ type: "stream_event", parent_tool_use_id: "toolu_agent", event: { delta: { type: "text_delta", text: "SUB_DELTA" } } });
    send({ type: "assistant", parent_tool_use_id: "toolu_agent", message: { role: "assistant", content: [
      { type: "text", text: "SUB_TEXT" },
      { type: "tool_use", id: "toolu_sub_tool", name: "mcp__sigma-studio-local__insert_content", input: {} },
    ] }, session_id: sessionId });
    send({ type: "user", parent_tool_use_id: "toolu_agent", message: { role: "user", content: [
      { type: "tool_result", tool_use_id: "toolu_sub_tool", content: [{ type: "text", text: "ok" }] },
    ] } });
    send({ type: "user", parent_tool_use_id: null, message: { role: "user", content: [
      { type: "tool_result", tool_use_id: "toolu_agent", content: [{ type: "text", text: "下書きを作りました" }] },
    ] } });
    send({ type: "stream_event", parent_tool_use_id: null, event: { delta: { type: "text_delta", text: "MAIN_DELTA" } } });
    send({ type: "assistant", parent_tool_use_id: null, message: { role: "assistant", content: [{ type: "text", text: "MAIN_TEXT" }] }, session_id: sessionId });
    send({ type: "result", subtype: "success", is_error: false, result: "", session_id: sessionId, total_cost_usd: 0.01, num_turns: 1, permission_denials: [] });
    return;
  }
  if (text.includes("USAGE")) {
    // The shapes Claude Code 2.1.332 emits: a rate_limit_event before the response, usage on the
    // assistant message, and the model's context window only on the result.
    send({ type: "rate_limit_event", rate_limit_info: { status: "allowed", resetsAt: 1796371200, rateLimitType: "seven_day", isUsingOverage: false, unifiedWindows: { seven_day: { utilization: 0.07, resetsAt: 1796371200, status: "allowed" } } }, session_id: sessionId });
    send({ type: "assistant", parent_tool_use_id: "toolu_sub", message: { role: "assistant", model: "claude-haiku-5-5", content: [], usage: { input_tokens: 900000, output_tokens: 1 } }, session_id: sessionId });
    send({ type: "assistant", parent_tool_use_id: null, message: { role: "assistant", model: "claude-opus-4-8", content: [{ type: "text", text: "ECHO:" + text }], usage: { input_tokens: 2, cache_creation_input_tokens: 3502, cache_read_input_tokens: 649, output_tokens: 4 } }, session_id: sessionId });
    send({ type: "result", subtype: "success", is_error: false, result: "ECHO:" + text, session_id: sessionId, total_cost_usd: 0.01, num_turns: 1, permission_denials: [], modelUsage: { "claude-opus-4-8": { inputTokens: 1176, outputTokens: 20, contextWindow: 1000000 } } });
    return;
  }
  send({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "ECHO:" + text }] }, session_id: sessionId });
  send({ type: "result", subtype: "success", is_error: false, result: "ECHO:" + text, session_id: sessionId, total_cost_usd: 0.01, num_turns: 1, permission_denials: permissionDenials(text) });
});
`;

// 未ログイン: init は apiKeySource:"none" で出るが result が is_error + "Not logged in"。
const AUTH_ERROR_RESULT_BIN = `#!/usr/bin/env node
const readline = require("node:readline");
if (process.argv.includes("--version")) { console.log("claude-fake 2.1.195"); process.exit(0); }
if (!process.argv.includes("stream-json")) { process.exit(2); }
function send(message) { process.stdout.write(JSON.stringify(message) + "\\n"); }
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", () => {
  send({ type: "system", subtype: "init", session_id: "sess_auth", apiKeySource: "none", model: "claude-opus-4-8" });
  send({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "Not logged in · Please run /login" }] }, session_id: "sess_auth" });
  send({ type: "result", subtype: "success", is_error: true, result: "Not logged in · Please run /login", session_id: "sess_auth", num_turns: 1, permission_denials: [] });
});
`;

// Each stdout gap stays below the idle timeout, while total turn time exceeds it.
const PROGRESS_BIN = `#!/usr/bin/env node
const readline = require("node:readline");
if (process.argv.includes("--version")) { console.log("claude-fake 2.1.195"); process.exit(0); }
if (!process.argv.includes("stream-json")) { process.exit(2); }
function send(message) { process.stdout.write(JSON.stringify(message) + "\\n"); }
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", () => {
  send({ type: "system", subtype: "init", session_id: "sess_progress", apiKeySource: "none", model: "claude-opus-4-8" });
  setTimeout(() => send({ type: "stream_event", event: { delta: { type: "text_delta", text: "step1" } } }), 200);
  setTimeout(() => send({ type: "stream_event", event: { delta: { type: "text_delta", text: "step2" } } }), 400);
  setTimeout(() => send({ type: "stream_event", event: { delta: { type: "text_delta", text: "step3" } } }), 600);
  setTimeout(() => send({ type: "result", subtype: "success", is_error: false, result: "ACTIVE_DONE", session_id: "sess_progress", num_turns: 1, permission_denials: [] }), 800);
});
`;

const CONTINUOUS_PROGRESS_BIN = `#!/usr/bin/env node
const readline = require("node:readline");
if (process.argv.includes("--version")) { console.log("claude-fake 2.1.195"); process.exit(0); }
if (!process.argv.includes("stream-json")) { process.exit(2); }
function send(message) { process.stdout.write(JSON.stringify(message) + "\\n"); }
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", () => {
  send({ type: "system", subtype: "init", session_id: "sess_continuous", apiKeySource: "none", model: "claude-opus-4-8" });
  setInterval(() => send({ type: "stream_event", event: { delta: { type: "text_delta", text: "." } } }), 50);
});
`;

// spawn は成功するが、turn の入力後に result を返さずプロセスが落ちるケース。
const EXIT_BIN = `#!/usr/bin/env node
if (process.argv.includes("--version")) { console.log("claude-fake 2.1.195"); process.exit(0); }
if (!process.argv.includes("stream-json")) { process.exit(2); }
process.stderr.write("boom\\n");
setTimeout(() => process.exit(1), 50);
`;

// init だけ返してハングし続ける (result を出さない): cancelRun() のテスト用。
// SIGTERM はトラップしないため、通常のkillでNodeプロセスとして終了する。
const HANG_BIN = `#!/usr/bin/env node
const readline = require("node:readline");
if (process.argv.includes("--version")) { console.log("claude-fake 2.1.195"); process.exit(0); }
if (!process.argv.includes("stream-json")) { process.exit(2); }
function send(message) { process.stdout.write(JSON.stringify(message) + "\\n"); }
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", () => {
  send({ type: "system", subtype: "init", session_id: "sess_hang", apiKeySource: "none", model: "claude-opus-4-8" });
});
`;

// HANG_BIN と同じだが SIGTERM を無視する: cancelRun() の SIGKILL エスカレーションのテスト用。
// result の後も stdin の EOF を無視して居座る (終了しない CLI の代わり)。SIGTERM では終わる。
const LINGER_AFTER_RESULT_BIN = `#!/usr/bin/env node
const readline = require("node:readline");
const fs = require("node:fs");
const path = require("node:path");
if (process.argv.includes("--version")) { console.log("claude-fake 2.1.195"); process.exit(0); }
if (!process.argv.includes("stream-json")) { process.exit(2); }
fs.writeFileSync(path.join(process.cwd(), "..", "linger-pid"), String(process.pid));
function send(message) { process.stdout.write(JSON.stringify(message) + "\\n"); }
setInterval(() => {}, 1000);
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", () => {
  send({ type: "system", subtype: "init", session_id: "sess_linger", apiKeySource: "none", model: "claude-opus-4-8" });
  send({ type: "result", subtype: "success", is_error: false, result: "done", session_id: "sess_linger", num_turns: 1 });
});
`;

const HANG_IGNORE_SIGTERM_BIN = `#!/usr/bin/env node
const readline = require("node:readline");
if (process.argv.includes("--version")) { console.log("claude-fake 2.1.195"); process.exit(0); }
if (!process.argv.includes("stream-json")) { process.exit(2); }
process.on("SIGTERM", () => {});
function send(message) { process.stdout.write(JSON.stringify(message) + "\\n"); }
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", () => {
  send({ type: "system", subtype: "init", session_id: "sess_hang2", apiKeySource: "none", model: "claude-opus-4-8" });
});
`;
