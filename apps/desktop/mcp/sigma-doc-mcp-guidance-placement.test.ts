import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { buildMcpEditPrompt } from "@/lib/ai/mcp-edit-prompt";
import { createSigmaDocAgentSession, executeSigmaDocAgentDraftTool, type SigmaDocAgentSession } from "@/lib/ai/sigma-doc-agent-tools";
import { normalizeOverlaySnapshot, type OverlayPoint, type OverlayShape, type SigmaDocument } from "@/features/document";
import { getCalloutGeometry } from "@/features/drawing/callout-geometry";
import { updateShapePoint } from "@/features/drawing/point-edit";
import { getShapeBounds } from "@/features/drawing/shape-bounds";
import { SVG_IDENTITY, svgPrimitiveToShapes } from "@/features/drawing/svg-to-shapes";
import { collectOverlayShapeOutline } from "@/lib/document-tree";
import { sampleDocument } from "@/lib/sample-document";
import { LocalAiEditRunContextStore } from "../electron/ai-edit-run-context";
import { LocalMcpEditProposalStore } from "../electron/local-sigma-doc-proposal-store";
import { LocalSigmaDocStore } from "../electron/local-sigma-doc-store";
import { createSigmaDocMcpServer, SIGMA_DOC_MCP_SERVER_INSTRUCTIONS } from "./sigma-doc-mcp-server-core";

type InputSchema = { properties?: Record<string, { description?: string }>; required?: string[] };
const schemaOf = (tool: Tool) => tool.inputSchema as InputSchema;

/** ツールの説明と、入力スキーマの中のすべての説明文 (enum や const の値は含めない)。 */
function descriptionTextOf(tool: Tool): string {
  const texts = [tool.description ?? ""];
  const walk = (node: unknown) => {
    if (Array.isArray(node)) node.forEach(walk);
    else if (node && typeof node === "object") {
      for (const [key, value] of Object.entries(node)) {
        if (key === "description" && typeof value === "string") texts.push(value);
        else walk(value);
      }
    }
  };
  walk(tool.inputSchema);
  return texts.join("\n");
}

/** 挿入ツールと、同じ図形を後から直す更新ツールの組。 */
function insertUpdatePairs(tools: Tool[]): Array<[Tool, Tool]> {
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  const pairs: Array<[Tool, Tool]> = [];
  for (const tool of tools) {
    const update = tool.name.startsWith("insert_") ? byName.get(`update_${tool.name.slice("insert_".length)}`) : undefined;
    if (update) pairs.push([tool, update]);
  }
  const visualInsert = byName.get("visual_insert_shape");
  const visualReplace = byName.get("visual_replace_shape");
  if (visualInsert && visualReplace) pairs.push([visualInsert, visualReplace]);
  return pairs;
}

// ID の引数の説明は ID の扱いと一緒に書き直すので、ここでは比べない。
const ID_ARGUMENT = /^id$|Id$|Ids$/;
// 座標の基準 (ページ左上を基準にした絶対座標か、吹き出し本文の左上を原点とするか)。
// 挿入側と更新側で同じ引数なら、同じ基準を書く。
const COORDINATE_FRAMES = ["ページ左上基準", "絶対", "原点"];
// 挿入ツールにだけ書くと、更新ツールだけを読んだモデルに届かない約束ごと (式の書き方・座標系・角度の単位)。
const SHARED_CONVENTIONS = ["評価用の式", "zUp", "ラジアン"];

