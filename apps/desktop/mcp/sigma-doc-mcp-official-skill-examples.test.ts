import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { normalizeOverlaySnapshot } from "@/features/document";
import { validateMathTex } from "@/lib/math-tex";
import { sampleDocument } from "@/lib/sample-document";
import { convertSvgImageToSigma } from "@/lib/svg-to-sigma";
import { LocalAiEditRunContextStore } from "../electron/ai-edit-run-context";
import { LocalSigmaDocStore } from "../electron/local-sigma-doc-store";
import { LocalMcpEditProposalStore } from "../electron/local-sigma-doc-proposal-store";
import { createSigmaDocMcpServer } from "./sigma-doc-mcp-server-core";

/**
 * 公式スキルの本文にある例を、実際のMCPツール(app profile)へ渡して受理されることを確かめる。
 * スキルの例が古いschemaのまま残ると、モデルはその例をなぞって失敗するため。
 */
const SKILLS_ROOT = path.join(__dirname, "..", "electron", "official-skills");

async function fences(skill: string, language: string): Promise<string[]> {
  const raw = await fs.readFile(path.join(SKILLS_ROOT, skill, "SKILL.md"), "utf8");
  return [...raw.matchAll(new RegExp("```" + language + "\\n([\\s\\S]*?)```", "g"))].map((match) => match[1]!.trim());
}

/**
 * sigma-hs-math-answers の「SIGMA Studio で書く」の節にあるコード（例の囲みの外）と、それを確かめる方法。
 * 書き方を案内するコードは、どれも下のテストが実際のツールに通す。案内を足すとこの一覧と合わなくなって落ちるので、
 * 確かめ方を決めてここに足す。描けない命令の行は official-skills.test.ts が確かめる。
 */
type WritingGuideCheck =
  | { kind: "tool" } // 公開されているツール名
  | { kind: "path" } // 例をこの渡し方で実際のツールに通す (EXAMPLE_PATHS)
  | { kind: "shown"; in: string } // 例が示している書き方。例の囲みにこの文字列がある
  | { kind: "literal"; input: string } // 配列の文字列に書くと、書いたまま文字で残る
  | { kind: "markdown" } // Markdown の限界 (別行の式が中央にならない、行頭の全角空白が消える)
  | { kind: "tex"; sample: string }; // 勧める・挙げる TeX。使い方の例を検証する
const HS_WRITING_GUIDE: Record<string, WritingGuideCheck> = {
  "edit_problem": { kind: "tool" },
  "insert_content": { kind: "tool" },
  "insert_table": { kind: "tool" },
  "insert_svg_image": { kind: "tool" },
  "insert_graph": { kind: "tool" },
  "solution": { kind: "path" },
  '{"format": "blocks", "blocks": [...]}': { kind: "path" },
  '"format": "markdown"': { kind: "markdown" },
  "$…$": { kind: "shown", in: "$x=a$" },
  '"align": "center"': { kind: "shown", in: '"align": "center"' },
  '"spaceAfterPx": 8': { kind: "shown", in: '"spaceAfterPx": 8' },
  "marks": { kind: "shown", in: '"marks": ["bold"]' },
  "&": { kind: "shown", in: "&=" },
  [String.raw`\begin`]: { kind: "shown", in: String.raw`\\begin` },
  [String.raw`\\begin`]: { kind: "shown", in: String.raw`\\begin` },
  [String.raw`\\`]: { kind: "shown", in: String.raw`\\\\` },
  [String.raw`\\\\`]: { kind: "shown", in: String.raw`\\\\` },
  "$\\$5$": { kind: "shown", in: "$\\\\$5$" },
  '"$\\\\$5$"': { kind: "shown", in: "$\\\\$5$" },
  "**": { kind: "literal", input: "**答**" },
  "- ": { kind: "literal", input: "- 項目" },
  "\\$": { kind: "literal", input: "\\$5" },
  "\\": { kind: "literal", input: "\\$5" },
  "\\begin{aligned}…\\end{aligned}": { kind: "tex", sample: "\\begin{aligned}a&=b\\\\&=c\\end{aligned}" },
  "\\begin{cases}…\\end{cases}": { kind: "tex", sample: "\\begin{cases}x=1\\\\y=2\\end{cases}" },
  "\\text{}": { kind: "tex", sample: "x>0\\text{ かつ }y>0" },
  "\\displaystyle": { kind: "tex", sample: "\\displaystyle\\sum_{k=1}^{n}k" },
  "\\dfrac": { kind: "tex", sample: "\\dfrac{1}{2}" },
};

