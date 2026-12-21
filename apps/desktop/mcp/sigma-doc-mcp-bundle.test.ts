import { mkdir, mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { build, type BuildOptions } from "esbuild";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  createSigmaDocAgentSession,
  executeSigmaDocAgentDraftTool,
  type SigmaDocAgentDraftToolName,
} from "@/lib/ai/sigma-doc-agent-tools";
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

const seededContent = (): SigmaDocument["content"] => [paragraph("p_target", "対象の段落")];

/**
 * AI が新しく書いた式の ID。新しく作るものの ID はアプリが付け、AI が書いた ID は使わない (MISS R29) ので、
 * 検査の文言は、アプリが付けた ID で式を指す。
 */
const APP_FORMULA_ID = /m_inline_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/;

/**
 * 更新ツールが書き換える表・図形・グラフ・問題を、描ける中身だけで置いた教材。入れるものの ID はアプリが付ける
 * (MISS R29)。下のテストは決まった ID を指すので、入れたあとでその ID に付け替える。
 */
function seedShapes(document: SigmaDocument): SigmaDocument {
  const session = createSigmaDocAgentSession({ document, selectedId: "p_target" });
  const seeds: Array<[string, SigmaDocAgentDraftToolName, Record<string, unknown>]> = [
    ["problem_seed", "draft_create_problem_content", { targetId: "p_target", prompt: [{ type: "paragraph", text: "問題" }] }],
    ["tbl_seed", "draft_insert_table", { targetId: "p_target", cells: [["a", "b"], ["1", "2"]] }],
    ["txt_seed", "draft_insert_shape", { targetId: "p_target", kind: "text", text: "注記", x: 60, y: 60 }],
    ["graph_seed", "draft_insert_graph", { targetId: "p_target", curves: [{ id: "c_seed", expr: "x" }] }],
    ["g3d_seed", "draft_insert_graph3d", { targetId: "p_target", preset: "blank" }],
  ];
  const created: Array<[appId: string, id: string]> = [];
  for (const [id, name, args] of seeds) {
    const result = executeSigmaDocAgentDraftTool(session, name, args);
    if (!result.ok) throw new Error(`${name}: ${result.message}`);
    created.push([result.changedIds[0]!, id]);
  }
  const seeded = created.reduce((json, [appId, id]) => json.replaceAll(appId, id), JSON.stringify(session.draftDocument));
  return JSON.parse(seeded) as SigmaDocument;
}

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

  async function start(
    content: SigmaDocument["content"],
    texPreamble?: string,
    seed?: (document: SigmaDocument) => SigmaDocument,
  ): Promise<void> {
    const document: SigmaDocument = {
      ...structuredClone(sampleDocument),
      metadata: { ...sampleDocument.metadata, ...(texPreamble ? { texPreamble } : {}) },
      content,
    };
    await store.initializeWorkspace({ initialDocument: seed ? seed(document) : document });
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
      expect(result.text, name).toMatch(APP_FORMULA_ID);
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

  // 前からある描けない式 (スタブの頃に AI が書いた式など) がすでに教材にある。
  const EXISTING = String.raw`x=1\tag{1}`;

  it("passes writes that keep an existing undrawable formula, and lists it", async () => {
    await start([paragraph("p_target", "対象の段落"), paragraphWithFormula("p_old", "m_old", EXISTING)]);

    // 関係ない段落への書き込みは通り、前からある描けない式は検査結果に載る。
    const unrelated = await insertFormula("x^2");
    expect(unrelated.isError, unrelated.text).toBe(false);
    expect(unrelated.validation?.ok).toBe(true);
    expect(unrelated.validation?.existingTexIssues?.join()).toContain("m_old");

    // その式がある段落の地の文を直しても、式を残しているだけなら拒否しない。
    const aroundIt = await rewriteParagraph("p_old", "直した文 ", "m_old", EXISTING);
    expect(aroundIt.isError, aroundIt.text).toBe(false);
    expect(aroundIt.validation?.existingTexIssues?.join()).toContain("m_old");

    // 同じ中身のまま ID だけが変わった式では拒否しない (式の数は増えていない)。
    const renamed = await callWrite("edit_text", { edit: { action: "replace_structure", blockId: "p_old", block: paragraphWithFormula("p_old", "m_renamed", EXISTING) } });
    expect(renamed.isError, renamed.text).toBe(false);

    // 前からある式を直す書き込みは、直した式が描ければ通る。別の描けない式に変えると拒否する。
    const fixed = await rewriteParagraph("p_old", "式 ", "m_old", String.raw`x=1 \quad \cdots\cdots ①`);
    expect(fixed.isError, fixed.text).toBe(false);
    expect(fixed.validation).toMatchObject({ ok: true });
    expect(fixed.validation?.existingTexIssues).toBeUndefined();
    const broken = await rewriteParagraph("p_old", "式 ", "m_old", String.raw`x=1\label{eq:1}`);
    expect(broken.isError, broken.text).toBe(true);
    expect(broken.text).toContain("\\\\label");
  }, 60_000);

  it("refuses a write that copies an existing undrawable formula into another paragraph", async () => {
    // Reviewer の再現 2: 前からある描けない式を insert_content で別の段落へ写すと、写しも「前からある式」に
    // 数えられて通っていた。
    await start([paragraph("p_target", "対象の段落"), paragraphWithFormula("p_old", "m_old", EXISTING)]);
    const copied = await insertFormula(EXISTING, "ai_m_copy");
    expect(copied.isError, copied.text).toBe(true);
    expect(copied.text).toMatch(APP_FORMULA_ID);
  }, 60_000);

  it("refuses an undrawable formula update_table writes into a table cell", async () => {
    // Reviewer の再現 1: insert_table は断るのに、update_table の cellPatches は検証も ok で通っていた。
    await start(seededContent(), undefined, seedShapes);
    const patch = (tex: string) => callWrite("update_table", { shapeId: "tbl_seed", cellPatches: [{ row: 0, col: 0, content: { tex } }] });
    const drawable = await patch("x^2");
    expect(drawable.isError, drawable.text).toBe(false);
    expect(drawable.validation).toMatchObject({ ok: true });
    const undrawable = await patch(EXISTING);
    expect(undrawable.isError, undrawable.text).toBe(true);
    expect(undrawable.text).toContain("\\\\tag");
  }, 60_000);

  it("refuses every write that newly puts an undrawable formula anywhere a formula sits", async () => {
    await start(seededContent(), undefined, seedShapes);
    // 公開している書き込みツール × 式の置き場所。どれも、描ける式なら通り、描けない式なら断られる。
    const rows: Array<[string, string, (tex: string) => Record<string, unknown>]> = [
      ["insert_content", "本文の段落", (tex) => ({
        targetId: "p_target",
        content: { format: "blocks", blocks: [{ type: "paragraph", id: "ai_p_1", runs: ["式 ", { type: "math", id: "ai_m_1", tex }] }] },
      })],
      ["insert_content", "本文の markdown", (tex) => ({ targetId: "p_target", content: { format: "markdown", markdown: `式 $${tex}$ を考える。` } })],
      ["edit_text", "段落の更新 (update)", (tex) => ({ edit: { action: "update", blockId: "p_target", runs: ["式 ", { type: "math", id: "ai_m_1", tex }] } })],
      ["edit_text", "段落の置き換え (replace_structure)", (tex) => ({
        edit: { action: "replace_structure", blockId: "p_target", block: { type: "paragraph", id: "p_target", children: [{ type: "mathInline", id: "ai_m_1", tex, display: "inline" }] } },
      })],
      ["edit_problem", "問題文 (create)", (tex) => ({
        edit: { action: "create", targetId: "p_target", prompt: [{ type: "paragraph", id: "ai_p_q", runs: ["問 ", { type: "math", id: "ai_m_q", tex }] }] },
      })],
      ["edit_problem", "解説 (update)", (tex) => ({
        edit: { action: "update", targetId: "problem_seed", solution: [{ type: "paragraph", id: "ai_p_s", runs: ["解 ", { type: "math", id: "ai_m_s", tex }] }] },
      })],
      ["edit_problem", "答えの式 (update answerTex)", (tex) => ({ edit: { action: "update", targetId: "problem_seed", answerTex: tex } })],
      ["insert_table", "表のセル", (tex) => ({ targetId: "p_target", kind: "plain", cells: [[{ tex }, "b"], ["1", "2"]] })],
      ["insert_table", "表のセル (runs)", (tex) => ({ targetId: "p_target", kind: "plain", cells: [[{ runs: ["式 ", { type: "math", tex }] }, "b"], ["1", "2"]] })],
      ["update_table", "表のセル (cellPatches)", (tex) => ({ shapeId: "tbl_seed", cellPatches: [{ row: 1, col: 1, content: { tex } }] })],
      ["update_table", "表のセル (cells)", (tex) => ({ shapeId: "tbl_seed", kind: "plain", cells: [[{ tex }, "b"], ["1", "2"]] })],
      ["insert_shape", "文字の図形 (tex)", (tex) => ({ targetId: "p_target", kind: "text", tex, x: 100, y: 100 })],
      ["insert_shape", "文字の図形 (markdown)", (tex) => ({ targetId: "p_target", kind: "text", markdown: `式 $${tex}$`, x: 100, y: 100 })],
      ["insert_shape", "吹き出し (tex)", (tex) => ({ targetId: "p_target", kind: "callout", tex, x: 100, y: 100, w: 160, h: 80 })],
      ["update_shape", "文字の図形 (tex)", (tex) => ({ shapeId: "txt_seed", tex })],
      ["insert_graph", "曲線の式のラベル", (tex) => ({ targetId: "p_target", curves: [{ id: "c_1", expr: "x", label: tex }], showFormulaLabels: true })],
      ["update_graph", "点のラベル", (tex) => ({ shapeId: "graph_seed", points: [{ id: "pt_1", x: "1", y: "1", label: tex }] })],
      ["insert_graph3d", "立体の注記", (tex) => ({
        targetId: "p_target", preset: "blank", annotations: [{ id: "note_1", kind: "label", position: { x: "0", y: "0", z: "0" }, labelTex: tex }],
      })],
      ["update_graph3d", "立体の注記", (tex) => ({
        shapeId: "g3d_seed", annotations: [{ id: "note_1", kind: "label", position: { x: "0", y: "0", z: "0" }, labelTex: tex }],
      })],
    ];
    const mismatches: string[] = [];
    for (const [tool, place, args] of rows) {
      const drawable = await callWrite(tool, args("x^2"));
      if (drawable.isError || drawable.validation?.ok !== true) mismatches.push(`${tool} / ${place}: 描ける式が通らない ${drawable.text.slice(0, 400)}`);
      const undrawable = await callWrite(tool, args(EXISTING));
      if (!undrawable.isError || !undrawable.text.includes("\\\\tag")) mismatches.push(`${tool} / ${place}: 描けない式が通る ${undrawable.text.slice(0, 400)}`);
    }
    expect(mismatches).toEqual([]);
  }, 180_000);

  it("accepts the material's own preamble macros, which the screen draws", async () => {
    await start([paragraph("p_target", "対象の段落")], PREAMBLE);
    const result = await insertFormula(PREAMBLE_TEX);
    expect(result.isError, result.text).toBe(false);
    expect(result.validation).toMatchObject({ ok: true });
    expect((await insertFormula(UNDRAWABLE_TEX["独自マクロ"]!)).isError).toBe(true);
  }, 60_000);
});
