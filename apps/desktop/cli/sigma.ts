import { createHash } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { setAppLocale } from "@/lib/i18n";
import { isWriteCapableMcpToolName } from "../electron/ai-edit-shared";
import { resolveDesktopPromptLocale } from "../electron/desktop-settings";
import { buildSigmaStudioMcpContextEnv, SIGMA_STUDIO_EXTERNAL_AGENT_ENV } from "../electron/sigma-studio-mcp-launch";
import { createSigmaDocMcpServer } from "../mcp/sigma-doc-mcp-server-core";
import desktopPackage from "../package.json";
import { AgentClient, loadAgentToken, readAgentTokenFromStdin, saveAgentToken, type AgentSecretRedactor } from "./agent-client";
import { SharedLibrary } from "./shared-library";
import { sharedPdfExport, sharedTools } from "./shared-tools";
import { exportSkill, readSkill } from "./skill";

const commands = [
  "login < token-from-stdin",
  "status",
  "list [--workspace <id>]",
  "search <query>",
  "read <fileId> [--full]",
  "tools [name]",
  "call <tool> [--input <json> | --input-file <path>] [--dry-run] [--yes]",
  "pdf <fileId> <output.pdf>",
  "skill print",
  "skill export <directory>",
  "mcp [--yes]",
];

interface CliResult {
  output: unknown;
  exitCode?: number;
}

function ok(data: Record<string, unknown>): CliResult {
  return { output: { ok: true, ...data } };
}

function failed(code: string, message: string, data?: Record<string, unknown>): CliResult {
  return { exitCode: 1, output: { ok: false, error: { code, message }, ...(data ? { data } : {}) } };
}

async function listTools(client: Client): Promise<Tool[]> {
  const tools: Tool[] = [];
  let cursor: string | undefined;
  do {
    const page = await client.listTools({ cursor });
    tools.push(...page.tools);
    cursor = page.nextCursor;
  } while (cursor);
  return tools;
}

async function call(client: Client, name: string, args: Record<string, unknown>): Promise<CliResult> {
  const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 300_000 });
  const content = Array.isArray(result.content) ? result.content : [];
  if (!result.structuredContent) {
    return { output: { ok: !result.isError, content }, exitCode: result.isError ? 1 : 0 };
  }
  // The first text block mirrors structuredContent. Other blocks include preview images.
  const attachments = content.slice(1);
  return {
    output: attachments.length ? { ...result.structuredContent, content: attachments } : result.structuredContent,
    exitCode: result.isError ? 1 : 0,
  };
}