/** プロンプトやツール説明に書いた JS 風の呼び出し例 ({a:1,b,c:'x'}) を読む。値の無いキーは文脈から補う値。 */
const SHORTHAND = Symbol("shorthand");
type Literal = string | number | boolean | null | typeof SHORTHAND | Literal[] | { [key: string]: Literal };
function parseLiteral(source: string, start: number): { value: Literal; end: number } {
  let index = start;
  const skip = () => { while (/\s/u.test(source[index] ?? "")) index += 1; };
  const fail = (what: string): never => { throw new Error(`${what} at ${index}: ${source.slice(start, index + 20)}`); };
  const identifier = () => {
    const match = /^[A-Za-z_$][\w$]*/u.exec(source.slice(index));
    if (!match) fail("expected an identifier");
    index += match![0].length;
    return match![0];
  };
  const string = () => {
    const quote = source[index];
    index += 1;
    let out = "";
    while (source[index] !== quote) {
      if (index >= source.length) fail("unterminated string");
      if (source[index] === "\\") {
        const next = source[index + 1];
        out += next === "n" ? "\n" : next === "t" ? "\t" : next;
        index += 2;
      } else {
        out += source[index];
        index += 1;
      }
    }
    index += 1;
    return out;
  };
  const value = (): Literal => {
    skip();
    const char = source[index];
    if (char === "{") {
      index += 1;
      const object: Record<string, Literal> = {};
      for (;;) {
        skip();
        if (source[index] === "}") { index += 1; return object; }
        const key = source[index] === '"' || source[index] === "'" ? string() : identifier();
        skip();
        if (source[index] === ":") {
          index += 1;
          object[key] = value();
        } else {
          object[key] = SHORTHAND;
        }
        skip();
        if (source[index] === ",") index += 1;
        else if (source[index] !== "}") fail("expected , or }");
      }
    }
    if (char === "[") {
      index += 1;
      const array: Literal[] = [];
      for (;;) {
        skip();
        if (source[index] === "]") { index += 1; return array; }
        array.push(value());
        skip();
        if (source[index] === ",") index += 1;
        else if (source[index] !== "]") fail("expected , or ]");
      }
    }
    if (char === '"' || char === "'") return string();
    const number = /^-?\d+(?:\.\d+)?/u.exec(source.slice(index));
    if (number) { index += number[0].length; return Number(number[0]); }
    const word = identifier();
    if (word === "true" || word === "false") return word === "true";
    if (word === "null") return null;
    return fail(`unexpected ${word}`);
  };
  const parsed = value();
  return { value: parsed, end: index };
}

/** `tool_name({...})` の形の呼び出し例をすべて拾う。 */
function callExamples(text: string, toolNames: Set<string>): Array<{ tool: string; args: Record<string, Literal>; source: string }> {
  const examples = [];
  for (const match of text.matchAll(/\b([a-z][a-z0-9_]*)\(\{/gu)) {
    if (!toolNames.has(match[1]!)) continue;
    const open = match.index! + match[1]!.length + 1;
    const { value, end } = parseLiteral(text, open);
    examples.push({ tool: match[1]!, args: value as Record<string, Literal>, source: text.slice(match.index!, end + 1) });
  }
  return examples;
}

// 呼び出し例の値の無いキーは、モデルが文脈 (プロンプト・直前の読み取り) から補う値。
function contextValues(fileId: string, runId: string): Record<string, unknown> {
  return { fileId, runId, expectedRevision: 1, targetId: "p_1", blockId: "p_1", blockIds: ["p_2"] };
}

function fillShorthand(value: Literal, context: Record<string, unknown>, key = ""): unknown {
  if (value === SHORTHAND) {
    if (!(key in context)) throw new Error(`no context value for shorthand ${key}`);
    return context[key];
  }
  if (Array.isArray(value)) return value.map((item) => fillShorthand(item, context));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, fillShorthand(item, context, name)]));
  }
  return value;
}

function hasShorthandOutsideContext(value: Literal, context: Record<string, unknown>, key = ""): boolean {
  if (value === SHORTHAND) return !(key in context);
  if (Array.isArray(value)) return value.some((item) => hasShorthandOutsideContext(item, context));
  if (value && typeof value === "object") return Object.entries(value).some(([name, item]) => hasShorthandOutsideContext(item, context, name));
  return false;
}

/**
 * ツール説明の例が指す教材。例の "..." はモデルが直前の読み取りから補う教材ID・ワークスペースIDで、
 * ほかのID (p_1・problem_1・s1〜s3) と expectedRevision:3 は例のまま通るよう、その対象を持ち revision 3 まで
 * 保存した文書にする。
 */
/**
 * Inserts a shape under `p_1` as the AI does, then gives it `id`. The app names what the AI inserts and
 * does not use an id the AI writes (MISS R29); the examples and checks here point at fixed ids.
 */
function insertShapeAs(session: SigmaDocAgentSession, id: string, args: Record<string, unknown>): void {
  const inserted = executeSigmaDocAgentDraftTool(session, "draft_insert_shape", { targetId: "p_1", ...args });
  if (!inserted.ok) throw new Error(inserted.message);
  const created = inserted.changedIds.at(-1)!;
  const pageLayout = session.draftDocument.pageLayout!;
  const snapshot = pageLayout.overlay!.overlaySnapshot!;
  session.draftDocument = {
    ...session.draftDocument,
    pageLayout: {
      ...pageLayout,
      overlay: { ...pageLayout.overlay!, overlaySnapshot: { ...snapshot, shapes: snapshot.shapes.map((shape) => (shape.id === created ? { ...shape, id } : shape)) } },
    },
  };
}