/** 例の各要素がなる段落 (上から文中の式・別行の式・式番号・ドル記号・答)。要素を足したらここにも足す。 */
const HS_EXAMPLE_PARAGRAPHS = [
  { runs: ["math:f(x)=(x-a)^{2}-a^{2}+3", "text: であるから，軸は直線 ", "math:x=a", "text: である。"] },
  { align: "center", runs: ["math:\\begin{aligned}f(0)&=3\\\\f(2)&=7-4a\\end{aligned}"] },
  { runs: ["text:　", "math:x+y=3", "text:　……①"] },
  { runs: ["text:1個 ", "math:\\$5", "text: の品物を ", "math:x", "text: 個買う。"] },
  { runs: ["bold:答", "text:　", "math:a<0", "text: のとき最小値 ", "math:3"] },
];

type ParagraphSummary = { align?: string; runs: string[] };

/** 段落を、揃えと「種類:中身」の並びにする。数式は SIGMA の検証に通す。 */
function summarizeParagraphs(blocks: readonly unknown[]): ParagraphSummary[] {
  return blocks.map((block) => {
    const paragraph = block as { type: string; align?: string; children?: Array<{ type: string; text?: string; tex?: string; marks?: string[] }> };
    expect(paragraph.type).toBe("paragraph");
    const runs = (paragraph.children ?? []).map((child) => {
      if (child.type === "mathInline") {
        expect(validateMathTex(child.tex!), child.tex).toEqual([]);
        return `math:${child.tex}`;
      }
      return `${child.marks?.includes("bold") ? "bold" : "text"}:${child.text}`;
    });
    return { ...(paragraph.align ? { align: paragraph.align } : {}), runs };
  });
}

