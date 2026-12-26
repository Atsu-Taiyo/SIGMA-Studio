import { BOOK_MATH_FONT_FAMILY } from "@/lib/reference-book-box-styles";

import { GOTHIC, MINCHO, mathDigits, TemplateBuilder, type OfficialTemplateBuild, runningRegion, templateDocument } from "./build";

/**
 * 京大型 (理系の数学) の問題冊子。大学が公開している令和8年度の問題冊子 PDF から寸法を測った
 * (https://www.kyoto-u.ac.jp/ja/admissions/undergrad/past-eq/r8-eq)。写したのは組み方だけで、問題は自作。
 *
 * 紙は B5 (182×257mm)。1ページに3問を続けて置く。番号は左の余白側に張り出した 7.5mm 角の細い枠に縦長のゴシックの数字、
 * 配点はその行の右端。本文は明朝 10pt・行送り 7.05mm で、枠の下 1.3mm から番号の枠の右端 (左から 30.6mm) に
 * 揃えて始める。句読点は「，．」、和文と欧文・数式の間は四分アキ。最後のページの下の方に、ゴシックで
 * 「問題は，このページで終わりである。」、ページ番号は「—　1　—」。
 */

const LINE = "2";
/** 和文と欧文・数式の間の四分アキ (冊子と同じ。ふつうの空白より狭い)。 */
const QUARTER = "\u2005";

/**
 * 和文の字と数式 (`$…$`) の境に四分アキを入れる。句読点・括弧・空白の隣には入れない。
 */
function withQuarterSpaces(source: string): string {
  const parts = source.split(/(\$[^$]+\$)/u);
  const japanese = (char: string | undefined) => char !== undefined && /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]/u.test(char);
  return parts.map((part, index) => {
    if (part.startsWith("$")) return part;
    const before = index > 0 && japanese(part[0]) ? QUARTER : "";
    const after = index < parts.length - 1 && japanese(part.at(-1)) ? QUARTER : "";
    return `${before}${part}${after}`;
  }).join("");
}
const NUMBER_BOX_PX = 28.4;
/**
 * 番号の数字。冊子は和文ゴシックの半角数字のような、縦に長くて丸い形 (高さ 3.56mm、幅 2.0〜2.2mm)。
 * 同梱の書体のうち、幅・太さ・高さがいちばん近いのが KaTeX のサンセリフ。数式のために常に読み込んでいるので、
 * OS の書体と違い、アプリ・PDF・公開ページのどれでも同じ形になる。
 */
const NUMBER_FONT = `KaTeX_SansSerif, ${GOTHIC}`;