async function seedDescriptionExamples(userDataDir: string): Promise<Record<string, string>> {
  const store = new LocalSigmaDocStore(userDataDir);
  await store.initializeWorkspace({ initialDocument: {
    ...structuredClone(sampleDocument),
    content: [
      { id: "p_1", type: "paragraph", children: [{ type: "text", text: "方程式 " }, { type: "mathInline", id: "p_1_math", display: "inline", tex: "x^2-4=0" }] },
      {
        id: "problem_1", type: "problem", tags: [], lead: [], solution: [], hints: [],
        prompt: [{ id: "problem_1_prompt", type: "paragraph", children: [{ type: "text", text: "増減を調べよ。" }] }],
      },
    ],
  } as SigmaDocument });
  const [file] = await store.listFiles();
  let revision = file!.revision;
  for (const ids of [["s1", "s2"], ["s3"]]) {
    const session = createSigmaDocAgentSession({ document: (await store.loadDocument(file!.fileId))!, selectedId: "p_1" });
    for (const id of ids) {
      insertShapeAs(session, id, { kind: "rectangle", start: { x: Number(id.slice(1)) * 100, y: 200 }, end: { x: Number(id.slice(1)) * 100 + 60, y: 240 } });
    }
    const saved = await store.saveDocument(file!.fileId, session.draftDocument, { expectedRevision: revision });
    if (!saved.ok) throw new Error(saved.error);
    revision = saved.metadata!.revision;
  }
  if (revision !== 3) throw new Error(`examples document is at revision ${revision}`);
  return { fileId: file!.fileId, workspaceId: file!.workspaceId };
}

/** 例の "..." を、キーの名前に合う値で埋める。 */
function fillPlaceholders(value: unknown, ids: Record<string, string>, key = ""): unknown {
  if (value === "...") {
    if (!(key in ids)) throw new Error(`no value for the placeholder ${key}`);
    return ids[key];
  }
  if (Array.isArray(value)) return value.map((item) => fillPlaceholders(item, ids));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, fillPlaceholders(item, ids, name)]));
  }
  return value;
}

/**
 * AIへの指示の置き場所 (docs/mcp-local-app.md「AIへの指示の置き場所」)。
 * server instructions は素性だけ、ツール固有の使い方はそのツールの説明、
 * ツールをまたぐ方針はアプリのプロンプトに1回だけ置く。
 */
