import { describe, expect, it } from "vitest";
import type { SigmaBlock } from "@/features/document";
import type { InkLine, MeasuredBlock } from "@/features/drawing";
import { inked, word } from "../../../../tests/helpers/hand";
import { answerTo, askedProblems, problemArea, problemsIn, problemsOfFigures, rowsOnPaper, saysSomething, type PrintedPaper } from "./answers";

const STRIDE = 1159, LEFT = 66, WIDTH = 661;
const words = (id: string, text = "解け。") => ({ type: "paragraph", id, children: text ? [{ type: "text", text }] : [] });
const math = (id: string, tex: string) => ({ type: "paragraph", id, children: [{ type: "mathInline", id: `${id}_tex`, tex }] });
const problem = (id: string, parts: object) => ({ type: "problem", id, tags: [], lead: [], prompt: [], solution: [], hints: [], ...parts });
const content = (...blocks: object[]) => blocks as unknown as SigmaBlock[];
/** A block as it is measured. What stands in it reaches as far as its line, and without anything in it the whole way. */
const at = (id: string, top: number, line = 120, more: Partial<MeasuredBlock> = {}): MeasuredBlock =>
  ({ id, top, left: LEFT, width: WIDTH, height: 28, lines: [{ index: 0, top: top + 3, left: LEFT, width: line, height: 22 }], ...more });
const paper = (blocks: SigmaBlock[], measured: MeasuredBlock[], figures: PrintedPaper["figures"] = []): PrintedPaper => ({ content: blocks, blocks: measured, figures, stride: STRIDE });
const ink = (letters: string, x: number, y: number, size = 28): InkLine[] => inked(word(letters, x, y, size));
/** To which problem each of these is an answer. */
const owners = (own: InkLine[][], on: PrintedPaper) => {
  const rows = rowsOnPaper(own.flat(), on);
  return own.map(strokes => rows.find(row => row.strokes.includes(strokes[0]))?.problem);
};

describe("which problem an answer belongs to", () => {
  // Two problems below each other, with room to write in after each: as it was reserved, and as empty paragraphs.
  const sheet = content(words("head", "二次方程式"), problem("q1", { prompt: [words("ask1")], areaLayout: { solution: { minHeightMm: 60 } } }),
    problem("q2", { prompt: [words("ask2")], solution: [words("room2", "")] }), words("blank", ""), words("last", "以上"));
  const measured = [at("head", 70), at("q1", 110, WIDTH, { height: 42 }), at("ask1", 157), at("q1_solution_empty", 190, WIDTH, { derived: true }),
    at("q2", 420, WIDTH, { height: 42 }), at("ask2", 467), at("room2", 500, WIDTH), at("blank", 700, WIDTH), at("last", 900, 48)];
  const on = paper(sheet, measured);

  it("is the one above it, across the room which was left for it", () => {
    const own = [ink("x+y=5", 90, 210), ink("2x-y=1", 90, 380), ink("x=2", 90, 540), ink("y=3", 90, 760)];
    expect(owners(own, on)).toEqual(["q1", "q1", "q2", "q2"]);
    expect(rowsOnPaper(own.flat(), on).map(row => row.below)).toEqual(["ask1", "ask1", "ask2", "ask2"]);
  });
  it("is also the one beside whose words it stands", () => {
    expect(owners([ink("x=2", 420, 160), ink("y=3", 300, 116)], on)).toEqual(["q1", "q1"]);
  });
  it("is none above the first problem and below other words", () => {
    expect(owners([ink("x+y=5", 90, 24), ink("2x-y=1", 400, 72), ink("x=2", 90, 940)], on)).toEqual([undefined, undefined, undefined]);
  });

  it("is the one of its own column where two stand side by side", () => {
    const columns = content(words("head"), { type: "layoutSection", id: "columns", layout: { columnCount: 2 }, children: [problem("left", { prompt: [words("askL")] }), problem("right", { prompt: [words("askR")] })] }, problem("under", { prompt: [words("askU")] }));
    const half = (id: string, top: number, right: boolean, more = {}) => at(id, top, 100, { left: right ? 408 : LEFT, width: 319, lines: [{ index: 0, top: top + 3, left: right ? 408 : LEFT, width: 100, height: 22 }], ...more });
    const side = paper(columns, [at("head", 70), at("columns", 110, WIDTH, { height: 400 }), half("left", 110, false, { height: 42 }), half("askL", 157, false), half("right", 110, true, { height: 42 }), half("askR", 157, true),
      at("under", 520, WIDTH, { height: 42 }), at("askU", 567)]);
    // Their rows are at the same height, and close enough to be taken for one.
    const own = [ink("x+y=5-2x+y", 170, 220), ink("2x-y=1", 414, 220), ink("x=2", 90, 280), ink("y=3-2+4x-y=0+c", 90, 640)];
    expect(owners(own, side)).toEqual(["left", "right", "left", "under"]);
    expect(rowsOnPaper(own.flat(), side)).toHaveLength(4);
  });

  it("takes no words which are not drawn now, nor a list as a whole", () => {
    const list = content(problem("q1", { prompt: [{ type: "list", id: "list", listType: "ordered", items: [{ type: "listItem", id: "one", children: [{ type: "text", text: "一" }] }, { type: "listItem", id: "two", children: [{ type: "text", text: "二" }] }] }], solution: [words("answer")] }), words("after"));
    const on = paper(list, [at("q1", 110), at("list", 157, 60, { height: 300 }), at("one", 157, 60, { containerId: "list" }), at("two", 400, 60, { containerId: "list" }), at("answer", 200, 200, { undrawn: true }), at("after", 600)]);
    const rows = rowsOnPaper([...ink("x=2", 90, 220), ...ink("y=3", 90, 450)], on);
    expect(rows.map(({ problem, below }) => [problem, below])).toEqual([["q1", "one"], ["q1", "two"]]);
  });
});