export async function runSigma(argv: string[], setOutputRedactor?: (redact: AgentSecretRedactor) => void): Promise<CliResult | undefined> {
  const { values, positionals } = parseArgs({
    args: argv[0] === "--" ? argv.slice(1) : argv,
    allowPositionals: true,
    options: {
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
      profile: { type: "string" },
      workspace: { type: "string" },
      full: { type: "boolean" },
      input: { type: "string" },
      "input-file": { type: "string" },
      yes: { type: "boolean" },
      "dry-run": { type: "boolean" },
    },
  });
  const [command, argument, detail] = positionals;
  const version = desktopPackage.version;
  if (values.version) return ok({ version });
  if (values.help || command === "help" || !command) {
    return ok({ version, usage: "node sigma.cjs [--profile <stateDir>] <command>", commands });
  }
  const usage = (syntax: string) => failed("INVALID_INPUT", `使い方: node sigma.cjs ${syntax}`);
  if (values.profile !== undefined && !values.profile.trim()) return failed("INVALID_INPUT", "--profile に保存先を指定してください。");

  if (command === "skill" && positionals.length <= 3) {
    if (argument === "print" && !detail) return { output: await readSkill() };
    if (argument === "export" && detail) return ok({ file: await exportSkill(detail) });
    return usage("skill print | export <directory>");
  }

  if (!["login", "status", "list", "search", "read", "tools", "call", "pdf", "mcp"].includes(command)) return usage("--help");
  const login = command === "login";
  if (login && positionals.length !== 1) return usage("login < token-from-stdin");
  const token = await (login ? readAgentTokenFromStdin() : loadAgentToken());
  const agent = new AgentClient(token);
  setOutputRedactor?.(agent.redactSecrets);
  const identity = await agent.whoami();
  if (login) {
    await saveAgentToken(token);
    return ok({ label: identity.label, access: identity.access, expiresAt: identity.expiresAt });
  }
  if (command === "status" && positionals.length === 1) return ok({ version, server: agent.origin, ...identity });
  const state = values.profile ?? path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), ".local", "state"), "sigma");
  // The server's token ID stays stable when a credential broker changes its surrogate value.
  const namespace = createHash("sha256").update(JSON.stringify([agent.origin, identity.userId, identity.tokenId])).digest("hex");
  const userDataDir = path.resolve(state, namespace);
  await mkdir(userDataDir, { recursive: true, mode: 0o700 });
  const dataDir = path.join(userDataDir, "data");
  const locale = resolveDesktopPromptLocale(dataDir, new Intl.DateTimeFormat().resolvedOptions().locale);
  setAppLocale(locale);
  delete process.env.SIGMA_STUDIO_DATA_DIR;
  Object.assign(process.env, buildSigmaStudioMcpContextEnv({
    userDataDir,
    provider: "external",
    uiLocale: locale,
    renderBridgeFile: "",
    runContextFile: "",
  }));
  delete process.env[SIGMA_STUDIO_EXTERNAL_AGENT_ENV];

  const library = new SharedLibrary(userDataDir, agent);
  const confirmDestructiveTools = () => values.yes === true || (command === "call" && values["dry-run"] === true);
  const server = createSigmaDocMcpServer({
    store: library.store,
    readSvgSource: (fileId, source) => library.readSvgSource(fileId, source),
    tools: sharedTools(library, identity, confirmDestructiveTools, command === "mcp" ? agent.redactSecrets : undefined),
    instructions: "Sigma Studio の共同編集サーバーにある共有教材を扱います。書き込みツールは変更を共同編集サーバーに反映します。",
    confirmDestructiveTools,
    warmProposalIndex: command === "mcp",
    exportPdf: sharedPdfExport(library, locale),
  });
  if (command === "mcp" && positionals.length === 1) {
    await server.connect(new StdioServerTransport());
    return;
  }
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "sigma-cli", version });
  await server.connect(serverTransport);
  try {
    await client.connect(clientTransport);
    if (command === "tools" && positionals.length <= 2) {
      const tools = await listTools(client);
      if (!argument) return ok({ tools: tools.map(({ name, title, annotations }) => ({ name, title, annotations })) });
      const tool = tools.find(({ name }) => name === argument);
      return tool ? ok({ tool }) : failed("NOT_FOUND", `ツールが見つかりません: ${argument}`);
    }
    if (command === "list" && positionals.length === 1) return await call(client, "list_local_documents", values.workspace ? { workspaceId: values.workspace } : {});
    if (command === "search" && argument && positionals.length === 2) return await call(client, "search_library", { query: argument });
    if (command === "read" && argument && positionals.length === 2) return await call(client, "read_local_document", { fileId: argument, detail: values.full ? "full" : "summary" });
    if (command === "pdf") {
      if (!argument || !detail || positionals.length !== 3) return usage("pdf <fileId> <output.pdf>");
      return await call(client, "export_pdf", { fileId: argument, outputPath: detail });
    }
    if (command === "call" && argument && positionals.length === 2) {
      if (values.input !== undefined && values["input-file"] !== undefined) {
        return usage("call <tool> [--input <json> | --input-file <path>]");
      }
      const input = values["input-file"] === undefined ? values.input ?? "{}" : await readFile(values["input-file"], "utf8");
      let parsed: unknown;
      try {
        parsed = JSON.parse(input);
      } catch {
        return failed("INVALID_INPUT", "ツールの引数は JSON オブジェクトで指定してください。");
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return failed("INVALID_INPUT", "ツールの引数は JSON オブジェクトで指定してください。");
      }
      if (values["dry-run"] && !isWriteCapableMcpToolName(argument)) {
        return failed("INVALID_INPUT", "--dry-run は教材編集ツールに指定してください。");
      }
      return await call(client, argument, { ...parsed, ...(values["dry-run"] ? { writeMode: "dryRun" } : {}) });
    }
    return usage("--help");
  } finally {
    await client.close();
    await server.close();
  }
}