describe("MCP guidance placement", () => {
  let userDataDir: string;
  let client: Client;
  let tools: Tool[];
  let instructions: string;
  let exampleIds: Record<string, string>;

  beforeAll(async () => {
    userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "sigma-mcp-guidance-"));
    vi.stubEnv("SIGMA_STUDIO_USER_DATA_DIR", userDataDir);
    exampleIds = await seedDescriptionExamples(userDataDir);
    const server = createSigmaDocMcpServer();
    const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    client = new Client({ name: "guidance-placement", version: "0" });
    await client.connect(clientTransport);
    tools = (await client.listTools()).tools;
    instructions = client.getInstructions() ?? "";
  });

  afterAll(async () => {
    await client.close();
    vi.unstubAllEnvs();
    await fs.rm(userDataDir, { recursive: true, force: true });
  });

  const descriptionOf = (name: string) => tools.find((tool) => tool.name === name)?.description ?? "";

  it("keeps the server instructions to the server's identity", () => {
    expect(instructions).toBe(SIGMA_DOC_MCP_SERVER_INSTRUCTIONS);
    // Claude Code は先頭約4,000字だけを載せ、Codex は各ツールの説明の前に毎回付ける。
    expect(instructions.length).toBeLessThan(300);
    expect(instructions).toContain("SigmaDoc JSONが正本");
    for (const rule of ["insert_svg_image", "expectedRevision", "REVISION_MISMATCH", "targetId", "verification", "overlay図形", "insert_shape"]) {
      expect(instructions).not.toContain(rule);
    }
  });

  it("keeps tool-specific usage in the tool descriptions", () => {
    const svg = descriptionOf("insert_svg_image");
    for (const phrase of [
      "xmlnsと正のviewBox", "表示属性(fill/stroke等)", "class", "pattern・filter", "TeXは解釈されない",
      "白黒基調・透明背景", "w:hの比はviewBoxに合わせます", "本文は回り込みません",
      "verification.previewのPNGを必ず実見", "update_svg_image", "update_shapeのx/y/w/h", "render_block_contextまたはrender_page",
      // 部品ごとに編集したい図もSVGで描き、「図形に変換」で分解する。分解される書き方の要点もここが持つ。
      "部品ごとに編集したい図もこのツールで描き", "convert_svg_imageで線・図形・文字・数式に分解", "曲線はM…Q…を1本ずつ",
      "円弧はQで近似", "線のstrokeと同じ色の標準marker(三角・V字・丸)", "stroke-widthは0.75/1.25/2/3/5", "部品はupdate_svg_imageでは直せないのでupdate_shape",
    ]) {
      expect(svg).toContain(phrase);
    }
    expect(svg).not.toContain("部品ごとに個別編集する図形だけinsert_shape");
    const shape = descriptionOf("insert_shape");
    expect(shape).toContain("部品ごとに編集したい場合もinsert_svg_image(SVG1枚)で描いてください");
    expect(shape).not.toContain("部品ごとに個別編集する図形、");
    expect(shape).toContain("polylineで近似しないでください");
    expect(shape).toContain("wがテキストの折り返し幅");
    expect(shape).toContain("高さは内容から導出されるのでhは指定できません");
    expect(descriptionOf("update_page_layout")).toContain("用紙方向・本文領域・余白");
    expect(descriptionOf("update_table")).toContain("cellPatches");
    // 吹き出しを1つのオブジェクトとして扱う規則と、点ラベルの向きの注意はツールの説明が持つ。
    expect(shape).toContain("別のtext shapeを重ねたりグループ化したりしません");
    expect(descriptionOf("insert_graph")).toContain("曲線が通る側や軸に重なる向きは避けて");
    // visual edit session の手順と合格条件は各ツールの説明が持つ (プロンプトは使う場面と順番だけ)。
    expect(descriptionOf("begin_visual_edit_session")).toContain("修正するたびにrender/inspect/reviewをやり直し");
    // 図形ガイドから移した規則。輪郭をなぞらず、図の作り方を言葉にしてから部品を決める。
    expect(descriptionOf("begin_visual_edit_session")).toContain("輪郭をトレースせず");
    expect(descriptionOf("render_visual_edit_session")).toContain("ページコンテキスト");
    expect(descriptionOf("review_visual_edit_session")).toContain("再度render/inspect/reviewしてください");
    expect(descriptionOf("propose_visual_edit_session")).toContain("render・inspect・reviewに合格していなければ拒否");
  });

  it("does not show ChatGPT-only notes or unpublished tool names in tool metadata", () => {
    // ChatGPTでpreviewFileをview_imageで開く案内は、Codexの毎ターンのプロンプト (chatgptVisualPreview) と
    // get_attached_media の結果のmessageが持つ。内部実装の名前はツールとして公開されない。
    const metadata = JSON.stringify(tools);
    for (const phrase of ["ChatGPTでは", "insert_body_content", "hasAppContext:false", "Graph2DSpec"]) {
      expect(metadata).not.toContain(phrase);
    }
  });

  it("describes an argument an update tool shares with its insert tool on both sides, in the same frame", () => {
    const pairs = insertUpdatePairs(tools);
    expect(pairs.map(([insert, update]) => `${insert.name}/${update.name}`)).toEqual(expect.arrayContaining([
      "insert_shape/update_shape", "insert_table/update_table", "insert_graph/update_graph",
      "insert_graph3d/update_graph3d", "insert_svg_image/update_svg_image", "visual_insert_shape/visual_replace_shape",
    ]));
    const problems: string[] = [];
    for (const [insert, update] of pairs) {
      const insertProperties = schemaOf(insert).properties ?? {};
      const updateProperties = schemaOf(update).properties ?? {};
      for (const name of Object.keys(insertProperties)) {
        if (!(name in updateProperties) || ID_ARGUMENT.test(name)) continue;
        const inserted = insertProperties[name]?.description ?? "";
        const updated = updateProperties[name]?.description ?? "";
        if (inserted && !updated) {
          problems.push(`${update.name}.${name} has no description (${insert.name}: ${inserted.slice(0, 40)})`);
          continue;
        }
        for (const frame of COORDINATE_FRAMES) {
          if (inserted.includes(frame) !== updated.includes(frame)) {
            problems.push(`${insert.name}.${name} and ${update.name}.${name} disagree on "${frame}"`);
          }
        }
      }
      const insertText = descriptionTextOf(insert);
      const updateText = descriptionTextOf(update);
      for (const convention of SHARED_CONVENTIONS) {
        if (insertText.includes(convention) && !updateText.includes(convention)) {
          problems.push(`${update.name} does not say "${convention}" (${insert.name} does)`);
        }
      }
    }
    expect(problems).toEqual([]);
  });

  it("warns in the description wherever a tool discards what the user did", () => {
    for (const [tool, phrase] of [
      // どの更新でもグラフのラベルを消して作り直す。手で動かした位置は戻る。
      ["update_graph", "手で動かしたラベルの位置は自動配置に戻ります"],
      // cells/rows/columns を渡すと全セルを作り直す。セルごとの塗り・揃えは渡した内容になる。
      ["update_table", "セルごとに付けた塗り・揃えなどは渡した内容に置き換わります"],
      // text 図形の文字を変えると高さを導出し直す。
      ["update_shape", "高さも同じ操作で導出し直します"],
      // 配列を渡すと丸ごと置き換わる (追加ではない)。
      ["update_graph3d", "丸ごと置き換わり"],
      // replace_structure はブロック全体を置き換える。
      ["edit_text", "it is not a patch"],
    ] as const) {
      expect(descriptionOf(tool), tool).toContain(phrase);
    }
  });

  it("writes examples in tool descriptions that the tools run", async () => {
    const checked: string[] = [];
    for (const tool of tools) {
      const description = tool.description ?? "";
      for (const match of description.matchAll(/(?:例: |または )(?=\{)/gu)) {
        const { value } = parseLiteral(description, match.index! + match[0].length);
        const properties = schemaOf(tool).properties ?? {};
        const result = await client.callTool({
          name: tool.name,
          arguments: {
            ...(fillPlaceholders(value, exampleIds) as Record<string, unknown>),
            ...("writeMode" in properties ? { writeMode: "dryRun" } : {}),
          },
        });
        expect(result.structuredContent, `${tool.name}: ${JSON.stringify(value)}\n${JSON.stringify(result.content).slice(0, 400)}`)
          .toMatchObject({ ok: true });
        checked.push(tool.name);
      }
    }
    expect(checked).toEqual(expect.arrayContaining(["insert_table", "align_shapes", "get_block"]));
  });

  it("does not repeat tool-specific usage in the first-turn app prompt", () => {
    const prompt = buildMcpEditPrompt({
      locale: "ja", provider: "claude", instruction: "図を入れて", fileId: "file_1", runId: "run_1",
    });
    for (const phrase of [
      "w:hの比はviewBox", "本文は回り込", "xmlnsと正のviewBox", "hは指定できません", "ページ設定ツール方針", "cellPatches",
      "Sigma Studio のローカル教材を読み書きするMCPサーバー",
      // insert_shape の引数、insert_table・insert_graph・insert_content・visual edit session の説明が持つもの。
      "画面上の時計回り", "polylineで近似するとinspectionで不合格", "一般形", "labelPlacement",
      "見て直すループ", "Markdownは段落・見出し", "spec.kind",
    ]) {
      expect(prompt).not.toContain(phrase);
    }
  });
});

