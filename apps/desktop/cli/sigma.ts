import { spawn } from "node:child_process";
import { once } from "node:events";
import { access, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { setTimeout } from "node:timers/promises";
import { parseArgs } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { setAppLocale } from "@/lib/i18n";
import { LocalAiEditRunContextStore } from "../electron/ai-edit-run-context";
import { loadAiRenderBridgeInfo, LocalAiRenderBridgeStore } from "../electron/ai-render-bridge";
import { resolveDesktopPromptLocale } from "../electron/desktop-settings";
import { OPEN_LIBRARY_DOCUMENT_ARG } from "../electron/external-document-open";
import { LocalMcpEditProposalStore } from "../electron/local-sigma-doc-proposal-store";
import { OFFICIAL_SKILL_DEFINITIONS } from "../electron/official-skill-definitions";
import { buildSigmaStudioMcpEnv, SIGMA_STUDIO_EXTERNAL_AGENT_ENV } from "../electron/sigma-studio-mcp-launch";
import { resolveSigmaStudioUserDataPath } from "../electron/sigma-studio-user-data";
import { createSigmaDocMcpServer } from "../mcp/sigma-doc-mcp-server-core";
import desktopPackage from "../package.json";
import { exportSkill, installSkillAndCommand, skillFile } from "./skill-install";

const commands = [
  "status",
  "list [--workspace <id>]",
  "search <query>",
  "active",
  "read <fileId> [--full]",
  "tools [name]",
  "call <tool> [--input <json> | --input-file <path>] [--yes]",
  "proposals list [--file <fileId>]",
  "proposals wait <proposalId> [--timeout <seconds>]",
  "open <fileId>",
  "install [--dry-run]",
  "skill print",
  "skill export <directory>",
  "skill install [--dry-run]",
  "skill official [id]",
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

function appRunning(): boolean {
  const bridge = loadAiRenderBridgeInfo(process.env);
  if (bridge.state !== "ready" || bridge.info.pid <= 0) return false;
  try {
    process.kill(bridge.info.pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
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

async function waitForProposal(store: LocalMcpEditProposalStore, proposalId: string, seconds: string | undefined) {
  const timeout = Number(seconds ?? 300);
  if (!Number.isSafeInteger(timeout) || timeout < 0 || timeout > 86_400) {
    return failed("INVALID_INPUT", "--timeout は 0〜86400 秒で指定してください。");
  }
  const deadline = Date.now() + timeout * 1000;
  for (;;) {
    const proposal = await store.loadProposal(proposalId);
    if (!proposal) return failed("NOT_FOUND", "提案が見つかりません。");
    const state = { proposalId, fileId: proposal.fileId, status: proposal.status, appliedRevision: proposal.appliedRevision };
    if (proposal.status !== "pending") return ok(state);
    const remaining = deadline - Date.now();
    if (remaining <= 0) return failed("TIMEOUT", "提案は承認待ちです。", state);
    await setTimeout(Math.min(remaining, 1000));
  }
}

async function openLibraryDocument(fileId: string, userDataDir: string): Promise<CliResult> {
  const devApp = process.env.SIGMA_STUDIO_CLI_DEV_APP;
  const executable = process.env.SIGMA_STUDIO_CLI_ELECTRON
    ?? (devApp ? createRequire(__filename)("electron") as string : undefined);
  if (!executable) return failed("APP_UNAVAILABLE", "同梱の sigma または pnpm run sigma から実行してください。");
  await access(executable);
  const args = devApp ? [devApp] : [];
  const env: NodeJS.ProcessEnv = { ...process.env, SIGMA_STUDIO_USER_DATA_DIR: userDataDir };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.SIGMA_STUDIO_DEV_SERVER_URL;
  const child = spawn(executable, [...args, OPEN_LIBRARY_DOCUMENT_ARG + fileId], { env, detached: true, stdio: "ignore" });
  await once(child, "spawn");
  child.unref();
  return ok({ fileId, submitted: true });
}

export async function runSigma(argv: string[]): Promise<CliResult | undefined> {
  const { values, positionals } = parseArgs({
    args: argv[0] === "--" ? argv.slice(1) : argv,
    allowPositionals: true,
    options: {
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
      profile: { type: "string" },
      agent: { type: "string" },
      workspace: { type: "string" },
      full: { type: "boolean" },
      input: { type: "string" },
      "input-file": { type: "string" },
      yes: { type: "boolean" },
      file: { type: "string" },
      timeout: { type: "string" },
      "dry-run": { type: "boolean" },
    },
  });
  const [command, argument, detail] = positionals;
  const version = desktopPackage.version;
  if (values.version) return ok({ version });
  if (values.help || command === "help" || !command) {
    return ok({ version, usage: "sigma [--profile <userData>] [--agent <name>] <command>", commands });
  }
  const usage = (syntax: string) => failed("INVALID_INPUT", `使い方: sigma ${syntax}`);
  if (values.profile !== undefined && !values.profile.trim()) return failed("INVALID_INPUT", "--profile に保存先を指定してください。");

  if (command === "install" && positionals.length === 1) {
    const launcher = process.env.SIGMA_STUDIO_CLI_LAUNCHER;
    if (!launcher) return failed("APP_UNAVAILABLE", "配布版に同梱された sigma から実行してください。");
    return ok(await installSkillAndCommand({ dryRun: values["dry-run"] ?? false, launcher }));
  }
  if (command === "skill" && positionals.length <= 3) {
    if (argument === "print" && !detail) return { output: await readFile(skillFile(), "utf8") };
    if (argument === "export" && detail) return ok({ file: await exportSkill(detail) });
    if (argument === "install" && !detail) return ok(await installSkillAndCommand({ dryRun: values["dry-run"] ?? false }));
    if (argument === "official") {
      if (!detail) return ok({ skills: OFFICIAL_SKILL_DEFINITIONS.map(({ id, description }) => ({ id, description })) });
      const skill = OFFICIAL_SKILL_DEFINITIONS.find(({ id }) => id === detail);
      if (!skill) return failed("NOT_FOUND", "公式スキルが見つかりません。");
      return { output: await readFile(path.join(__dirname, "official-skills", skill.bundledPath), "utf8") };
    }
    return usage("skill print | export <directory> | install [--dry-run] | official [id]");
  }

  const userDataDir = values.profile
    ? path.resolve(values.profile)
    : resolveSigmaStudioUserDataPath();
  const dataDir = path.join(userDataDir, "data");
  const locale = resolveDesktopPromptLocale(dataDir, new Intl.DateTimeFormat().resolvedOptions().locale);
  setAppLocale(locale);
  // Every invocation owns its environment. Use the profile's bridge and a distinct
  // external run namespace, even if a caller inherited an in-app agent environment.
  delete process.env.SIGMA_STUDIO_DATA_DIR;
  Object.assign(process.env, buildSigmaStudioMcpEnv({
    userDataDir,
    provider: "external",
    uiLocale: locale,
    renderBridgeFile: new LocalAiRenderBridgeStore(userDataDir).getBridgeFilePath(),
    runContextFile: new LocalAiEditRunContextStore(userDataDir, "external").getRunContextFilePath(),
  }));
  if (values.agent?.trim()) process.env[SIGMA_STUDIO_EXTERNAL_AGENT_ENV] = values.agent.trim();
  else delete process.env[SIGMA_STUDIO_EXTERNAL_AGENT_ENV];

  const proposals = new LocalMcpEditProposalStore(userDataDir);
  if (command === "status" && positionals.length === 1) {
    return ok({ version, userDataDir, dataDir, appRunning: appRunning(), pendingProposals: (await proposals.listProposals()).length });
  }
  if (command === "active" && positionals.length === 1) {
    const raw = await readFile(path.join(dataDir, "workspace.json"), "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return "{}";
      throw error;
    });
    const workspace = JSON.parse(raw);
    return ok({ fileId: typeof workspace?.activeFileId === "string" ? workspace.activeFileId : null, appRunning: appRunning() });
  }
  if (command === "proposals") {
    if (argument === "list" && positionals.length === 2) {
      const pending = (await proposals.listProposals()).filter((proposal) => !values.file || proposal.fileId === values.file);
      return ok({ proposals: pending });
    }
    if (argument === "wait" && detail && positionals.length === 3) return waitForProposal(proposals, detail, values.timeout);
    return usage("proposals list [--file <fileId>] | wait <proposalId> [--timeout <seconds>]");
  }

  const server = createSigmaDocMcpServer({
    confirmDestructiveTools: () => values.yes === true,
    warmProposalIndex: command === "mcp",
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
    if (command === "open" && argument && positionals.length === 2) {
      const result = await call(client, "read_local_document", { fileId: argument });
      return result.exitCode ? result : openLibraryDocument(argument, userDataDir);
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
      return await call(client, argument, parsed as Record<string, unknown>);
    }
    return usage("--help");
  } finally {
    await client.close();
    await server.close();
  }
}
