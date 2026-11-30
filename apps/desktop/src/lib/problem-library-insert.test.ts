import { describe, expect, it } from "vitest";
import { documentFontReferences, type OverlayShape, type SigmaBlock, type SigmaDocument } from "@/features/document";
import { createTranslator } from "@/lib/i18n";
import { collectMaterialBlockIds } from "@/lib/materials";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { importTexProblem } from "@/lib/tex-import";
import {
  canInsertProblemsInto,
  describeProblemInsertTarget,
  insertPreparedProblem,
  prepareProblemInsertion,
} from "./problem-library-insert";

const t = createTranslator("ja", "editor");
const clock = { now: () => "2026-11-30T00:00:00.000Z" };
const paragraph = (id: string, text: string): SigmaBlock => ({ type: "paragraph", id, children: text ? [{ type: "text", text }] : [] });
const problem = (id: string, text: string, solution = ""): SigmaBlock => ({
  type: "problem", id, tags: [], lead: [], hints: [],
  prompt: [paragraph(`${id}_prompt`, text) as never],
  solution: solution ? [paragraph(`${id}_solution`, solution) as never] : [],
});
const text = (id: string, anchor: OverlayShape["anchor"], extra: Partial<OverlayShape> = {}): OverlayShape => ({
  id, type: "geo", x: 100, y: 200, ...(anchor ? { anchor } : {}),
  props: { w: 40, h: 20, geo: "rectangle", fill: "none", color: "black", labelColor: "black", dash: "solid", size: "m" },
  ...extra,
} as OverlayShape);
function doc(content: SigmaBlock[], overlay?: { shapes?: OverlayShape[]; fonts?: unknown[] }): SigmaDocument {
  return parseSigmaDocument({
    version: "2.0", docId: "doc_target", metadata: { title: "確認テスト" }, content, updatedAt: "2026-01-01T00:00:00.000Z",
    outputProfiles: {
      student: { showSolutions: false, showHints: false, includeAnswers: false },
      teacher: { showSolutions: true, showHints: true, includeAnswers: true },
      answerBook: { showSolutions: true, includeAnswers: true, onlySolutions: true },
    },
    ...(overlay ? { pageLayout: { overlay: { overlaySnapshot: {
      version: 1, shapes: overlay.shapes ?? [], assets: {},
      ...(overlay.fonts ? { extensions: { "sigma.font-references": overlay.fonts } } : {}),
    } } } } : {}),
  });
}
const shapesOf = (document: SigmaDocument) => document.pageLayout?.overlay?.overlaySnapshot?.shapes ?? [];
const FONT_A = { family: "MS Mincho-1b1b12af", resourceId: "a".repeat(64) };
const FONT_B = { family: "Example Math-22", resourceId: "b".repeat(64) };

