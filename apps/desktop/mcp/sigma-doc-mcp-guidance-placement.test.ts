import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { buildMcpEditPrompt } from "@/lib/ai/mcp-edit-prompt";
import type { SigmaDocument } from "@/features/document";
import { sampleDocument } from "@/lib/sample-document";
import { LocalAiEditRunContextStore } from "../electron/ai-edit-run-context";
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
 * AIへの指示の置き場所 (docs/mcp-local-app.md「AIへの指示の置き場所」)。
 * server instructions は素性だけ、ツール固有の使い方はそのツールの説明、
 * ツールをまたぐ方針はアプリのプロンプトに1回だけ置く。
 */
describe("MCP guidance placement", () => {
  let userDataDir: string;
  let client: Client;
  let tools: Tool[];
  let instructions: string;

  beforeAll(async () => {
    userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "sigma-mcp-guidance-"));
    vi.stubEnv("SIGMA_STUDIO_USER_DATA_DIR", userDataDir);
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
      // cells/rows/columns を渡すと全セルを作り直す。セルごとの書式は渡した内容になる。
      ["update_table", "セルごとに付けた書式は渡した内容に置き換わります"],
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

  it("writes examples in tool descriptions that the tool's input schema accepts", async () => {
    const checked: string[] = [];
    for (const tool of tools) {
      const description = tool.description ?? "";
      for (const match of description.matchAll(/(?:例: |または )(?=\{)/gu)) {
        const { value } = parseLiteral(description, match.index! + match[0].length);
        const args = value as Record<string, unknown>;
        const properties = schemaOf(tool).properties ?? {};
        const result = await client.callTool({
          name: tool.name,
          arguments: { ...args, ...("writeMode" in properties ? { writeMode: "dryRun" } : {}) },
        });
        const text = (result.content as Array<{ text?: string }>)[0]?.text ?? "";
        expect(text, `${tool.name}: ${JSON.stringify(args)}`).not.toContain("Input validation error");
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