describe("an answer which goes on over the page", () => {
  const next = (y: number) => STRIDE + y;
  const own = () => [ink("x+y=5", 90, next(120)), ink("2x-y=1", 90, next(180)), ink("x=2", 90, 2 * STRIDE + 90)];

  it("is still one to the only problem before it, on each sheet which was added", () => {
    const on = paper(content(words("head"), problem("q1", { prompt: [words("ask1")] }), words("sheet", "")), [at("head", 70), at("q1", 110), at("ask1", 157), at("sheet", next(70), WIDTH)]);
    expect(owners(own(), on)).toEqual(["q1", "q1", "q1"]);
  });
  it("with other problems before it is none of theirs, unless it has filled the page of the last one", () => {
    const on = paper(content(problem("q1", { prompt: [words("ask1")] }), problem("q2", { prompt: [words("ask2")] })), [at("q1", 110), at("ask1", 157), at("q2", 420), at("ask2", 467)]);
    expect(owners(own(), on)).toEqual([undefined, undefined, undefined]);
    expect(owners([ink("x=3", 90, 520), ...own()], on)).toEqual(["q2", undefined, undefined, undefined]);
    const full = [ink("x=3", 90, 520), ink("y=4", 90, 1040), ...own()];
    expect(owners(full, on)).toEqual(["q2", "q2", "q2", "q2", undefined]);
  });
  it("belongs to what stands above it on its own page", () => {
    const on = paper(content(problem("q1", { prompt: [words("ask1")] }), problem("q2", { prompt: [words("ask2")] })), [at("q1", 110), at("ask1", 157), at("q2", next(300)), at("ask2", next(347))]);
    expect(owners([ink("x=2", 90, next(400)), ink("y=3", 90, next(100))], on)).toEqual(["q2", undefined]);
  });
});

describe("the answer to a problem", () => {
  const on = paper(content(problem("q1", { prompt: [words("ask1", "次の二次方程式を解け。"), math("ask1b", "x^2-5x+6=0")] })), [at("q1", 110, WIDTH, { height: 42 }), at("ask1", 157, 260), at("ask1b", 190, 180)], [{ left: 400, top: 240, width: 200, height: 160 }]);
  const answer = ink("x=2", 90, 420), mark = ink("c", 100, 160, 22), onFigure = ink("a", 480, 300, 24), check = ink("0", 72, 112, 26);

  it("leaves out marks in the words, on the figures and at the number", () => {
    const rows = rowsOnPaper([...answer, ...mark, ...onFigure, ...check], on);
    expect(rows.filter(row => row.over)).toHaveLength(3);
    expect(answerTo("q1", rows).map(row => row.strokes)).toEqual([answer]);
    expect(answerTo("q2", rows)).toEqual([]);
  });
  it("is what was written into the words where there is nothing else", () => {
    const rows = rowsOnPaper([...mark, ...onFigure], on);
    expect(answerTo("q1", rows).map(row => row.strokes)).toEqual([mark, onFigure]);
  });
  it("is what was written on a picture as large as the paper", () => {
    const rows = rowsOnPaper([...answer, ...mark], paper(on.content as SigmaBlock[], on.blocks as MeasuredBlock[], [{ left: 0, top: 0, width: 794, height: 1123 }]));
    expect(rows.map(row => row.over)).toEqual([true, false]);
  });
});

