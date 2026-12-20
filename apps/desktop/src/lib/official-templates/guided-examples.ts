import type { LayoutSectionChildBlock, ProblemAreaBlock } from "@/features/document";
import { BOOK_MATH_FONT_FAMILY } from "@/lib/reference-book-box-styles";

import { GOTHIC, MINCHO, NUMERAL, TemplateBuilder, type OfficialTemplateBuild, exampleNumbering, ruleFrame, runningRegion, templateDocument } from "./build";

/**
 * 例題ごとに、解く前の指針と、解いた後の練習が付く A5 の紙面。1 例題で 1 ページ。
 * 問題文は赤い細罫の問題枠、解答の右に縦罫で仕切った補足。指針と解答は見出しの文字だけで分ける。
 */

const ACCENT = "#c9302c";

export function createGuidedExamplesTemplate(): OfficialTemplateBuild {
  const b = new TemplateBuilder("tpl_guided", { font: MINCHO, size: 9 }, BOOK_MATH_FONT_FAMILY);
  const frame = ruleFrame(ACCENT);
  const line = (source: string) => b.p(source, { lineHeight: "1.6" });
  const label = (text: string) => b.p([b.text(text, { font: GOTHIC, bold: true, color: ACCENT, size: 9.5 })], { lineHeight: "1.6" });
  const strong = (source: string) => b.rich(source, { font: GOTHIC, bold: true, color: ACCENT });
  const heading = (title: string, level: number) => b.p([
    b.text(`${title}　`, { font: GOTHIC, bold: true, size: 11 }),
    b.text("★".repeat(level), { font: GOTHIC, color: ACCENT, size: 8 }),
    b.text("★".repeat(5 - level), { font: GOTHIC, color: "#c8c4c4", size: 8 }),
  ], { spaceAfterPx: 4 });
  const note = (source: string) => b.p(b.rich(source, { size: 8 }), { lineHeight: "1.5", spaceAfterPx: 4 });
  const answer = (body: LayoutSectionChildBlock[], notes: LayoutSectionChildBlock[]) => b.columns([body, notes], {
    widths: [0.77, 0.23], gapMm: 4, rule: { style: "solid", widthPx: 0.8, color: "#9a9a9a" }, spaceAfterPx: 12,
  });
  /** 練習は独立した問題にして、生徒用の出力にも残す。 */
  const practice = (blocks: ProblemAreaBlock[], solution: ProblemAreaBlock[]) => b.problem({
    prompt: [{ type: "divider", id: b.id("rule"), spaceAfterPx: 4 }, label("練習"), ...blocks],
    solution,
  });

  const problem1 = b.problem({
    numbering: exampleNumbering(),
    frame,
    lead: [heading("絶対値を含む不等式", 3)],
    prompt: [
      line("次の不等式を解け。"),
      b.list(["$|x-3|<2x$", "$|x+1|+|x-2|\\leqq 5$"], { markerStyle: "paren" }),
    ],
    hints: [
      label("指針"),
      b.p([b.text("絶対値を含む不等式は，絶対値の中の式の符号で "), ...strong("場合に分ける"), b.text("。それぞれの場合で，分けた条件との共通範囲をとる。")], { lineHeight: "1.6", spaceAfterPx: 6 }),
    ],
    solution: [
      label("解答"),
      answer([
        b.list([
          {
            text: "$x-3$ の符号で，2つの場合に分ける。",
            body: [
              b.list([
                "$x\\geqq 3$ のとき，$x-3<2x$ の解は $x\\geqq 3$",
                "$x<3$ のとき，$-x+3<2x$ の解は $1<x<3$",
              ], { markerStyle: "parenLowerRoman" }),
              b.p([...b.rich("(i)，(ii) を合わせて　"), b.math("x>1", { bold: true })], { lineHeight: "1.6", spaceAfterPx: 6 }),
            ],
          },
          {
            text: "$x+1$ と $x-2$ の符号で，3つの場合に分ける。",
            body: [
              b.list([
                "$x<-1$ のとき，$-2x+1\\leqq 5$ の解は $-2\\leqq x<-1$",
                "$-1\\leqq x<2$ のとき，$3\\leqq 5$ はつねに成り立つ。",
                "$2\\leqq x$ のとき，$2x-1\\leqq 5$ の解は $2\\leqq x\\leqq 3$",
              ], { markerStyle: "parenLowerRoman" }),
              b.p([...b.rich("(i)〜(iii) を合わせて　"), b.math("-2\\leqq x\\leqq 3", { bold: true })], { lineHeight: "1.6" }),
            ],
          },
        ], { markerStyle: "paren" }),
      ], [
        note("場合分けの条件を必ず確認する。"),
        note("解は，分けた条件との共通範囲をとる。"),
        note("最後に，場合ごとの範囲を合わせる。"),
      ]),
    ],
  });
  const practice1 = practice(
    [line("次の不等式を解け。"), b.columns([
      [b.list(["$|2x-1|<x+4$"], { markerStyle: "paren" })],
      [b.list(["$|x|+|x-3|>5$"], { markerStyle: "paren", start: 2 })],
    ], { gapMm: 4 })],
    [b.p([b.text("答　", { font: GOTHIC, bold: true, color: ACCENT }), ...b.rich("(1) $-1<x<5$　　(2) $x<-1,\\ 4<x$")], { lineHeight: "1.6" })],
  );

  const problem2 = b.problem({
    breakBefore: true,
    numbering: exampleNumbering(),
    frame,
    lead: [heading("2次方程式の実数解の個数", 2)],
    prompt: [
      line("2次方程式 $x^2+mx+m+3=0$ について，次の条件を満たす定数 $m$ の値，または値の範囲を求めよ。"),
      b.list(["異なる2つの実数解をもつ。", "重解をもつ。また，そのときの重解を求めよ。"], { markerStyle: "paren" }),
    ],
    hints: [
      label("指針"),
      line("$ax^2+bx+c=0$ の実数解の個数は，判別式 $D=b^2-4ac$ の符号で決まる。"),
      b.p(strong("異なる2つの実数解をもつ $\\iff D>0$"), { align: "center", lineHeight: "1.6" }),
      b.p(strong("重解をもつ $\\iff D=0$"), { align: "center", lineHeight: "1.6" }),
      b.p("重解は $x=-\\dfrac{b}{2a}$ で求められる。", { lineHeight: "1.8", spaceAfterPx: 8 }),
    ],
    solution: [
      label("解答"),
      answer([
        line("判別式を $D$ とすると"),
        b.p("$D=m^2-4(m+3)=(m+2)(m-6)$", { align: "center", lineHeight: "1.8" }),
        b.list([
          { text: "$D>0$ から　$(m+2)(m-6)>0$", body: [b.p([b.text("よって　"), b.math("m<-2,\\ 6<m", { bold: true })], { lineHeight: "1.6", spaceAfterPx: 6 })] },
          {
            text: "$D=0$ から　$m=-2,\\ 6$",
            body: [
              b.p("重解は $x=-\\dfrac{m}{2}$ であるから", { lineHeight: "1.8" }),
              b.p([...b.rich("$m=-2$ のとき $x=1$", { font: GOTHIC, bold: true })], { lineHeight: "1.6" }),
              b.p([...b.rich("$m=6$ のとき $x=-3$", { font: GOTHIC, bold: true })], { lineHeight: "1.6" }),
            ],
          },
        ], { markerStyle: "paren" }),
      ], [
        note("$m^2-4m-12$ を因数分解する。"),
        note("$m=-2$ のとき，方程式は $(x-1)^2=0$"),
        note("$m=6$ のとき，方程式は $(x+3)^2=0$"),
      ]),
    ],
  });
  const practice2 = practice(
    [line("2次方程式 $x^2-2kx+k+6=0$ が実数解をもたない定数 $k$ の値の範囲を求めよ。")],
    [b.p([b.text("答　", { font: GOTHIC, bold: true, color: ACCENT }), ...b.rich("$\\dfrac{D}{4}=k^2-k-6=(k+2)(k-3)<0$ から　$-2<k<3$")], { lineHeight: "1.8" })],
  );

  const tags = ["例題", "指針", "練習", "解説"];
  b.part("example", { name: "例題　指針と補足つき", description: "赤い細罫の問題枠に、指針と、補足を右に添えた解答が付く例題", tags }, problem1);
  b.part("practice", { name: "練習　例題の下に置く問題", description: "区切り線の下に置く、答えの付いた確認問題", tags }, practice1);

  return {
    parts: b.parts,
    document: templateDocument({
      docId: "official_template_guided_examples",
      title: "例題ページ　指針と練習つき",
      pageLayout: {
        pageSize: { widthMm: 148, heightMm: 210 },
        marginsMm: { top: 16, right: 13, bottom: 13, left: 15 },
        header: runningRegion([b.p([b.text("{page}", { font: NUMERAL, size: 10 })])], { heightMm: 6, offsetMm: 6 }),
      },
      content: [problem1, practice1, problem2, practice2],
    }),
  };
}
