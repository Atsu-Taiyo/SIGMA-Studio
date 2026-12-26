import type { LayoutSectionChildBlock, ProblemAreaBlock } from "@/features/document";
import { FRAME_PRESETS } from "@/lib/frame-presets";
import { BOOK_MATH_FONT_FAMILY, INK_EXAMPLE_COLORS, inkKeypointFrame, inkKeypointTitle } from "@/lib/reference-book-box-styles";

import { GOTHIC, MINCHO, TemplateBuilder, type OfficialTemplateBuild, customFrame, exampleNumbering, runningRegion, templateDocument } from "./build";

/**
 * 考え方から入り、解き終わりに要点を 1 つだけ覚える A5 の紙面。1 例題で 1 ページ。色はほぼ黒だけ。
 * 囲み枠 (box) は、解答から切り離して見返す「要点」だけに使う。
 */

const { pinkMark: MARK } = INK_EXAMPLE_COLORS;

const FRAME = customFrame(
  FRAME_PRESETS.find((preset) => preset.id === "rounded-ink")!.drawing.svg,
  { slice: 24, borderPx: 10, paddingPx: 4 },
);

export function createKeypointExamplesTemplate(): OfficialTemplateBuild {
  const b = new TemplateBuilder("tpl_keypoint", { font: MINCHO, size: 9 }, BOOK_MATH_FONT_FAMILY);
  const line = (source: string) => b.p(source, { lineHeight: "1.6" });
  const label = (text: string) => b.p([b.text(text, { font: GOTHIC, bold: true, size: 9.5 })], { lineHeight: "1.6" });
  const heading = (title: string) => b.p([b.text(title, { font: GOTHIC, bold: true, size: 11 })], { spaceAfterPx: 4 });
  const mark = (source: string) => b.rich(source, { background: MARK });
  const note = (source: string) => b.p(b.rich(source, { size: 8 }), { lineHeight: "1.5", spaceAfterPx: 4 });
  const answer = (body: LayoutSectionChildBlock[], notes: LayoutSectionChildBlock[]) => b.columns([body, notes], {
    widths: [0.71, 0.29], gapMm: 5, rule: { style: "solid", widthPx: 0.8, color: "#6b6767" }, spaceAfterPx: 10,
  });
  /** 組み込みの「要点（黒い札の枠）」と同じ箱。 */
  const keypoint = (source: string) => b.box(
    inkKeypointFrame(),
    [b.p(b.rich(source, { bold: true, font: GOTHIC, size: 10 }), { lineHeight: "1.6" })],
    { styleId: "focus-gold-focus", title: inkKeypointTitle("要点"), spaceAfterPx: 10 },
  );
  /** 練習は独立した問題にして、生徒用の出力にも残す。 */
  const practice = (blocks: ProblemAreaBlock[], solution: string) => b.problem({
    prompt: [label("練習"), ...blocks],
    solution: [b.p([b.text("答　", { font: GOTHIC, bold: true }), ...b.rich(solution)], { lineHeight: "1.6" })],
  });

  const problem1 = b.problem({
    numbering: exampleNumbering(),
    frame: FRAME,
    lead: [heading("多項式の加法・減法")],
    prompt: [
      b.list([
        "$A=3x^2-2x+1$，$B=x^2+4x-5$ のとき，$2A-3B$ を計算せよ。",
        "$A=x^2-xy+2y^2$，$B=2x^2+xy-y^2$ のとき，等式 $X+A=3(X-B)$ を満たす多項式 $X$ を求めよ。",
      ], { markerStyle: "paren", itemSpaceAfterPx: 2 }),
    ],
    hints: [
      label("考え方"),
      b.list([
        [...mark("文字のまま整理してから"), b.text("，かっこを付けて代入する。")],
        "等式を $X$ について解いてから，$A$，$B$ を代入する。",
      ], { markerStyle: "paren", spaceAfterPx: 8 }),
    ],
    solution: [
      label("解答"),
      answer([
        b.list([
          {
            text: "$2A-3B=2(3x^2-2x+1)-3(x^2+4x-5)$",
            body: [
              line("　　　　$=6x^2-4x+2-3x^2-12x+15$"),
              b.p([b.text("　　　　"), b.math("=3x^2-16x+17", { bold: true })], { lineHeight: "1.6", spaceAfterPx: 8 }),
            ],
          },
          {
            text: "$X+A=3X-3B$ から　$2X=A+3B$",
            body: [
              line("$2X=(x^2-xy+2y^2)+3(2x^2+xy-y^2)$"),
              line("　　$=7x^2+2xy-y^2$"),
              b.p([b.text("よって　"), b.math("X=\\dfrac{7}{2}x^2+xy-\\dfrac{1}{2}y^2", { bold: true })], { lineHeight: "2" }),
            ],
          },
        ], { markerStyle: "paren" }),
      ], [
        note("引く式には必ずかっこを付ける。"),
        note("同類項をまとめる。"),
        note("$X$ を左辺に，$A$，$B$ を右辺に集める。"),
      ]),
      keypoint("式の値は，文字のまま整理してから代入する"),
    ],
  });
  const practice1 = practice(
    [line("$A=2x^2-3x+1$，$B=-x^2+x-4$ のとき，$3A-2(A-B)$ を計算せよ。")],
    "$3A-2(A-B)=A+2B=-x-7$",
  );

  const problem2 = b.problem({
    breakBefore: true,
    numbering: exampleNumbering(),
    frame: FRAME,
    lead: [heading("展開の工夫")],
    prompt: [
      line("次の式を展開せよ。"),
      b.list(["$(x+y-2)(x+y+3)$", "$(x+1)(x+2)(x-1)(x-2)$"], { markerStyle: "paren", itemSpaceAfterPx: 2 }),
    ],
    hints: [
      label("考え方"),
      b.list([
        [...mark("共通な部分を1つの文字におき換える"), b.text("。")],
        "4つの式をかける順番を変えて，和と差の積の形を2組つくる。",
      ], { markerStyle: "paren", spaceAfterPx: 8 }),
    ],
    solution: [
      label("解答"),
      answer([
        b.list([
          {
            text: "$x+y=t$ とおくと",
            body: [
              line("$(x+y-2)(x+y+3)=(t-2)(t+3)$"),
              line("　　$=t^2+t-6=(x+y)^2+(x+y)-6$"),
              b.p([b.text("　　"), b.math("=x^2+2xy+y^2+x+y-6", { bold: true })], { lineHeight: "1.6", spaceAfterPx: 8 }),
            ],
          },
          {
            text: "$(x+1)(x+2)(x-1)(x-2)$",
            body: [
              line("　　$=\\{(x+1)(x-1)\\}\\{(x+2)(x-2)\\}$"),
              line("　　$=(x^2-1)(x^2-4)$"),
              b.p([b.text("　　"), b.math("=x^4-5x^2+4", { bold: true })], { lineHeight: "1.6" }),
            ],
          },
        ], { markerStyle: "paren" }),
      ], [
        note("$t$ を $x+y$ に戻すのを忘れない。"),
        note("$(a+b)(a-b)=a^2-b^2$ を使う。"),
        note("$x^2$ をひとまとめにみて展開する。"),
      ]),
      keypoint("共通な部分をつくり，ひとまとめにして展開する"),
    ],
  });
  const practice2 = practice(
    [line("次の式を展開せよ。"), b.columns([
      [b.list(["$(a+b-1)(a+b+4)$"], { markerStyle: "paren" })],
      [b.list(["$(x+1)(x+3)(x-1)(x-3)$"], { markerStyle: "paren", start: 2 })],
    ], { gapMm: 4 })],
    "(1) $a^2+2ab+b^2+3a+3b-4$　　(2) $x^4-10x^2+9$",
  );

  const tags = ["例題", "考え方", "要点", "解説"];
  b.part("example", { name: "例題　考え方と要点つき", description: "黒い角丸の問題枠に、考え方・解答・要点が付く例題", tags }, problem1);
  b.part("keypoint", { name: "要点　解答の後のまとめ", description: "黒い札を付けた枠に、覚える要点を1行で書く", tags }, problem1.solution.at(-1)!);

  return {
    parts: b.parts,
    document: templateDocument({
      docId: "official_template_keypoint_examples",
      title: "例題ページ　考え方と要点つき",
      pageLayout: {
        pageSize: { widthMm: 148, heightMm: 210 },
        marginsMm: { top: 16, right: 13, bottom: 13, left: 14 },
        header: runningRegion([b.p([b.text("多項式の計算　　{page}", { font: GOTHIC, size: 9 })], { align: "right" })], { heightMm: 6, offsetMm: 6 }),
      },
      content: [problem1, practice1, problem2, practice2],
    }),
  };
}
