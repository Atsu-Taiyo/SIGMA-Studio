/**
 * High-school examples for "make it a graph / a figure / a table / a clean formula": what is written in the
 * selection, and the call that makes a correct part of it. `insert-corpus.test.ts` checks that each call makes a
 * part with exactly those values (formula and range, side lengths and angles, the cells), and counts the values of
 * the problem that are written on the part (`shown`: names, lengths, angles, the graph's O, intercepts and tops).
 * The same list is what a model's calls are to be compared with, through a development gateway; none is measured
 * here. `tests/browser/corpus.spec.ts` draws all of them side by side.
 */
export interface Example {
  name: string;
  /** What is written in the selection, as it would be read. */
  written: string;
  request: "グラフにする" | "図にする" | "表にする" | "きれいな数式にする";
  tool: "insert_graph" | "insert_shape" | "insert_table" | "insert_content";
  arguments: Record<string, unknown>;
  expect: {
    /** The readings shown to the person, as TeX. */
    readings?: string[];
    /** Side lengths (cm) and angles (degrees) of the figure. */
    sides?: number[]; angles?: number[]; radius?: number; sweep?: number;
    cells?: number; tex?: string;
    /** The values that are to be written on the part: as the call gives them ("3cm", "90°") or as TeX. */
    shown: string[];
  };
}

const CM = 38;
const graph = (name: string, written: string, expr: string, box: [string, string, string, string], formula: string, range: string, shown: string[], mode?: string): Example => ({
  name, written, request: "グラフにする", tool: "insert_graph",
  arguments: { curves: [{ id: "f", expr, ...(mode && { mode }) }], graphViewBox: { xMin: box[0], xMax: box[1], yMin: box[2], yMax: box[3] } },
  expect: { readings: [formula, range], shown: ["O", ...shown] },
});
/** A polygon from its vertices in cm (y downwards on the paper), with the names, lengths and angles of the problem. */
const polygon = (name: string, written: string, vertices: [number, number][], sides: number[], angles: number[],
  notes: { vertexLabels?: string[]; sideLabels?: (string | null)[]; angleLabels?: (string | null)[] }): Example => ({
  name, written, request: "図にする", tool: "insert_shape",
  arguments: { kind: "polyline", closed: true, points: vertices.map(([x, y]) => ({ x: x * CM, y: y * CM })), ...notes },
  expect: { sides, angles, shown: [...(notes.vertexLabels ?? []).filter(Boolean), ...(notes.sideLabels ?? []), ...(notes.angleLabels ?? [])].filter((v): v is string => !!v) },
});
const formula = (name: string, written: string, tex: string): Example => ({
  name, written, request: "きれいな数式にする", tool: "insert_content", arguments: { markdown: `$$${tex}$$` }, expect: { tex, shown: [tex] },
});

