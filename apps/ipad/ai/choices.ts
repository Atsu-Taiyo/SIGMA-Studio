/**
 * The requests offered before the first question: always the way to solve it, then those that fit what the
 * selection seems to hold (read on the iPad, `sigma-question-text`), then the hint and the mistakes. At most four.
 * What cannot go into the note (a whiteboard has no body) is not offered.
 */
export type Choice = "solve" | "graph" | "figure" | "formula" | "hint" | "mistakes";

const GRAPH = /(?:^|[^a-z])(?:y|f\s*\(\s*x\s*\))\s*=|グラフ|関数|放物線|漸近線|接線/i;
const FIGURE = /三角形|四角形|△|∠|円|半径|直径|弧|扇形|辺|角|[0-9]\s*(?:cm|°)|度|垂直|平行|図形|正方形|長方形/;
const MATH = /[=＝+＋\-−×÷^√∫Σπ]|\d\s*[a-z]|[a-z]\s*[0-9²³]|sin|cos|tan|log|lim/i;

export function choicesFor(text: string | undefined, { insert = true } = {}): Choice[] {
  const read = (text ?? "").normalize("NFKC");
  const fits: Choice[] = !insert || !read.trim() ? [] : [
    ...GRAPH.test(read) ? ["graph" as const] : [],
    ...FIGURE.test(read) ? ["figure" as const] : [],
    ...MATH.test(read) ? ["formula" as const] : [],
  ];
  return (["solve", ...fits, "hint", "mistakes"] as Choice[]).slice(0, 4);
}
