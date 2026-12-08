import { mkdir, mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { build, type BuildOptions } from "esbuild";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { sampleDocument } from "@/lib/sample-document";
import type { SigmaDocument } from "@/types/sigma-doc";
import { DRAWABLE_TEX, PREAMBLE, PREAMBLE_TEX, UNDRAWABLE_TEX } from "../tests/helpers/math-tex-drawability";
import { LocalAiEditRunContextStore, SIGMA_STUDIO_RUN_CONTEXT_FILE_ENV } from "../electron/ai-edit-run-context";
import { LocalSigmaDocStore } from "../electron/local-sigma-doc-store";

/**
 * 配布版と同じ設定 (`scripts/build-electron.mjs`) で束ねた MCP サーバーを別プロセスで動かし、
 * AI が書いた数式の検査を確かめる。vitest の中で `createSigmaDocMcpServer` を呼ぶテストは、
 * vitest が解決した本物の MathLive を使う。そのため、束ねるときに MathLive を別物へ置き換えると
 * 配布版だけ検査が外れても、ほかのテストでは見えない (以前は空の検査を返すスタブに置き換えていて、
 * `\tag` も `\newcommand` も ok で通っていた)。
 */
const desktopRoot = path.resolve(__dirname, "..");
const PROVIDER = "claude";
const RUN_ID = "bundle_run";

let bundleDirectory: string;
let bundlePath: string;

beforeAll(async () => {
  // dist-electron と同じく apps/desktop の下に置き、external の依存を同じ node_modules から読ませる。
  const tmp = path.join(desktopRoot, "tmp");
  await mkdir(tmp, { recursive: true });
  bundleDirectory = await mkdtemp(path.join(tmp, "mcp-bundle-test-"));
  const { electronBuildOptions } = (await import(
    /* @vite-ignore */ pathToFileURL(path.join(desktopRoot, "scripts/build-electron.mjs")).href
  )) as { electronBuildOptions: () => BuildOptions & { entryPoints: Record<string, string> } };
  const options = electronBuildOptions();
  await build({
    ...options,
    entryPoints: { "sigma-doc-mcp-server": options.entryPoints["sigma-doc-mcp-server"]! },
    outdir: bundleDirectory,
    logLevel: "silent",
  });
  bundlePath = path.join(bundleDirectory, "sigma-doc-mcp-server.cjs");
}, 120_000);

afterAll(async () => {
  if (bundleDirectory) await rm(bundleDirectory, { recursive: true, force: true });
});

const paragraph = (id: string, text: string): SigmaDocument["content"][number] => ({
  id, type: "paragraph", children: [{ type: "text", text }],
});
const paragraphWithFormula = (id: string, mathId: string, tex: string): SigmaDocument["content"][number] => ({
  id, type: "paragraph",
  children: [{ type: "text", text: "式 " }, { type: "mathInline", id: mathId, tex, display: "inline" }],
});

interface ToolOutcome {
  isError: boolean;
  text: string;
  validation?: { ok: boolean; existingTexIssues?: string[] };
}

describe("the bundled MCP server checks AI-written TeX like the screen draws it", () => {
  let userData: string;
  let store: LocalSigmaDocStore;
  let client: Client;
  let fileId: string;

  async function start(content: SigmaDocument["content"], texPreamble?: string): Promise<void> {
    await store.initializeWorkspace({ initialDocument: {
      ...structuredClone(sampleDocument),
      metadata: { ...sampleDocument.metadata, ...(texPreamble ? { texPreamble } : {}) },
      content,
    } });
    fileId = (await store.listFiles())[0]!.fileId;
    const context = new LocalAiEditRunContextStore(userData, PROVIDER, { runId: RUN_ID });
    await context.write({
      version: 1, runId: RUN_ID, provider: PROVIDER, fileId, fileRevision: 1, createdAt: new Date().toISOString(),
      selectedId: "p_target", references: [], attachments: [], mentionedDocuments: [], roomId: "bundle_room", turnId: "bundle_turn",
    });
    // アプリ (electron/sigma-studio-mcp-launch.ts) と同じく、環境変数だけを渡して別プロセスで起動する。
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [bundlePath],
      cwd: bundleDirectory,
      env: {
        ...getDefaultEnvironment(),
        SIGMA_STUDIO_USER_DATA_DIR: userData,
        [SIGMA_STUDIO_RUN_CONTEXT_FILE_ENV]: context.getRunContextFilePath(),
        SIGMA_STUDIO_MCP_PROVIDER: PROVIDER,
      },
      stderr: "pipe",
    });
    client = new Client({ name: "bundle-test", version: "1" });
    await client.connect(transport);
  }

  beforeEach(async () => {
    userData = await mkdtemp(path.join(bundleDirectory, "user-data-"));
    store = new LocalSigmaDocStore(userData);
  });

  afterEach(async () => {
    await client?.close();
    await rm(userData, { recursive: true, force: true });
  });

  async function callWrite(name: string, args: Record<string, unknown>): Promise<ToolOutcome> {
    const result = await client.callTool({ name, arguments: { fileId, expectedRevision: 1, runId: RUN_ID, writeMode: "dryRun", ...args } });
    const content = result.structuredContent as { data?: { verification?: { validation?: ToolOutcome["validation"] } } } | undefined;
    return { isError: result.isError === true, text: JSON.stringify(result), validation: content?.data?.verification?.validation };
  }

  const insertFormula = (tex: string, mathId = "ai_m_1") => callWrite("insert_content", {
    targetId: "p_target",
    content: { format: "blocks", blocks: [{ type: "paragraph", id: "ai_p_1", runs: ["式 ", { type: "math", id: mathId, tex }, " を考える。"] }] },
  });

  const rewriteParagraph = (blockId: string, lead: string, mathId: string, tex: string) => callWrite("edit_text", {
    edit: { action: "update", blockId, runs: [lead, { type: "math", id: mathId, tex }] },
  });

  it("refuses formulas the screen cannot draw and accepts ordinary ones", async () => {
    await start([paragraph("p_target", "対象の段落")]);
    for (const [name, tex] of Object.entries(UNDRAWABLE_TEX)) {
      const result = await insertFormula(tex);
      expect(result.isError, `${name}: ${result.text}`).toBe(true);
      expect(result.text, name).toContain("ai_m_1");
    }
    for (const tex of DRAWABLE_TEX) {
      const result = await insertFormula(tex);
      expect(result.isError, `${tex}: ${result.text}`).toBe(false);
      expect(result.validation, tex).toMatchObject({ ok: true });
    }
  }, 60_000);

  it("reports undrawable TeX already saved in a material", async () => {
    await start([paragraphWithFormula("p_target", "m_saved", String.raw`x=1\tag{1}`)]);
    const result = await client.callTool({ name: "validate_local_document", arguments: { fileId } });
    // 問題が見つかると、ツールは失敗として返し、見つけたものを error.details に入れる。
    const payload = result.structuredContent as { ok: boolean; error?: { details?: { issues?: string[] } } };
    expect(payload.ok, JSON.stringify(payload)).toBe(false);
    const issues = payload.error?.details?.issues ?? [];
    expect(issues).toHaveLength(1);
    expect(issues[0]).toContain("m_saved");
    expect(issues[0]).toContain("\\tag");
  }, 60_000);

  it("refuses only the formulas a write adds or changes, not ones already in the material", async () => {
    // スタブの頃に AI が書いた式のように、描けない式がすでに教材にある。
    const existing = String.raw`x=1\tag{1}`;
    await start([paragraph("p_target", "対象の段落"), paragraphWithFormula("p_old", "m_old", existing)]);

    // 関係ない段落への書き込みは通り、前からある描けない式は検査結果に載る。
    const unrelated = await insertFormula("x^2");
    expect(unrelated.isError, unrelated.text).toBe(false);
    expect(unrelated.validation?.ok).toBe(true);
    expect(unrelated.validation?.existingTexIssues?.join()).toContain("m_old");

    // その式がある段落の地の文を直しても、式に触れていなければ拒否しない。
    const aroundIt = await rewriteParagraph("p_old", "直した文 ", "m_old", existing);
    expect(aroundIt.isError, aroundIt.text).toBe(false);

    // 同じ中身のまま ID だけが違う式では拒否しない。
    const sameContent = await insertFormula(existing, "ai_m_copy");
    expect(sameContent.isError, sameContent.text).toBe(false);

    // 前からある式を直す書き込みは、直した式が描ければ通る。別の描けない式に変えると拒否する。
    const fixed = await rewriteParagraph("p_old", "式 ", "m_old", String.raw`x=1 \quad \cdots\cdots ①`);
    expect(fixed.isError, fixed.text).toBe(false);
    expect(fixed.validation).toMatchObject({ ok: true });
    expect(fixed.validation?.existingTexIssues).toBeUndefined();
    const broken = await rewriteParagraph("p_old", "式 ", "m_old", String.raw`x=1\label{eq:1}`);
    expect(broken.isError, broken.text).toBe(true);
    expect(broken.text).toContain("\\\\label");
  }, 60_000);

  it("accepts the material's own preamble macros, which the screen draws", async () => {
    await start([paragraph("p_target", "対象の段落")], PREAMBLE);
    const result = await insertFormula(PREAMBLE_TEX);
    expect(result.isError, result.text).toBe(false);
    expect(result.validation).toMatchObject({ ok: true });
    expect((await insertFormula(UNDRAWABLE_TEX["独自マクロ"]!)).isError).toBe(true);
  }, 60_000);
});