describe("official skill examples against the app-profile MCP tools", () => {
  let directory: string;
  let store: LocalSigmaDocStore;
  let proposals: LocalMcpEditProposalStore;
  let client: Client;
  let fileId: string;

  beforeEach(async () => {
    directory = await fs.mkdtemp(path.join(os.tmpdir(), "sigma-skill-examples-"));
    for (const key of ["SIGMA_STUDIO_DATA_DIR", "SIGMA_STUDIO_RENDER_BRIDGE_FILE", "SIGMA_STUDIO_RUN_CONTEXT_FILE"]) vi.stubEnv(key, undefined);
    vi.stubEnv("SIGMA_STUDIO_USER_DATA_DIR", directory);
    vi.stubEnv("SIGMA_STUDIO_MCP_PROVIDER", "chatgpt");
    store = new LocalSigmaDocStore(directory);
    await store.initializeWorkspace({ initialDocument: {
      ...structuredClone(sampleDocument),
      content: [{ id: "p_skill", type: "paragraph", children: [{ type: "text", text: "スキルの例を確かめる段落" }] }],
    } });
    fileId = (await store.listFiles())[0].fileId;
    proposals = new LocalMcpEditProposalStore(directory);
    const context = new LocalAiEditRunContextStore(directory, "chatgpt", { runId: "skill_run" });
    await context.write({ version: 1, runId: "skill_run", provider: "chatgpt", fileId, fileRevision: 1,
      createdAt: new Date().toISOString(), selectedId: "p_skill", references: [], attachments: [], mentionedDocuments: [], roomId: "skill_room", turnId: "skill_turn" });
    vi.stubEnv("SIGMA_STUDIO_RUN_CONTEXT_FILE", context.getRunContextFilePath());
    const server = createSigmaDocMcpServer();
    client = new Client({ name: "skill-examples", version: "1" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([client.connect(a), server.connect(b)]);
  });
  afterEach(async () => { await client.close(); vi.unstubAllEnvs(); await fs.rm(directory, { recursive: true, force: true }); });

  async function call(name: string, args: Record<string, unknown>) {
    const result = await client.callTool({
      name,
      arguments: { fileId, expectedRevision: 1, runId: "skill_run", writeMode: "dryRun", ...args },
    });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    expect(result.structuredContent, JSON.stringify(result)).toMatchObject({ ok: true });
    return (result.structuredContent as { data: Record<string, unknown> }).data;
  }

  it("exposes every tool the skills name", async () => {
    const names = new Set((await client.listTools()).tools.map((tool) => tool.name));
    for (const name of [
      "insert_content", "edit_text", "edit_problem", "organize_blocks",
      "insert_svg_image", "update_svg_image", "insert_shape", "update_shape", "align_shapes", "delete_shapes",
      "insert_table", "update_table", "insert_graph", "update_graph", "insert_graph3d", "update_graph3d",
      "update_page_layout", "update_column_layout", "insert_material", "list_materials", "get_material",
      "search_library", "get_edit_context", "get_document_outline", "get_blocks", "search_document",
    ]) {
      expect(names.has(name), name).toBe(true);
    }
    // 本文編集の内部実装の名前は公開しない。スキルがそれを書くとモデルは呼べない。
    for (const internal of ["insert_body_content", "create_problem_content", "apply_edits"]) {
      expect(names.has(internal), internal).toBe(false);
    }
  });

  it("accepts the SVG figures shipped in sigma-svg-figure and inserts them as one image each", async () => {
    const figures = await fences("sigma-svg-figure", "svg");
    expect(figures.length).toBeGreaterThanOrEqual(2);
    for (const svg of figures) {
      const data = await call("insert_svg_image", { targetId: "p_skill", svg, w: 320, name: "スキルの例" });
      expect(data.verification).toMatchObject({ validation: { ok: true } });
    }
  });

  it("accepts the graph example in sigma-graph-editing", async () => {
    const [graph] = await fences("sigma-graph-editing", "json");
    const data = await call("insert_graph", { targetId: "p_skill", ...JSON.parse(graph!) });
    expect(data.verification).toMatchObject({ validation: { ok: true } });
  });

  it("accepts the variation-table example in sigma-table-editing", async () => {
    const [table] = await fences("sigma-table-editing", "json");
    const data = await call("insert_table", { targetId: "p_skill", ...JSON.parse(table!) });
    expect(data.verification).toMatchObject({ validation: { ok: true } });
  });

  it("accepts the block shapes described in sigma-body-authoring and sigma-problem-authoring", async () => {
    const data = await call("insert_content", {
      targetId: "p_skill",
      content: {
        format: "blocks",
        blocks: [
          { type: "paragraph", id: "ai_p_1", runs: ["式 ", { type: "math", id: "ai_m_1", tex: "x^2+1" }, "を考える。"] },
          { type: "heading", level: 2, text: "見出し" },
          { type: "list", listType: "ordered", markerStyle: "paren", items: ["一つ目", "二つ目"] },
          { type: "boxBlock", styleId: "itembox", title: "ポイント", blocks: [{ type: "paragraph", id: "ai_box_p", text: "囲みの本文" }] },
          { type: "codeBlock", language: "python", text: "print(1)" },
          { type: "paragraph", id: "ai_p_break", text: "次のページから", pagination: { break: true } },
        ],
      },
    });
    expect(data.verification).toMatchObject({ validation: { ok: true } });

    const problem = await call("edit_problem", {
      edit: {
        action: "create",
        targetId: "p_skill",
        prompt: [
          "次の問いに答えよ。",
          { type: "list", listType: "ordered", markerStyle: "paren", items: [
            { runs: ["方程式 ", { type: "math", id: "ai_pm_1", tex: "x^2-4=0" }, " を解け。"] },
            "不等式を解け。",
          ] },
        ],
        answerTex: "x=\\pm 2",
      },
    });
    expect(problem.verification).toMatchObject({ validation: { ok: true } });
  });

  async function pendingDocument() {
    const [record] = await proposals.listProposals({ status: "pending" });
    return (await proposals.loadProposal(record!.proposalId))!.nextDocument;
  }

  async function write(name: string, args: Record<string, unknown>) {
    const result = await client.callTool({ name, arguments: { fileId, expectedRevision: 1, runId: "skill_run", ...args } });
    expect(result.structuredContent, JSON.stringify(result)).toMatchObject({ ok: true });
  }

  /** 問題の solution に渡して、できた段落を返す。 */
  async function asSolution(items: unknown[]) {
    await write("edit_problem", { edit: { action: "create", targetId: "p_skill", prompt: ["次の問いに答えよ。"], solution: items } });
    const problem = (await pendingDocument()).content.find((block) => block.type === "problem");
    if (problem?.type !== "problem") throw new Error("no problem");
    return problem.solution;
  }

  /** insert_content に渡して、挿入された段落を返す。 */
  async function asBodyContent(content: Record<string, unknown>, count: number) {
    await write("insert_content", { targetId: "p_skill", content });
    const blocks = (await pendingDocument()).content;
    const start = blocks.findIndex((block) => block.id === "p_skill") + 1;
    return blocks.slice(start, start + count);
  }

  /** sigma-hs-math-answers の例を、スキルが案内する渡し方で実際のツールに通す。 */
  const EXAMPLE_PATHS: Record<string, (example: unknown[]) => Promise<unknown[]>> = {
    "solution": (example) => asSolution(example),
    '{"format": "blocks", "blocks": [...]}': (example) => asBodyContent({ format: "blocks", blocks: example }, example.length),
  };

  it.each(Object.keys(HS_WRITING_GUIDE).filter((code) => HS_WRITING_GUIDE[code]!.kind === "path"))(
    "writes every form in the sigma-hs-math-answers example as the skill describes, passed as %s",
    async (path) => {
      const [fence] = await fences("sigma-hs-math-answers", "json");
      const example = JSON.parse(fence!) as unknown[];
      expect(example).toHaveLength(HS_EXAMPLE_PARAGRAPHS.length);
      expect(summarizeParagraphs(await EXAMPLE_PATHS[path]!(example))).toEqual(HS_EXAMPLE_PARAGRAPHS);
    },
  );

  it.each(Object.keys(EXAMPLE_PATHS))("preserves all six multiline TeX examples in %s", async (path) => {
    const formulas = await fences("sigma-hs-math-answers", "tex");
    const [json] = await fences("sigma-hs-math-answers", "json");
    const display = JSON.parse(json!)[1];
    // 描画できても、等号の追加や左辺・条件の脱落で意味が変わる。別々の式は JSON 例と照合する。
    expect(formulas).toEqual([
      String.raw`\begin{aligned}h(x)&=x^{2}-4x+5\\&=(x-2)^{2}+1\\&\geqq 1\end{aligned}`,
      String.raw`\begin{aligned}S&=(a_{1}-b_{1})^{2}\\&\quad{}+(a_{2}-b_{2})^{2}\\&\quad{}+(a_{3}-b_{3})^{2}\end{aligned}`,
      display.runs[0].tex,
      String.raw`\begin{aligned}&x>0\\&x+y=3\end{aligned}`,
      String.raw`|x-1|=\begin{cases}1-x & (x<1)\\x-1 & (x\geqq 1)\end{cases}`,
      String.raw`\begin{cases}x+y=3\\x-y=1\end{cases}`,
    ]);

    const paragraphs = formulas.map((tex) => ({ ...display, runs: [{ ...display.runs[0], tex }] }));
    const written = await EXAMPLE_PATHS[path]!(paragraphs);
    expect(written).toMatchObject(formulas.map(() => ({ spaceAfterPx: 8 })));
    expect(summarizeParagraphs(written)).toEqual(
      formulas.map((tex) => ({ align: "center", runs: [`math:${tex}`] })),
    );
  });

  it("keeps as written what sigma-hs-math-answers says an array string keeps", async () => {
    const inputs = [...new Set(Object.values(HS_WRITING_GUIDE).flatMap((check) => check.kind === "literal" ? [check.input] : []))];
    // `**` は太字にならず、`- ` は箇条書きにならず、`\$` は `\` ごと残る。
    expect(summarizeParagraphs(await asSolution(inputs))).toEqual(inputs.map((input) => ({ runs: [`text:${input}`] })));
  });

  it("shows the Markdown limits sigma-hs-math-answers gives as the reason to pass arrays", async () => {
    const [display, numbered] = summarizeParagraphs(await asBodyContent({ format: "markdown", markdown: "$$x=a$$\n\n　$x+y=3$　……①" }, 2));
    expect(display, "別行の式が中央にならない").toEqual({ runs: ["math:x=a"] });
    expect(numbered, "行頭の全角空白が消える").toEqual({ runs: ["math:x+y=3", "text:　……①"] });
  });

  it("checks every piece of code in the sigma-hs-math-answers writing guide", async () => {
    const raw = await fs.readFile(path.join(SKILLS_ROOT, "sigma-hs-math-answers", "SKILL.md"), "utf8");
    const section = raw.slice(raw.indexOf("## SIGMA Studio で書く"), raw.indexOf("## 書いた後の点検"));
    const outsideExample = section.replace(/```[\s\S]*?```/g, "").split("\n")
      .filter((line) => !line.includes("**SIGMA で描けない命令**")).join("\n");
    const code = [...new Set([...outsideExample.matchAll(/`([^`\n]+)`/g)].map((match) => match[1]!))];
    expect(code.sort(), "案内にコードを足したら HS_WRITING_GUIDE に確かめ方を足す").toEqual(Object.keys(HS_WRITING_GUIDE).sort());

    const [example] = await fences("sigma-hs-math-answers", "json");
    const tools = new Set((await client.listTools()).tools.map((tool) => tool.name));
    for (const [text, check] of Object.entries(HS_WRITING_GUIDE)) {
      if (check.kind === "tool") expect(tools.has(text), text).toBe(true);
      if (check.kind === "path") expect(Object.keys(EXAMPLE_PATHS), text).toContain(text);
      if (check.kind === "shown") expect(example, text).toContain(check.in);
      if (check.kind === "tex") expect(validateMathTex(check.sample), text).toEqual([]);
    }
  });

  it("keeps the placement facts sigma-svg-figure relies on", async () => {
    // 書き込みは提案として保存し、SVGの画像shapeと表示サイズを取り出す。
    const [svg] = await fences("sigma-svg-figure", "svg");
    const result = await client.callTool({
      name: "insert_svg_image",
      arguments: { fileId, expectedRevision: 1, runId: "skill_run", targetId: "p_skill", svg, name: "配置の確認" },
    });
    expect(result.structuredContent).toMatchObject({ ok: true });
    const [record] = await proposals.listProposals({ status: "pending" });
    const proposal = (await proposals.loadProposal(record!.proposalId))!;
    const snapshot = normalizeOverlaySnapshot(proposal.nextDocument.pageLayout?.overlay?.overlaySnapshot);
    const image = snapshot.shapes.at(-1)!;
    expect(image.type).toBe("image");
    if (image.type !== "image") return;
    // wを省略すると、viewBox幅(320)と480の小さいほうになり、縦横比は viewBox のまま。
    expect(image.props.w).toBe(320);
    expect(image.props.h).toBeCloseTo(220, 5);
    expect(image.anchor).toMatchObject({ type: "block", blockId: "p_skill" });
  });

  it("splits every sigma-svg-figure example completely when the inserted image is converted to shapes", async () => {
    // スキルの例を w 省略で実際に挿入し、提案の画像を画面の「図形に変換」と同じ変換器にかける。
    const seen = new Set<string>();
    for (const svg of await fences("sigma-svg-figure", "svg")) {
      const result = await client.callTool({
        name: "insert_svg_image",
        arguments: { fileId, expectedRevision: 1, runId: "skill_run", targetId: "p_skill", svg, name: "変換の確認" },
      });
      expect(result.structuredContent).toMatchObject({ ok: true });
      const record = (await proposals.listProposals({ status: "pending" })).find((item) => !seen.has(item.proposalId))!;
      seen.add(record.proposalId);
      const proposal = (await proposals.loadProposal(record.proposalId))!;
      const snapshot = normalizeOverlaySnapshot(proposal.nextDocument.pageLayout?.overlay?.overlaySnapshot);
      const image = snapshot.shapes.at(-1)!;
      const converted = convertSvgImageToSigma(snapshot, image.id);
      expect(converted.preservedCount, svg).toBe(0);
      // viewBox の1単位が1pxなので、区分の値で書いた線の太さはそのまま (主線2=中、補助線1.25=細)。
      const sizes = converted.snapshot.shapes.flatMap((shape) => shape.type === "line" || shape.type === "geo" ? [shape.props.size] : []);
      expect(sizes.every((size) => size === "m" || size === "s"), svg).toBe(true);
    }
  });
});
