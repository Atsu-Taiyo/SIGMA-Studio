import { GOTHIC, MINCHO, mathDigits, TemplateBuilder, type OfficialTemplateBuild, runningRegion, templateDocument } from "./build";

/**
 * 東大型 (理科の数学) の問題冊子。大学が公開している令和8年度前期日程の問題冊子 PDF から寸法を測った
 * (https://www.u-tokyo.ac.jp/ja/admissions/undergraduate/r8_exam.html)。写したのは組み方だけで、問題は自作。
 *
 * 紙は B5 (182×257mm)、左右の余白は 13.5mm。1問を1ページに置き、見出しは中央に2字ずつ空けた
 * 「第　１　問」。本文は明朝 11.5pt・行送り 7.5mm、設問 (1) (2) の間は 11mm。問題の下は余白のまま残す。
 */

const LINE = "1.85";

export function createTodaiTemplate(): OfficialTemplateBuild {
  const b = new TemplateBuilder("tpl_todai", { font: MINCHO, size: 11.5 });
  const heading = (number: string) => b.p([b.text(`第　　${number}　　問`, { font: GOTHIC, bold: true, size: 11.5 })], { align: "center", spaceAfterPx: 27 });
  const body = (source: string, spaceAfterPx = 13) => b.p(mathDigits(source), { lineHeight: LINE, spaceAfterPx });
  const display = (source: string, spaceAfterPx = 15) => b.p(source, { align: "center", lineHeight: LINE, spaceAfterPx });
  /** (1) (2) の設問。間に式が入るときは、リストを分けて番号を続ける。 */
  const items = (sources: string[], start = 1) => b.list(sources.map(mathDigits), { markerStyle: "paren", start, itemSpaceAfterPx: 13 });
  const problem = (number: string, prompt: Parameters<typeof b.problem>[0]["prompt"], breakBefore = true) =>
    b.problem({ breakBefore, lead: [heading(number)], prompt });

  const problems = [
    problem("１", [
      body("　正の整数 $n$ に対し，"),
      display("$\\displaystyle I_n=\\int_{0}^{1}x^ne^{-x}\\,dx$"),
      body("とおく。ただし，$e$ は自然対数の底とする。", 15),
      items([
        "$I_{n+1}$ を $I_n$ と $n$ を用いて表せ。",
        "次の不等式を示せ。",
      ]),
      display("$\\displaystyle\\frac{1}{(n+1)e}<I_n<\\frac{1}{ne}$"),
      items(["極限 $\\displaystyle\\lim_{n\\to\\infty}nI_n$ を求めよ。"], 3),
    ], false),
    problem("２", [
      body("　座標平面上の放物線 $C:y=x^2$ 上に，次の条件を満たす2点 $\\mathrm{P}$，$\\mathrm{Q}$ をとる。", 13),
      body("　　条件：　線分 $\\mathrm{PQ}$ と $C$ で囲まれる部分の面積は $\\dfrac{4}{3}$ である。", 13),
      body("ただし，$\\mathrm{P}$ の $x$ 座標は $\\mathrm{Q}$ の $x$ 座標より小さいものとする。", 15),
      items([
        "$\\mathrm{P}$，$\\mathrm{Q}$ の $x$ 座標をそれぞれ $p$，$q$ とするとき，$q-p$ の値を求めよ。",
        "$\\mathrm{P}$，$\\mathrm{Q}$ が条件を満たしながら動くとき，線分 $\\mathrm{PQ}$ の中点 $\\mathrm{M}$ の軌跡を求めよ。",
        "$\\mathrm{P}$，$\\mathrm{Q}$ が条件を満たしながら動くとき，線分 $\\mathrm{PQ}$ が通過する範囲を図示せよ。",
      ]),
    ]),
    problem("３", [
      body("　数直線上の動点 $\\mathrm{P}$ は，はじめ原点にある。1枚の硬貨を投げるたびに，$\\mathrm{P}$ は，表が出れば正の向きに1だけ，裏が出れば正の向きに2だけ進む。この試行を限りなく続けるとき，$\\mathrm{P}$ が座標 $n$ の点に止まる確率を $p_n$ とする。ただし，$n$ は正の整数とする。", 15),
      items([
        "$p_1$，$p_2$，$p_3$ を求めよ。",
        "$p_n$ を $n$ を用いて表せ。",
        "$\\mathrm{P}$ が座標 $n$ の点と座標 $2n$ の点の少なくとも一方に止まる確率を $q_n$ とする。極限 $\\displaystyle\\lim_{n\\to\\infty}q_n$ を求めよ。",
      ]),
    ]),
    problem("４", [
      body("　正の整数 $n$ に対し，$a_n=2^n+n^2$ とおく。", 15),
      items([
        "$a_n$ が3の倍数となるような $n$ をすべて求めよ。",
        "$a_n$ が素数ならば，$n=1$ であるか，または $n$ を6で割った余りは3であることを示せ。",
        "どのような $n$ に対しても，$a_n$ は7の倍数でないことを示せ。",
      ]),
    ]),
  ];

  const calculation = [
    b.p([b.text("計　算　用　紙", { size: 14 })], { align: "center", breakBefore: true, spaceAfterPx: 30 }),
  ];

  const tags = ["東大", "入試", "二次試験", "記述式"];
  b.part("problem", { name: "東大型 大問", description: "中央の「第　１　問」と (1) (2) の設問", tags }, problems[0]!);

  return {
    parts: b.parts,
    document: templateDocument({
      docId: "official_template_todai",
      title: "東大型 数学 問題冊子",
      pageLayout: {
        preset: "B5",
        pageSize: { widthMm: 182, heightMm: 257 },
        marginsMm: { top: 26, right: 13.5, bottom: 27, left: 13.5 },
        footer: runningRegion([b.p([b.text("— {page} —", { size: 10 })], { align: "center" })], { heightMm: 8, offsetMm: 18 }),
      },
      content: [...problems, ...calculation],
    }),
  };
}