/**
 * プロンプトの呼び出し例は、モデルがそのままなぞる。値の無いキー (fileId など) だけを文脈の値で補って
 * 実際のツールへ dry run で渡し、受理されることを確かめる。引数名を並べただけの形 (値の無いキーが
 * 文脈の値以外にもある) は、名前が入力スキーマにあることと、必須の引数がそろっていることを確かめる。
 */
describe.each([
  { locale: "ja" as const, instruction: "二次関数のグラフを入れて", firstParagraph: "これは変更前の文です。" },
  { locale: "en" as const, instruction: "Insert a graph of the quadratic function", firstParagraph: "An old text here." },
])("call examples in the $locale first-turn prompt", ({ locale, instruction, firstParagraph }) => {
  const runId = "examples_run";
  let userDataDir: string;
  let client: Client;
  let tools: Tool[];
  let fileId: string;

  beforeAll(async () => {
    userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "sigma-mcp-prompt-examples-"));
    for (const key of ["SIGMA_STUDIO_DATA_DIR", "SIGMA_STUDIO_RENDER_BRIDGE_FILE", "SIGMA_STUDIO_RUN_CONTEXT_FILE"]) vi.stubEnv(key, undefined);
    vi.stubEnv("SIGMA_STUDIO_USER_DATA_DIR", userDataDir);
    vi.stubEnv("SIGMA_STUDIO_MCP_PROVIDER", "sigma");
    const store = new LocalSigmaDocStore(userDataDir);
    await store.initializeWorkspace({ initialDocument: {
      ...structuredClone(sampleDocument),
      content: [
        { id: "p_1", type: "paragraph", children: [{ type: "text", text: firstParagraph }] },
        { id: "p_2", type: "paragraph", children: [{ type: "text", text: "2つ目の段落" }] },
      ],
    } as SigmaDocument });
    fileId = (await store.listFiles())[0]!.fileId;
    const context = new LocalAiEditRunContextStore(userDataDir, "sigma", { runId });
    await context.write({ version: 1, runId, provider: "sigma", fileId, fileRevision: 1, createdAt: new Date().toISOString(),
      selectedId: "p_1", references: [], attachments: [], mentionedDocuments: [] });
    vi.stubEnv("SIGMA_STUDIO_RUN_CONTEXT_FILE", context.getRunContextFilePath());
    const server = createSigmaDocMcpServer();
    const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    client = new Client({ name: "prompt-examples", version: "0" });
    await client.connect(clientTransport);
    tools = (await client.listTools()).tools;
  });

  afterAll(async () => {
    await client.close();
    vi.unstubAllEnvs();
    await fs.rm(userDataDir, { recursive: true, force: true });
  });

  it("are accepted by the tools they call", async () => {
    // グラフの話題のときだけ付く例 (editGraphExamples) も含める。
    const prompt = buildMcpEditPrompt({ locale, provider: "sigma", instruction, fileId: "file_1", runId: "run_1" });
    const byName = new Map(tools.map((tool) => [tool.name, tool]));
    const examples = callExamples(prompt, new Set(byName.keys()));
    expect(examples.map((example) => example.tool)).toEqual(expect.arrayContaining([
      "insert_content", "edit_text", "edit_problem", "organize_blocks", "insert_graph",
    ]));
    const context = contextValues(fileId, runId);
    for (const example of examples) {
      const schema = schemaOf(byName.get(example.tool)!);
      const names = Object.keys(example.args);
      expect(names.filter((name) => !(name in (schema.properties ?? {}))), example.source).toEqual([]);
      expect((schema.required ?? []).filter((name) => !names.includes(name)), example.source).toEqual([]);
      if (hasShorthandOutsideContext(example.args, context)) continue;
      const result = await client.callTool({
        name: example.tool,
        arguments: { ...(fillShorthand(example.args, context) as Record<string, unknown>), writeMode: "dryRun" },
      });
      expect(result.structuredContent, `${example.source}\n${JSON.stringify(result.content)}`).toMatchObject({ ok: true });
    }
  });
});