export function createKyodaiTemplate(): OfficialTemplateBuild {
  const b = new TemplateBuilder("tpl_kyodai", { font: MINCHO, size: 10 }, BOOK_MATH_FONT_FAMILY);
  const body = (source: string, spaceAfterPx?: number) => b.p(withQuarterSpaces(mathDigits(source)), { lineHeight: LINE, spaceAfterPx });
  const display = (source: string) => b.p(`　　　　　${source}`, { lineHeight: LINE, spaceAfterPx: 14 });
  const problem = (points: number, prompt: Parameters<typeof b.problem>[0]["prompt"], options: { breakBefore?: boolean; spaceAfterPx?: number } = {}) => b.problem({
    breakBefore: options.breakBefore,
    // 配点は番号の枠の中ほどの高さ。冊子は数字が本文より少し大きい (括弧と「点」は本文と同じ)。
    lead: [b.p([b.text("("), b.text(`${points}`, { size: 10.5 }), b.text(" 点)")].map((run) => ({ ...run, baselineShiftPx: -13 })), { align: "right", lineHeight: "1" })],
    prompt,
    numbering: {
      enabled: true, fontSize: 15, fontFamily: NUMBER_FONT, fontWeight: 400, textOffsetYPx: 2,
      widthPx: NUMBER_BOX_PX, heightPx: NUMBER_BOX_PX, borderWidthPx: 1.4, borderRadiusPx: 0, gapPx: 0, offsetYPx: 7.7,
    },
    // 本文は配点の行のすぐ下から始まる。枠はその行より背が高いので、下へずらして本文の 1.3mm 上で終わらせる
    // (配点は文字だけ下げてある)。行の高さを 1 より詰めた版でサムネイルを描く間に画面が止まったことがあるが、
    // 行の高さが原因とは確認できなかった (0.8 と 1 で、ページ割りの計算回数にも、固まる長さにも差は見られなかった)。
    // 余白を書かないと上下に既定の 8px が入り、配点を下げた分だけ本文も下がる。
    layout: { lead: { marginTopPx: 0, marginBottomPx: 6, paddingPx: { top: 0, right: 0, bottom: 0, left: 0 } }, prompt: { marginTopPx: 0, marginBottomPx: options.spaceAfterPx ?? 46, paddingPx: { top: 0, right: 0, bottom: 0, left: NUMBER_BOX_PX } } },
  });

  const problems = [
    problem(30, [
      body("　$a$は正の実数とする．$x>0$において定義された関数を", 14),
      display("$f(x)=\\dfrac{\\log x}{x^{a}}$"),
      body("とおく．曲線$y=f(x)$の変曲点の$x$座標が$e^2$であるとき，$a$の値と$f(x)$の最大値を求めよ．ただし，$\\log x$は自然対数，$e$は自然対数の底とする．"),
    ]),
    problem(30, [
      body("　三角形$\\mathrm{ABC}$は$\\mathrm{AB}=4$，$\\mathrm{AC}=3$，$\\angle\\mathrm{BAC}=60^\\circ$を満たすとし，その外心を$\\mathrm{O}$とする．$\\overrightarrow{\\mathrm{AO}}\\;=\\;s\\,\\overrightarrow{\\mathrm{AB}}\\;+\\;t\\,\\overrightarrow{\\mathrm{AC}}$を満たす実数$s$，$t$を求めよ．また，直線$\\mathrm{AO}$と辺$\\mathrm{BC}$の交点を$\\mathrm{D}$とするとき，$\\mathrm{BD}:\\mathrm{DC}$を求めよ．"),
    ]),
    problem(35, [
      body("　$n$は正の整数とする．整数", 10),
      display("$N=n^4+324$"),
      body("は素数でないことを示せ．また，$N$が5の倍数でないのは，$n$が5の倍数のときに限ることを示せ．"),
    ]),
    problem(35, [
      body("　$n$は2以上の整数とする．1個のさいころを$n$回投げるとき，出た目の積が4の倍数となる確率を$p_n$とする．$p_n$を求めよ．また，$1-p_n<\\dfrac{1}{100}$を満たす最小の$n$を求めよ．"),
    ], { breakBefore: true }),
    problem(35, [
      body("　曲線$y=\\dfrac{1}{1+x^2}$と$x$軸，$y$軸および直線$x=1$で囲まれた部分を$D$とする．$D$を$x$軸のまわりに1回転してできる立体の体積を$V_1$，$D$を$y$軸のまわりに1回転してできる立体の体積を$V_2$とする．$V_1$と$V_2$を求め，その大小を比べよ．ただし，$\\pi<3.15$，$\\log 2>0.69$であることを用いてよい．"),
    ]),
    problem(35, [
      body("　複素数$z$が$|z|=1$を満たしながら動くとき，$w=z+\\dfrac{1}{2z}$とおく．複素数平面上で点$w$が描く図形を図示せよ．また，$|w-1|$の最小値を求めよ．"),
    ], { spaceAfterPx: 282 }),
  ];

  const closing = b.p([b.text("問題は，このページで終わりである。", { font: GOTHIC, size: 14 })], { align: "center" });

  const tags = ["京大", "入試", "二次試験", "記述式"];
  b.part("problem", { name: "京大型 大問", description: "左に張り出した四角い番号と，右端の配点", tags }, problems[1]!);

  return {
    parts: b.parts,
    document: templateDocument({
      docId: "official_template_kyodai",
      title: "京大型 数学 問題冊子",
      pageLayout: {
        preset: "B5",
        pageSize: { widthMm: 182, heightMm: 257 },
        marginsMm: { top: 23.7, right: 24.5, bottom: 27, left: 22.9 },
        footer: runningRegion([b.p([b.text("—　{page}　—", { size: 9 })], { align: "center" })], { heightMm: 8, offsetMm: 18 }),
      },
      content: [...problems, closing],
    }),
  };
}