describe("the figures of a problem", () => {
  const sheet = content(words("head"), problem("q1", { prompt: [words("ask1")], solution: [words("answer1")] }), problem("q2", { prompt: [words("ask2")] }), words("last"));
  const on = paper(sheet, [at("head", 70), at("q1", 110, WIDTH, { height: 42 }), at("ask1", 157), at("answer1", 300, 200, { undrawn: true }), at("q2", 420, WIDTH, { height: 42 }), at("ask2", 467), at("last", 900)]);
  const area = (top: number, height = 100, left = 500) => ({ left, top, width: 160, height });

  it("are those which hang on its text, and those which lie below or beside it", () => {
    expect(problemsOfFigures([{ area: area(120) }, { area: area(240) }, { area: area(440) }, { area: area(20, 40) }, { area: area(950) }], on)).toEqual(["q1", "q1", "q2", undefined, undefined]);
    // Pulled up beside the words before it, it still belongs to its own.
    expect(problemsOfFigures([{ area: area(300), on: "ask2" }, { area: area(440), on: "answer1" }, { area: area(440), on: "head" }], on)).toEqual(["q2", "q1", "q2"]);
  });
  it("are not a scanned page, unless it hangs on its text", () => {
    const page = area(0, 1123, 0);
    expect(problemsOfFigures([{ area: page }, { area: page, on: "ask1" }], on)).toEqual([undefined, "q1"]);
  });
});

describe("the place of a problem", () => {
  it("is that of its words on the page on which it begins", () => {
    const long = problem("q1", { prompt: [words("ask1"), words("ask1b"), words("over")], solution: [words("answer")] }), sheet = content(long);
    const on = paper(sheet, [at("q1", 110, WIDTH, { height: 42 }), at("ask1", 157), at("ask1b", 190, WIDTH, { height: 60 }), at("answer", 300), at("over", STRIDE + 70)]);
    expect(problemArea(problemsIn(sheet)[0], on)).toEqual({ left: LEFT, top: 110, width: WIDTH, height: 140 });
    expect(problemArea(problemsIn(sheet)[0], { ...on, blocks: on.blocks.map(block => ({ ...block, undrawn: true })) })).toBeUndefined();
  });
});

describe("the problems of a note", () => {
  it("which one answers are the parts of a large one, and not what its solution goes on with", () => {
    const blocks = content(
      problem("large", { lead: [words("about")], prompt: [problem("one", { prompt: [words("ask1")] }), { type: "boxBlock", id: "box", blocks: [problem("two", { prompt: [problem("deep", {})] })] }], solution: [problem("again", {})] }),
      problem("alone", { hints: [problem("alike", {})] }));
    expect(askedProblems(blocks).map(({ node, within }) => [node.id, within?.id])).toEqual([["one", "large"], ["deep", "large"], ["alone", undefined]]);
  });
  it("are found wherever they stand, in its order", () => {
    const blocks = content(problem("a", { prompt: [{ type: "boxBlock", id: "box", blocks: [problem("inner", {})] }] }), { type: "quote", id: "quote", blocks: [problem("b", {})] }, problem("c", {}));
    expect(problemsIn(blocks).map(({ id }) => id)).toEqual(["a", "inner", "b", "c"]);
  });
  it("have room for an answer where nothing is said", () => {
    expect(saysSomething([words("a", ""), words("b", "　 "), { type: "boxBlock", id: "box", title: [], blocks: [words("c", "")] }, { type: "divider", id: "d" }])).toBe(false);
    expect(saysSomething([words("a", ""), math("b", "x=2")])).toBe(true);
    expect(saysSomething({ type: "list", id: "l", items: [{ type: "listItem", id: "i", children: [{ type: "text", text: "一" }] }] })).toBe(true);
    expect(saysSomething({ type: "section", id: "s", title: "第1章" })).toBe(true);
  });
});