export const EXAMPLES: Example[] = [
  graph("一次関数", "y=2x+1", "2*x+1", ["-3", "3", "-5", "7"], "y=2 x + 1", "-3\\le x\\le 3,\\ -5\\le y\\le 7", ["-\\frac{1}{2}", "1"]),
  graph("一次関数 (傾き負)", "y=-x/2+3", "-x/2+3", ["-2", "8", "-2", "5"], "y=-\\frac{x}{2} + 3", "-2\\le x\\le 8,\\ -2\\le y\\le 5", ["3", "6"]),
  graph("二次関数", "y=x²-2x", "x^2-2*x", ["-1", "3", "-2", "4"], "y=x^{2} - 2 x", "-1\\le x\\le 3,\\ -2\\le y\\le 4", ["(1,\\,-1)", "2"]),
  graph("二次関数 (頂点形)", "y=-(x-1)²+4", "-(x-1)^2+4", ["-2", "4", "-6", "5"], "y=-\\left(x - 1\\right)^{2} + 4", "-2\\le x\\le 4,\\ -6\\le y\\le 5", ["-1", "(1,\\,4)", "3"]),
  graph("二次関数 (平行移動)", "y=2(x+1)²-3", "2*(x+1)^2-3", ["-4", "2", "-4", "6"], "y=2 \\left(x + 1\\right)^{2} - 3", "-4\\le x\\le 2,\\ -4\\le y\\le 6", ["(-1,\\,-3)", "-1"]),
  graph("三次関数", "y=x³-3x", "x^3-3*x", ["-3", "3", "-5", "5"], "y=x^{3} - 3 x", "-3\\le x\\le 3,\\ -5\\le y\\le 5", ["(-1,\\,2)", "(1,\\,-2)"]),
  graph("分数関数", "y=1/x", "1/x", ["-4", "4", "-4", "4"], "y=\\frac{1}{x}", "-4\\le x\\le 4,\\ -4\\le y\\le 4", []),
  graph("無理関数", "y=√(x+2)", "sqrt(x+2)", ["-3", "6", "-1", "4"], "y=\\sqrt{x + 2}", "-3\\le x\\le 6,\\ -1\\le y\\le 4", ["-2"]),
  graph("指数関数", "y=2^x", "2^x", ["-3", "3", "-1", "8"], "y=2^{x}", "-3\\le x\\le 3,\\ -1\\le y\\le 8", ["1"]),
  graph("対数関数", "y=log₂x", "log(x)/log(2)", ["-1", "8", "-3", "4"], "y=\\frac{\\log\\left(x\\right)}{\\log\\left(2\\right)}", "-1\\le x\\le 8,\\ -3\\le y\\le 4", ["1"]),
  graph("三角関数 sin", "y=sin x (0≦x≦2π)", "sin(x)", ["0", "2*pi", "-1.5", "1.5"], "y=\\sin\\left(x\\right)", "0\\le x\\le 2 \\pi,\\ -1.5\\le y\\le 1.5", ["(\\frac{\\pi}{2},\\,1)", "\\pi", "(\\frac{3\\pi}{2},\\,-1)"]),
  graph("三角関数 cos", "y=2cos x", "2*cos(x)", ["-pi", "pi", "-2.5", "2.5"], "y=2 \\cos\\left(x\\right)", "-\\pi\\le x\\le \\pi,\\ -2.5\\le y\\le 2.5", ["-\\frac{\\pi}{2}", "(0,\\,2)", "\\frac{\\pi}{2}"]),
  graph("絶対値", "y=|x-2|", "abs(x-2)", ["-2", "6", "-1", "5"], "y=\\left|x - 2\\right|", "-2\\le x\\le 6,\\ -1\\le y\\le 5", ["2", "(2,\\,0)"]),
  graph("x を y で表す放物線", "x=y²", "y^2", ["-1", "5", "-3", "3"], "x=y^{2}", "-1\\le x\\le 5,\\ -3\\le y\\le 3", [], "xOfY"),
  polygon("直角三角形 3-4-5", "AB=3cm, BC=4cm, ∠B=90°", [[0, 0], [0, 3], [4, 3]], [3, 4, 5], [90, 36.87, 53.13],
    { vertexLabels: ["A", "B", "C"], sideLabels: ["3cm", "4cm", null], angleLabels: [null, "90°", null] }),
  polygon("正三角形", "1辺 4cm の正三角形", [[0, 3.4641], [4, 3.4641], [2, 0]], [4, 4, 4], [60, 60, 60], { sideLabels: ["4cm", null, null] }),
  polygon("二等辺三角形", "AB=AC=5cm, BC=6cm", [[3, 0], [0, 4], [6, 4]], [5, 6, 5], [73.74, 53.13, 53.13],
    { vertexLabels: ["A", "B", "C"], sideLabels: ["5cm", "6cm", "5cm"] }),
  polygon("30°・60°の直角三角形", "斜辺 4cm, ∠A=30°", [[0, 0], [0, 2], [3.4641, 2]], [2, 3.4641, 4], [90, 30, 60],
    { vertexLabels: ["", "", "A"], sideLabels: [null, null, "4cm"], angleLabels: [null, "90°", "30°"] }),
  polygon("直角二等辺三角形", "等辺 3cm", [[0, 0], [0, 3], [3, 3]], [3, 3, 4.2426], [90, 45, 45],
    { sideLabels: ["3cm", "3cm", null], angleLabels: [null, "90°", null] }),
  polygon("正方形", "1辺 3cm の正方形", [[0, 0], [3, 0], [3, 3], [0, 3]], [3, 3, 3, 3], [90, 90, 90, 90], { sideLabels: ["3cm", null, null, null] }),
  polygon("長方形", "縦 2cm 横 5cm", [[0, 0], [5, 0], [5, 2], [0, 2]], [5, 2, 5, 2], [90, 90, 90, 90], { sideLabels: ["5cm", "2cm", null, null] }),
  polygon("平行四辺形", "AB=4cm, AD=3cm, ∠A=60°", [[0, 2.598], [4, 2.598], [5.5, 0], [1.5, 0]], [4, 3, 4, 3], [60, 120, 60, 120],
    { vertexLabels: ["A", "B", "C", "D"], sideLabels: ["4cm", null, null, "3cm"], angleLabels: ["60°", null, null, null] }),
  { name: "円 (半径 2cm)", written: "半径 2cm の円", request: "図にする", tool: "insert_shape",
    arguments: { kind: "circle", r: 2 * CM, radiusLabel: "2cm" }, expect: { radius: 2, shown: ["2cm"] } },
  { name: "扇形 (中心角 90°)", written: "半径 3cm、中心角 90° の扇形", request: "図にする", tool: "insert_shape",
    arguments: { kind: "sector", r: 3 * CM, startAngleDeg: 0, endAngleDeg: 90, radiusLabel: "3cm", angleLabel: "90°" }, expect: { radius: 3, sweep: 90, shown: ["3cm", "90°"] } },
  { name: "座標平面と点", written: "A(1,2), B(3,-1) をとる", request: "グラフにする", tool: "insert_graph",
    arguments: { points: [{ id: "A", x: "1", y: "2", label: "A" }, { id: "B", x: "3", y: "-1", label: "B" }], graphViewBox: { xMin: "-1", xMax: "4", yMin: "-2", yMax: "3" } },
    expect: { readings: ["-1\\le x\\le 4,\\ -2\\le y\\le 3"], shown: ["O", "A", "B"] } },
  { name: "増減表 (三次関数)", written: "f(x)=x³-3x の増減", request: "表にする", tool: "insert_table",
    arguments: { kind: "variation", criticalPoints: ["-1", "1"], intervalSigns: ["+", "-", "+"], trends: ["up", "down", "up"], criticalValues: ["2", "-2"] },
    expect: { cells: 3, shown: ["-1", "1", "2", "-2"] } },
  { name: "増減表 (二次関数)", written: "f(x)=x²-2x の増減", request: "表にする", tool: "insert_table",
    arguments: { kind: "variation", criticalPoints: ["1"], intervalSigns: ["-", "+"], trends: ["down", "up"], criticalValues: ["-1"] },
    expect: { cells: 3, shown: ["1", "-1"] } },
  { name: "値の表", written: "x 0 1 2 / y 1 3 5", request: "表にする", tool: "insert_table",
    arguments: { kind: "plain", cells: [["x", "0", "1", "2"], ["y", "1", "3", "5"]] }, expect: { cells: 2, shown: ["0", "1", "2", "3", "5"] } },
  { name: "度数分布表", written: "階級 0-10 3人, 10-20 5人, 20-30 2人", request: "表にする", tool: "insert_table",
    arguments: { kind: "plain", cells: [["階級", "度数"], ["0以上10未満", "3"], ["10以上20未満", "5"], ["20以上30未満", "2"]] }, expect: { cells: 4, shown: ["3", "5", "2"] } },
  formula("解の公式", "x=-b±√(b²-4ac) / 2a", "x=\\frac{-b\\pm\\sqrt{b^2-4ac}}{2a}"),
  formula("因数分解", "x²-5x+6=(x-2)(x-3)", "x^2-5x+6=(x-2)(x-3)"),
  formula("加法定理", "sin(α+β)=sinαcosβ+cosαsinβ", "\\sin(\\alpha+\\beta)=\\sin\\alpha\\cos\\beta+\\cos\\alpha\\sin\\beta"),
  formula("等比数列の和", "S=a(1-r^n)/(1-r)", "S_n=\\frac{a(1-r^n)}{1-r}"),
  formula("定積分", "∫0→1 x² dx = 1/3", "\\int_0^1 x^2\\,dx=\\frac{1}{3}"),
  formula("極限", "lim x→0 sinx/x = 1", "\\lim_{x\\to 0}\\frac{\\sin x}{x}=1"),
  formula("ベクトルの内積", "a・b=|a||b|cosθ", "\\vec{a}\\cdot\\vec{b}=|\\vec{a}||\\vec{b}|\\cos\\theta"),
];
