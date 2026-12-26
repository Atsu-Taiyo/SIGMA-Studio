import type { CustomFrame, LayoutSectionChildBlock } from "@/features/document";
import { BOOK_MATH_FONT_FAMILY } from "@/lib/reference-book-box-styles";

import { GOTHIC, MINCHO, NUMERAL, TemplateBuilder, type OfficialTemplateBuild, exampleNumbering, ruleFrame, runningRegion, templateDocument } from "./build";

/**
 * 易しい「例」で手順を覚え、条件を足した「例題」へ進む A5 の紙面。1 問で 1 ページ。
 * 問題枠と見出しの色で段階を分ける (例は青、例題は赤)。指針の最後の 1 行に、覚える方針を太字で置く。
 */

const STEPS = {
  basic: { label: "例", color: "#4b5096" },
  standard: { label: "例題", color: "#b8433a" },
} as const;

type Step = keyof typeof STEPS;

const FRAMES: Record<Step, CustomFrame> = {
  basic: ruleFrame(STEPS.basic.color),
  standard: ruleFrame(STEPS.standard.color),
};

export function createSteppedExamplesTemplate(): OfficialTemplateBuild {
  const b = new TemplateBuilder("tpl_stepped", { font: MINCHO, size: 9 }, BOOK_MATH_FONT_FAMILY);
  const line = (source: string) => b.p(source, { lineHeight: "1.6" });
  const bold = (source: string, color?: string) => b.rich(source, { font: GOTHIC, bold: true, ...(color ? { color } : {}) });
  const label = (step: Step, text: string) => b.p([b.text(text, { font: GOTHIC, bold: true, color: STEPS[step].color, size: 9.5 })], { lineHeight: "1.6" });
  const heading = (step: Step, title: string) => b.p([
    b.text(`${STEPS[step].label}　`, { font: GOTHIC, bold: true, color: STEPS[step].color, size: 11 }),
    b.text(title, { font: GOTHIC, bold: true, size: 11 }),
  ], { spaceAfterPx: 4 });
  const rule = (step: Step, source: string) => b.p(bold(source, STEPS[step].color), { align: "center", lineHeight: "1.8", spaceAfterPx: 8 });
  const note = (source: string) => b.p(b.rich(source, { size: 8 }), { lineHeight: "1.5", spaceAfterPx: 4 });
  const answer = (body: LayoutSectionChildBlock[], notes: LayoutSectionChildBlock[]) => b.columns([body, notes], {
    widths: [0.72, 0.28], gapMm: 5, rule: { style: "solid", widthPx: 0.8, color: "#9a9a9a" }, spaceAfterPx: 12,
  });

  const problem1 = b.problem({
    numbering: exampleNumbering(),
    frame: FRAMES.basic,
    lead: [heading("basic", "2次関数の最大・最小")],
    prompt: [
      line("次の関数に最大値，最小値があれば，それを求めよ。"),
      b.list(["$y=2x^2-8x+5$", "$y=-\\dfrac{1}{2}x^2+3x-1$"], { markerStyle: "paren", itemSpaceAfterPx: 3 }),
    ],
    hints: [
      label("basic", "指針"),
      line("定義域は実数全体であるから，グラフの頂点と，上に凸か下に凸かだけで決まる。"),
      b.p([...bold("下に凸"), b.text(" の放物線は，頂点で最小。最大値はない。")], { lineHeight: "1.6" }),
      b.p([...bold("上に凸"), b.text(" の放物線は，頂点で最大。最小値はない。")], { lineHeight: "1.6" }),
      rule("basic", "2次式は，基本形 $y=a(x-p)^2+q$ に直す"),
    ],
    solution: [
      label("basic", "解答"),
      answer([
        b.list([
          {
            text: "$y=2x^2-8x+5=2(x-2)^2-3$",
            body: [
              line("グラフは下に凸で，頂点は点 $(2,\\,-3)$"),
              b.p([b.text("よって　"), ...bold("$x=2$ で最小値 $-3$，最大値はない。")], { lineHeight: "1.6", spaceAfterPx: 8 }),
            ],
          },
          {
            text: "$y=-\\dfrac{1}{2}x^2+3x-1=-\\dfrac{1}{2}(x-3)^2+\\dfrac{7}{2}$",
            body: [
              b.p("グラフは上に凸で，頂点は点 $\\left(3,\\,\\dfrac{7}{2}\\right)$", { lineHeight: "2" }),
              b.p([b.text("よって　"), ...bold("$x=3$ で最大値 $\\dfrac{7}{2}$，最小値はない。")], { lineHeight: "2" }),
            ],
          },
        ], { markerStyle: "paren" }),
      ], [
        note("係数 $2$ でくくる。"),
        note("値がないときは「〜はない」と必ず答える。"),
        note("$-\\dfrac{1}{2}(x^2-6x)-1$ として平方完成する。"),
      ]),
    ],
  });
  /** 練習は独立した問題にして、生徒用の出力にも残す。 */
  const practice = (step: Step, source: string, solution: string[]) => b.problem({
    prompt: [{ type: "divider", id: b.id("rule"), spaceAfterPx: 4 }, label(step, "練習"), line(source)],
    solution: solution.map((item) => b.p(item, { lineHeight: "1.6" })),
  });
  const practice1 = practice("basic", "関数 $y=3x^2+6x-1$ に最大値，最小値があれば，それを求めよ。", [
    "$y=3(x+1)^2-4$ から，$x=-1$ で最小値 $-4$，最大値はない。",
  ]);

  const problem2 = b.problem({
    breakBefore: true,
    numbering: exampleNumbering(),
    frame: FRAMES.standard,
    lead: [heading("standard", "条件つきの最大・最小")],
    prompt: [
      line("変数 $x$，$y$ が条件 $x+2y=4$ を満たすとき，次のものを求めよ。"),
      b.list(["$x^2+y^2$ の最小値", "$x\\geqq 0$，$y\\geqq 0$ のとき，$xy$ の最大値"], { markerStyle: "paren" }),
    ],
    hints: [
      label("standard", "指針"),
      line("条件の式から $x=4-2y$ として代入すると，$y$ だけの2次関数になり，前のページの例と同じように解ける。"),
      line("消去した文字 $x$ の条件は，残る文字 $y$ の範囲に直しておく。"),
      rule("standard", "条件の式は，文字を減らすために使う"),
    ],
    solution: [
      label("standard", "解答"),
      answer([
        line("$x+2y=4$ から　$x=4-2y$"),
        b.list([
          {
            text: "$x^2+y^2=(4-2y)^2+y^2=5y^2-16y+16$",
            body: [
              b.p("$=5\\left(y-\\dfrac{8}{5}\\right)^2+\\dfrac{16}{5}$", { align: "center", lineHeight: "2" }),
              b.p([b.text("よって　"), ...bold("$x=\\dfrac{4}{5}$，$y=\\dfrac{8}{5}$ のとき最小値 $\\dfrac{16}{5}$")], { lineHeight: "2", spaceAfterPx: 8 }),
            ],
          },
          {
            text: "$x\\geqq 0$ から $4-2y\\geqq 0$　よって　$0\\leqq y\\leqq 2$",
            body: [
              line("$xy=(4-2y)y=-2(y-1)^2+2$"),
              line("$0\\leqq y\\leqq 2$ において，$y=1$ で最大となる。"),
              b.p([b.text("よって　"), ...bold("$x=2$，$y=1$ のとき最大値 $2$")], { lineHeight: "1.6" }),
            ],
          },
        ], { markerStyle: "paren" }),
      ], [
        note("$x$ を消去すると分数が出ない。"),
        note("$y$ の値から $x$ の値も求める。"),
        note("$y\\geqq 0$ と合わせて範囲を決める。"),
      ]),
    ],
  });
  const practice2 = practice("standard", "$2x+y=3$，$0\\leqq x\\leqq 2$ のとき，$x^2-y^2$ の最大値と最小値を求めよ。", [
    "$y=3-2x$ から　$x^2-y^2=-3(x-2)^2+3$",
    "よって，$x=2$，$y=-1$ で最大値 $3$，$x=0$，$y=3$ で最小値 $-9$",
  ]);

  const tags = ["例題", "例", "段階", "解説"];
  b.part("basic", { name: "例　手順を覚える問題", description: "青い細罫の問題枠に、指針と補足つきの解答が付く易しい例", tags }, problem1);
  b.part("standard", { name: "例題　例の次に解く問題", description: "赤い細罫の問題枠に、指針と補足つきの解答が付く例題", tags }, problem2);

  return {
    parts: b.parts,
    document: templateDocument({
      docId: "official_template_stepped_examples",
      title: "例題ページ　例から例題へ",
      pageLayout: {
        pageSize: { widthMm: 148, heightMm: 210 },
        marginsMm: { top: 16, right: 13, bottom: 13, left: 15 },
        header: runningRegion([b.p([b.text("{page}", { font: NUMERAL, bold: true, size: 11 })])], { heightMm: 6, offsetMm: 6 }),
      },
      content: [problem1, practice1, problem2, practice2],
    }),
  };
}