type Point = { x: number; y: number };
const pointOf = (shape: OverlayShape, local: OverlayPoint): Point => ({ x: shape.x + local.x, y: shape.y + local.y });
const boundsTopLeft = (shape: OverlayShape): Point => {
  const { x, y } = getShapeBounds(shape);
  return { x, y };
};
const calloutBodyTopLeft = (shape: OverlayShape): Point => {
  if (shape.type !== "callout") throw new Error(`${shape.id} is not a callout`);
  const { body } = getCalloutGeometry(shape);
  return pointOf(shape, { x: body.left, y: body.top });
};
/** 線の先頭点、矢印の始点 (ページ座標)。 */
const startOf = (shape: OverlayShape): Point => {
  if (shape.type === "line") return pointOf(shape, shape.props.points[0]!);
  if (shape.type === "arrow") return pointOf(shape, shape.props.start);
  throw new Error(`${shape.id} is not a line or an arrow`);
};
const arrowEnd = (shape: OverlayShape): Point => {
  if (shape.type !== "arrow") throw new Error(`${shape.id} is not an arrow`);
  return pointOf(shape, shape.props.end);
};
const linePoints = (shape: OverlayShape): Point[] => {
  if (shape.type !== "line") throw new Error(`${shape.id} is not a line`);
  return shape.props.points.map((point) => pointOf(shape, point));
};

/**
 * update_shape の x の説明が、図形の種類ごとに「x/y はどの点か」と言っていること。
 * 測り方を並べ、実際に update_shape を適用した教材でその点が x/y に来るかを確かめる。
 */
const UPDATE_SHAPE_XY_POINTS: Array<{ says: string; shapeIds: string[]; point: (shape: OverlayShape) => Point }> = [
  { says: "四角形などの図形・画像・text・calloutは左上", shapeIds: ["xy_rect", "xy_text"], point: boundsTopLeft },
  // 吹き出しの外接枠はしっぽを含むので、本文の枠の左上を測る。
  { says: "四角形などの図形・画像・text・calloutは左上", shapeIds: ["xy_callout"], point: calloutBodyTopLeft },
  { says: "circle/arc/sectorは円全体の外接枠の左上", shapeIds: ["xy_arc"], point: boundsTopLeft },
  { says: "insert_shapeで作った線は先頭点", shapeIds: ["xy_line"], point: startOf },
  { says: "矢印は始点", shapeIds: ["xy_arrow"], point: startOf },
];

/**
 * x/y が何の位置かは図形の種類で違う。線と矢印は外接枠の左上ではなく、点の位置の起点が x/y に来る。
 * 説明の言う点を、実際に update_shape・insert_shape を適用した教材で測る。
 */