describe("where a library problem can go", () => {
  it("lists every block of the material, not only its problems, and skips blank lines", () => {
    const target = describeProblemInsertTarget(doc([
      { type: "heading", id: "h1", level: 1, children: [{ type: "text", text: "二次関数" }] },
      paragraph("blank", ""),
      problem("p1", "最大値を求めよ。"),
      { type: "divider", id: "rule" },
      problem("p2", "x".repeat(80)),
      paragraph("tail", ""),
    ]), null, t);
    expect(target.rows.map(row => [row.id, row.title, row.excerpt])).toEqual([
      ["h1", "見出し", "二次関数"],
      ["p1", "問題 1", "最大値を求めよ。"],
      ["rule", "区切り線", undefined],
      ["p2", "問題 2", "x".repeat(80)],
    ]);
    expect(target.defaultPosition).toEqual({ at: "end" });
  });

  it("keeps the first line's math as math, without the source's styling", () => {
    const styled = { type: "problem", id: "p1", tags: [], lead: [], hints: [], solution: [], prompt: [
      { type: "paragraph", id: "q1", children: [
        { type: "mathInline", id: "m1", tex: "x^{2}-x+1=0", display: "inline", fontFamily: "STIX Two Math", fontSize: 11 },
        { type: "text", text: " の解を求めよ。", fontFamily: "MS Mincho", letterSpacingPx: -1 },
      ] },
      { type: "paragraph", id: "q2", children: [{ type: "text", text: "ただし虚数解も含める。" }] },
    ] } as SigmaBlock;
    const [row] = describeProblemInsertTarget(doc([styled]), null, t).rows;
    expect(row.excerpt).toBe("$x^{2}-x+1=0$ の解を求めよ。");
    expect(row.excerptNodes).toEqual([
      { type: "mathInline", id: "t0", tex: "x^{2}-x+1=0", display: "inline" },
      { type: "text", text: " の解を求めよ。" },
    ]);
    // 数式の無い行は素の文字だけで足りる。
    expect(describeProblemInsertTarget(doc([problem("p1", "最大値を求めよ。")]), null, t).rows[0]).not.toHaveProperty("excerptNodes");
  });

  it("numbers problems as the page does: unnumbered ones are not counted, given numbers are kept", () => {
    const unnumbered = { ...problem("lib", "番号を出さない問題。"), numbering: { enabled: false } } as SigmaBlock;
    const given = { ...problem("p5", "五番。"), numbering: { enabled: true, value: 5 } } as SigmaBlock;
    const rows = describeProblemInsertTarget(doc([problem("p1", "一"), unnumbered, problem("p2", "二"), given, problem("p6", "六")]), null, t).rows;
    expect(rows.map(row => row.title)).toEqual(["問題 1", "問題", "問題 2", "問題 5", "問題 6"]);
  });

  it("defaults to right after the selected block, wherever inside it the selection is", () => {
    const material = doc([problem("p1", "一"), problem("p2", "二"), paragraph("gap", ""), problem("p3", "三")]);
    expect(describeProblemInsertTarget(material, "p1_prompt", t).defaultPosition).toEqual({ at: "after", blockId: "p1" });
    // A selected blank line stands for the gap it sits in: after the block above it.
    expect(describeProblemInsertTarget(material, "gap", t).defaultPosition).toEqual({ at: "after", blockId: "p2" });
    expect(describeProblemInsertTarget(material, "p3", t).defaultPosition).toEqual({ at: "end" });
    expect(describeProblemInsertTarget(material, "gone", t).defaultPosition).toEqual({ at: "end" });
    expect(describeProblemInsertTarget(doc([paragraph("gap", ""), problem("p1", "一")]), "gap", t).defaultPosition).toEqual({ at: "start" });
  });

  it("offers only materials with a body", () => {
    expect(canInsertProblemsInto(doc([problem("p1", "一")]))).toBe(true);
    expect(canInsertProblemsInto({ ...doc([paragraph("a", "")]), pageLayout: { preset: "whiteboard" } } as SigmaDocument)).toBe(false);
    const fixed = doc([paragraph("a", "")]);
    expect(canInsertProblemsInto({ ...fixed, metadata: { ...fixed.metadata, source: { format: "pdf", layoutMode: "fixedOverlay" } } } as SigmaDocument)).toBe(false);
  });
});