describe("x/y of update_shape and insert_shape", () => {
  const to = { x: 200, y: 300 };
  let userDataDir: string;
  let client: Client;
  let tools: Tool[];
  let fileId: string;
  let revision: number;
  let proposals: LocalMcpEditProposalStore;
  let stored: SigmaDocument;
  let saved: Map<string, OverlayShape>;

  beforeAll(async () => {
    userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "sigma-mcp-shape-xy-"));
    vi.stubEnv("SIGMA_STUDIO_USER_DATA_DIR", userDataDir);
    const store = new LocalSigmaDocStore(userDataDir);
    await store.initializeWorkspace({ initialDocument: {
      ...structuredClone(sampleDocument),
      content: [{ id: "p_1", type: "paragraph", children: [{ type: "text", text: "図の説明" }] }],
    } as SigmaDocument });
    const [file] = await store.listFiles();
    fileId = file!.fileId;
    const session = createSigmaDocAgentSession({ document: (await store.loadDocument(fileId))!, selectedId: "p_1" });
    for (const { id, ...args } of [
      { id: "xy_rect", kind: "rectangle", start: { x: 40, y: 60 }, end: { x: 120, y: 110 } },
      { id: "xy_text", kind: "text", x: 40, y: 140, text: "注記" },
      { id: "xy_callout", kind: "callout", x: 160, y: 60, text: "ここ" },
      { id: "xy_arc", kind: "arc", x: 300, y: 60, r: 30, startAngle: 0, endAngle: 1.5 },
      // 先頭点から左上へ向かう折れ線と、左上へ向かう矢印。
      { id: "xy_line", kind: "polyline", points: [{ x: 150, y: 400 }, { x: 100, y: 370 }, { x: 190, y: 340 }] },
      { id: "xy_arrow", kind: "arrow", start: { x: 320, y: 420 }, end: { x: 200, y: 380 } },
    ]) {
      insertShapeAs(session, id, args);
    }
    const document = structuredClone(session.draftDocument);
    const snapshot = normalizeOverlaySnapshot(document.pageLayout?.overlay?.overlaySnapshot);
    // SVGから変換した線 (起点は点の外接枠の左上) と、始点を手で動かした矢印 (起点は元の始点のまま)。
    const svgLine = svgPrimitiveToShapes("polyline", { points: "240,460 150,400 190,410", fill: "none", stroke: "black" }, SVG_IDENTITY, () => "xy_svg_line")![0]!;
    const arrow = snapshot.shapes.find((shape) => shape.id === "xy_arrow")!;
    const dragged = { ...updateShapePoint(arrow, { type: "arrow", endpoint: "start" }, { x: 330, y: 440 }), id: "xy_dragged_arrow" };
    document.pageLayout!.overlay!.overlaySnapshot = { ...snapshot, shapes: [...snapshot.shapes, svgLine, dragged] };
    const result = await store.saveDocument(fileId, document, { expectedRevision: file!.revision });
    if (!result.ok) throw new Error(result.error);
    revision = result.metadata!.revision;
    stored = (await store.loadDocument(fileId))!;
    saved = new Map(normalizeOverlaySnapshot(stored.pageLayout?.overlay?.overlaySnapshot).shapes.map((shape) => [shape.id, shape]));
    proposals = new LocalMcpEditProposalStore(userDataDir);
    const server = createSigmaDocMcpServer();
    const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    client = new Client({ name: "shape-xy", version: "0" });
    await client.connect(clientTransport);
    tools = (await client.listTools()).tools;
  });

  afterAll(async () => {
    await client.close();
    vi.unstubAllEnvs();
    await fs.rm(userDataDir, { recursive: true, force: true });
  });

  const argumentDescription = (tool: string, name: string) =>
    schemaOf(tools.find((item) => item.name === tool)!).properties?.[name]?.description ?? "";

  /** ツールを承認待ちの提案として適用し、承認したときの教材を返す。 */
  async function applied(name: string, args: Record<string, unknown>): Promise<SigmaDocument> {
    const before = new Set((await proposals.listProposals({ status: "pending" })).map((item) => item.proposalId));
    const result = await client.callTool({ name, arguments: { fileId, expectedRevision: revision, ...args } });
    expect(result.structuredContent, JSON.stringify(result.content).slice(0, 400)).toMatchObject({ ok: true });
    const created = (await proposals.listProposals({ status: "pending" })).filter((item) => !before.has(item.proposalId));
    expect(created).toHaveLength(1);
    return (await proposals.loadProposal(created[0]!.proposalId))!.nextDocument;
  }
  const shapeIn = (document: SigmaDocument, id: string) =>
    normalizeOverlaySnapshot(document.pageLayout?.overlay?.overlaySnapshot).shapes.find((shape) => shape.id === id)!;

  it("update_shape puts the point its description names at x/y, and moves the whole shape with it", async () => {
    const description = argumentDescription("update_shape", "x");
    for (const { says, shapeIds, point } of UPDATE_SHAPE_XY_POINTS) {
      expect(description).toContain(says);
      for (const id of shapeIds) {
        const next = await applied("update_shape", { shapeId: id, ...to });
        const before = saved.get(id)!;
        const after = shapeIn(next, id);
        expect(point(after), `${id}: ${says}`).toEqual(to);
        // get_document_outline の overlayShapes が返す x/y と同じ点。
        expect(collectOverlayShapeOutline(next).find((entry) => entry.id === id), id).toMatchObject(to);
        // 形は変えずに平行移動する。
        const moved = { x: to.x - point(before).x, y: to.y - point(before).y };
        const [from, onto] = [getShapeBounds(before), getShapeBounds(after)];
        expect(onto.x - from.x, id).toBeCloseTo(moved.x);
        expect(onto.y - from.y, id).toBeCloseTo(moved.y);
        expect([onto.w, onto.h], id).toEqual([from.w, from.h]);
      }
    }
    // 左上へ向かう矢印では、外接枠の左上は x/y に来ない。始点が (200,300)、終点が (80,260) になる。
    const arrow = shapeIn(await applied("update_shape", { shapeId: "xy_arrow", ...to }), "xy_arrow");
    expect(arrowEnd(arrow)).toEqual({ x: 80, y: 260 });
    expect(boundsTopLeft(arrow)).not.toEqual(to);
  });

  it("says that other lines and arrows need points/start/end to put their ends at a position", async () => {
    const description = argumentDescription("update_shape", "x");
    expect(description).toContain("SVGから変換した線や端点を手で動かした線・矢印では一致するとは限らない");
    expect(description).toContain("端点の位置を決めるときはpoints/start/endを渡します");
    // x/y は起点を動かすだけなので、先頭点・始点は x/y に来ない。
    for (const id of ["xy_svg_line", "xy_dragged_arrow"]) {
      const next = await applied("update_shape", { shapeId: id, ...to });
      expect(collectOverlayShapeOutline(next).find((entry) => entry.id === id), id).toMatchObject(to);
      expect(startOf(shapeIn(next, id)), id).not.toEqual(to);
    }
    // points/start/end は端点そのもののページ座標。
    const points = [to, { x: 260, y: 340 }, { x: 220, y: 360 }];
    const redrawn = shapeIn(await applied("update_shape", { shapeId: "xy_svg_line", points }), "xy_svg_line");
    expect(linePoints(redrawn)).toEqual(points);
    const restarted = shapeIn(await applied("update_shape", { shapeId: "xy_dragged_arrow", start: to }), "xy_dragged_arrow");
    expect(startOf(restarted)).toEqual(to);
    expect(arrowEnd(restarted)).toEqual(arrowEnd(saved.get("xy_dragged_arrow")!));
  });

  it("moves the printed block anchor along with x/y, including a one-axis change", async () => {
    const original = saved.get("xy_rect")!;
    const anchor = original.anchor;
    if (anchor?.type !== "block") throw new Error("Expected a block anchor");
    for (const delta of [{ x: 30, y: 40 }, { y: 60 }]) {
      const changed = await applied("update_shape", {
        shapeId: original.id, y: original.y + delta.y, ...(delta.x ? { x: original.x + delta.x } : {}),
      });
      const moved = shapeIn(changed, original.id);
      expect(moved.anchor).toMatchObject({
        type: "block", blockId: "p_1", dy: expect.closeTo(anchor.dy + delta.y),
        ...(anchor.dx === undefined ? {} : { dx: expect.closeTo(anchor.dx + (delta.x ?? 0)) }),
      });
    }
  });

  it("insert_shape puts the top-left corner of a box and the start of a line or an arrow at x/y", async () => {
    expect(argumentDescription("insert_shape", "x")).toContain("四角形などの図形・text・calloutは左上、線・矢印は始点の位置");
    for (const [kind, point] of [
      ["rectangle", boundsTopLeft],
      ["text", boundsTopLeft],
      ["callout", calloutBodyTopLeft],
      ["line", startOf],
      ["arrow", startOf],
    ] as const) {
      const next = await applied("insert_shape", {
        targetId: "p_1", kind, ...to, ...(kind === "text" || kind === "callout" ? { text: "注記" } : {}),
      });
      // The app names the new shape (MISS R29): it is the one the stored document did not have.
      const inserted = normalizeOverlaySnapshot(next.pageLayout?.overlay?.overlaySnapshot).shapes.filter((shape) => !saved.has(shape.id));
      expect(inserted, kind).toHaveLength(1);
      expect(point(inserted[0]!), kind).toEqual(to);
    }
  });
});