describe("adding a library problem to a material", () => {
  const material = () => doc([problem("p1", "一"), problem("p2", "二"), paragraph("tail", "")]);
  const incoming = () => importTexProblem({ title: "追加の問題", prompt: "$x^2$を計算せよ。", solution: "答えは$1$。" });
  const order = (document: SigmaDocument, insertedId: string) => document.content.map(block => block.id === insertedId ? "new" : block.id);

  it("puts it at the start, between two problems, or at the end before the trailing blank line", () => {
    for (const [position, expected] of [
      [{ at: "start" }, ["new", "p1", "p2", "tail"]],
      [{ at: "after", blockId: "p1" }, ["p1", "new", "p2", "tail"]],
      [{ at: "end" }, ["p1", "p2", "new", "tail"]],
      // The block chosen as the neighbour was deleted meanwhile: the problem still lands, at the end.
      [{ at: "after", blockId: "gone" }, ["p1", "p2", "new", "tail"]],
    ] as const) {
      const result = insertPreparedProblem(material(), prepareProblemInsertion(incoming(), { includeSolution: true }), position, clock);
      expect(order(result.document, result.insertedBlockIds[0])).toEqual(expected);
      expect(result.document.updatedAt).toBe(clock.now());
      expect(() => parseSigmaDocument(result.document)).not.toThrow();
    }
  });

  it("keeps explicit column boundaries when adding a library problem", () => {
    const source = doc([{
      type: "problem", id: "library_problem", tags: [], lead: [], hints: [], solution: [],
      prompt: [{
        type: "layoutSection", id: "library_section",
        layout: { columnCount: 2, columnStartIds: ["left", "right"], columnWidths: [2, 1] },
        children: ["left", "middle", "right"].map(id => ({
          type: "paragraph", id, children: [{ type: "text", text: id }],
        })),
      }],
    }]);
    const prepared = prepareProblemInsertion(source, { includeSolution: true });
    const block = prepared.blocks[0];
    if (block?.type !== "problem") throw new Error("Expected a problem");
    const section = block.prompt[0];
    if (section?.type !== "layoutSection") throw new Error("Expected a column section");
    expect(section.children[2].id).not.toBe("right");
    expect(section.layout.columnStartIds).toEqual([section.children[0].id, section.children[2].id]);
    expect(section.layout.columnWidths).toEqual([2, 1]);
  });

  it("goes next to a title, a rule or a box as well as next to a problem", () => {
    const material = doc([
      { type: "heading", id: "title", level: 1, children: [{ type: "text", text: "確認テスト" }] },
      paragraph("name", "名前"),
      { type: "divider", id: "rule" },
      problem("p1", "一"),
      { type: "boxBlock", id: "box", styleId: "plain", blocks: [paragraph("box_text", "公式")] } as SigmaBlock,
      { type: "divider", id: "last_rule" },
      paragraph("tail", ""),
    ]);
    expect(describeProblemInsertTarget(material, null, t).rows.map(row => row.id)).toEqual(["title", "name", "rule", "p1", "box", "last_rule"]);
    for (const [position, expected] of [
      [{ at: "after", blockId: "title" }, ["title", "new", "name", "rule", "p1", "box", "last_rule", "tail"]],
      [{ at: "after", blockId: "rule" }, ["title", "name", "rule", "new", "p1", "box", "last_rule", "tail"]],
      [{ at: "after", blockId: "box" }, ["title", "name", "rule", "p1", "box", "new", "last_rule", "tail"]],
      // A rule that closes the material is content: the end is after it.
      [{ at: "end" }, ["title", "name", "rule", "p1", "box", "last_rule", "new", "tail"]],
    ] as const) {
      const result = insertPreparedProblem(material, prepareProblemInsertion(incoming(), { includeSolution: true }), position, clock);
      expect(order(result.document, result.insertedBlockIds[0])).toEqual(expected);
      expect(() => parseSigmaDocument(result.document)).not.toThrow();
    }
  });

  it("puts it above the blank line of a material that has nothing else yet", () => {
    const result = insertPreparedProblem(doc([paragraph("blank", "")]), prepareProblemInsertion(incoming(), { includeSolution: true }), { at: "end" }, clock);
    expect(order(result.document, result.insertedBlockIds[0])).toEqual(["new", "blank"]);
  });

  it("renews every id, so the same problem can be added twice", () => {
    const source = incoming();
    const first = insertPreparedProblem(material(), prepareProblemInsertion(source, { includeSolution: true }), { at: "end" }, clock);
    const second = insertPreparedProblem(first.document, prepareProblemInsertion(source, { includeSolution: true }), { at: "end" }, clock);
    const ids = collectMaterialBlockIds(second.document.content);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).not.toContain(source.content[0].id);
    expect(second.document.content.filter(block => block.type === "problem")).toHaveLength(4);
  });

  it("leaves the solution out only when asked", () => {
    const kept = prepareProblemInsertion(incoming(), { includeSolution: true }).blocks[0];
    const dropped = prepareProblemInsertion(incoming(), { includeSolution: false }).blocks[0];
    expect(kept.type === "problem" && kept.solution.length).toBeGreaterThan(0);
    expect(dropped.type === "problem" && dropped.solution).toEqual([]);
  });

  it("carries figures with the blocks they are tied to, under new ids", () => {
    const source = doc([problem("src", "図を見よ。", "解答の図。")], { shapes: [
      text("on_prompt", { type: "block", blockId: "src_prompt", dx: 300, dy: 4 }),
      text("on_solution", { type: "block", blockId: "src_solution", dx: 300, dy: 8 }),
      text("label", { type: "shape", shapeId: "on_solution", dx: 5, dy: 5 }),
    ] });
    const existing = doc([problem("p1", "一")], { shapes: [text("mine", { type: "block", blockId: "p1_prompt", dx: 0, dy: 0 })] });

    const withSolution = insertPreparedProblem(existing, prepareProblemInsertion(source, { includeSolution: true }), { at: "end" }, clock).document;
    const added = shapesOf(withSolution).filter(shape => shape.id !== "mine");
    expect(shapesOf(withSolution)[0].id).toBe("mine");
    expect(added).toHaveLength(3);
    const inserted = withSolution.content[1];
    if (inserted.type !== "problem") throw new Error("expected a problem");
    expect(added[0].anchor).toEqual({ type: "block", blockId: inserted.prompt[0].id, dx: 300, dy: 4 });
    expect(added[1].anchor).toEqual({ type: "block", blockId: inserted.solution[0].id, dx: 300, dy: 8 });
    expect(added[2].anchor).toMatchObject({ type: "shape", shapeId: added[1].id });
    expect(added.map(shape => shape.id)).not.toContain("on_prompt");
    expect(() => parseSigmaDocument(withSolution)).not.toThrow();

    // Without the solution, its figure and the label hanging off that figure stay behind.
    const promptOnly = prepareProblemInsertion(source, { includeSolution: false });
    expect(promptOnly.shapes).toHaveLength(1);
    expect(promptOnly.shapes[0].anchor).toMatchObject({ type: "block", dx: 300, dy: 4 });
  });

  it("never brings a figure in at the source's page coordinates", () => {
    const source = doc([problem("src", "図を見よ。")], { shapes: [text("pinned", { type: "page" }), text("loose", undefined)] });
    const prepared = prepareProblemInsertion(source, { includeSolution: true });
    for (const shape of prepared.shapes) expect(shape.anchor).toEqual({ type: "block", blockId: prepared.blocks[0].id, dx: 0, dy: 0 });
  });

  it("adds the problem's fonts once and keeps the material's own references", () => {
    const source = doc([problem("src", "書体。")], { fonts: [FONT_A, FONT_B] });
    const existing = doc([problem("p1", "一")], { fonts: [FONT_A] });
    const merged = insertPreparedProblem(existing, prepareProblemInsertion(source, { includeSolution: true }), { at: "end" }, clock).document;
    expect(documentFontReferences(merged.pageLayout?.overlay?.overlaySnapshot)).toEqual([FONT_A, FONT_B]);
    // A problem without figures or fonts leaves the material's page layout untouched.
    const plain = insertPreparedProblem(existing, prepareProblemInsertion(incoming(), { includeSolution: true }), { at: "end" }, clock).document;
    expect(plain.pageLayout).toBe(existing.pageLayout);
  });

  it("does not push the font list past the limit readers accept", () => {
    const fonts = Array.from({ length: 32 }, (_, index) => ({ family: `Font ${index}`, resourceId: index.toString(16).padStart(64, "0") }));
    const existing = doc([problem("p1", "一")], { fonts });
    const merged = insertPreparedProblem(existing, prepareProblemInsertion(doc([problem("src", "書体。")], { fonts: [FONT_A] }), { includeSolution: true }), { at: "end" }, clock).document;
    expect(documentFontReferences(merged.pageLayout?.overlay?.overlaySnapshot)).toHaveLength(32);
  });
});
