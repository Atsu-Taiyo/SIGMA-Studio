import { BOOK_MATH_FONT_FAMILY } from "@/lib/reference-book-box-styles";

import { GOTHIC, LATIN_SERIF, MINCHO, TemplateBuilder, type OfficialTemplateBuild, runningRegion, templateDocument } from "./build";
import { worksheetMark, worksheetNumberLine } from "./worksheet-figures";

/** 誤答の発見を課題にする自習用の小判。再練習も生徒版に残るよう、別の問題として組む。 */
export function createCorrectionTemplate(): OfficialTemplateBuild {
  const b = new TemplateBuilder("tpl_correction", { font: MINCHO, size: 9.5 }, BOOK_MATH_FONT_FAMILY);
  const ink = "#17252b";
  const accent = "#145d60";
  const label = (text: string, size = 9) => b.text(text, { font: GOTHIC, size, bold: true, color: accent });
  const badge = (text: string) => b.text(` ${text} `, { font: GOTHIC, size: 8.5, bold: true, color: "#ffffff", background: ink });
  const line = (text: string) => b.p(text, { lineHeight: "1.6", spaceAfterPx: 3 });
  const eq = (tex: string) => b.p([b.math(tex, { size: 10 })], { align: "center", lineHeight: "1.7" });
  const entry = (spaceAfterPx: number) =>
    b.p([label("　　条件　　　　　　　　　　　　解　　　　　　　　　", 8.5)], { spaceAfterPx });
  const exampleEntry = entry(12);
  const practiceEntry = entry(7);
  const check = b.p([label("　　検算　左辺と右辺", 8.5)]);
  const interval = b.p([label("条件　", 8.5), b.math("x\\geqq0", { size: 8.5 })], { spaceAfterPx: 43 });
  const shapes = [
    worksheetMark(b, "pencil", exampleEntry, 60, 214),
    worksheetMark(b, "pencil", practiceEntry, 48, 616),
    worksheetMark(b, "check", check, 388, 365),
    ...worksheetNumberLine(b, {
      anchor: interval, x: 390, y: 444, dx: 2, dy: 28, width: 116, min: -2, max: 5, shadeFrom: 0,
      points: [
        { at: -1, label: "-1", width: 24, hollow: true },
        { at: 0, label: "0", width: 16, above: true },
        { at: 4, label: "4", width: 16 },
      ],
    }),
  ];
  const question = b.box({
    titleVisible: false, borderWidthPx: 1, borderColor: ink, borderStyle: "solid", cornerStyle: "sharp",
    paddingPx: { top: 8, right: 12, bottom: 8, left: 12 },
  }, [
    b.p([badge("例題"), b.text("　"), ...b.rich("方程式 $\\sqrt{3x+4}=x$ を実数の範囲で解く。")]),
    b.p([label("ある答案　"), ...b.rich("「両辺を平方して $3x+4=x^2$。この解がすべて答えだ。」")], { lineHeight: "1.6" }),
    line("この答案に足りない条件を書き，正しい解を求めよ。"),
    exampleEntry,
  ], { spaceAfterPx: 8 });
  const approach = b.box({
    titleVisible: false, borderWidthPx: 0, borderStyle: "none", backgroundColor: "#edf6f4",
    paddingPx: { top: 6, right: 10, bottom: 6, left: 10 },
    decorations: [{ type: "leftBar", widthPx: 2, color: accent }],
  }, [
    b.p([label("着眼　"), ...b.rich("平方すると，$2$ と $-2$ のどちらも $4$ になる。平方する前の右辺は，負でもよいだろうか。")], { lineHeight: "1.5" }),
  ], { styleId: "leftbar", spaceAfterPx: 9 });

  // 124 mm のうち段間は 4 mm、解答 84 mm、傍注 36 mm。
  const answer = b.columns([
    [
      b.p([badge("解答"), ...b.rich("　左辺は負にならない。よって")]),
      eq("x\\geqq0"),
      line("この条件のもとで両辺を平方すると，"),
      eq("x^2-3x-4=(x-4)(x+1)=0"),
      line("$x=4,-1$ のうち，条件を満たすのは $4$。"),
      b.p([label("答　"), b.math("x=4", { bold: true })]),
    ],
    [b.sideNotes([
      check,
      b.p(b.rich("$x=-1$：$1>-1$", { size: 8.5 }), { lineHeight: "1.6" }),
      b.p(b.rich("$x=4$：$4=4$", { size: 8.5 }), { lineHeight: "1.6", spaceAfterPx: 4 }),
      interval,
    ], accent)],
  ], { widths: [0.7, 0.3], gapMm: 4, spaceAfterPx: 8 });
  const example = b.problem({
    tags: ["無理方程式", "誤答分析"], prompt: [question], hints: [approach],
    solution: [
      answer,
      b.p([label("原則　"), b.text("平方で符号の情報を失う。元の式に戻して確かめる。", { font: GOTHIC, size: 9 })], { spaceAfterPx: 7 }),
    ],
  });
  const practice = b.problem({
    tags: ["無理方程式", "再練習"],
    prompt: [
      { type: "divider", id: b.id("rule"), spaceAfterPx: 5 },
      b.p([badge("再練習"), ...b.rich("　$\\sqrt{4-x}=x+2$ を解け。除く理由も示せ。")], { lineHeight: "1.6", spaceAfterPx: 7 }),
      practiceEntry,
    ],
    solution: [
      line("根号の中と右辺がともに $0$ 以上より，$-2\\leqq x\\leqq4$。"),
      line("平方して $4-x=(x+2)^2$，すなわち $x(x+5)=0$。"),
      b.p([...b.rich("$-5$ は右辺が負になるので除く。"), label("　答　"), b.math("x=0", { bold: true })]),
    ],
  });

  const tags = ["自習", "誤答分析", "検算", "再練習"];
  b.part("example", { name: "自習例題 誤答と検算", description: "不完全な答案を読み，着眼と傍注で検算する問題", tags }, example);
  b.part("practice", { name: "自習例題 再練習", description: "条件と解を別々に書く，解説付きの確認問題", tags }, practice);
  return {
    parts: b.parts,
    document: templateDocument({
      docId: "official_template_correction",
      title: "自習例題　誤答の点検",
      pageLayout: {
        overlay: { overlaySnapshot: { version: 1, shapes, assets: {} } },
        pageSize: { widthMm: 148, heightMm: 210 },
        marginsMm: { top: 15, right: 12, bottom: 14, left: 12 },
        header: runningRegion([b.p([label("数学Ⅲ　／　無理方程式　　　　　　学習日　　　月　　　日", 8.5)])], { heightMm: 6, offsetMm: 6 }),
        footer: runningRegion([b.p([b.text("{page}  /  {total}", { font: LATIN_SERIF, size: 9 })], { align: "right" })], { heightMm: 6, offsetMm: 6 }),
      },
      content: [
        b.p([b.text("01", { font: LATIN_SERIF, bold: true, color: accent, size: 16 }), b.text("　"), b.text("平方すると解は増えるか", { font: GOTHIC, size: 13, bold: true })], { spaceAfterPx: 10 }),
        example, practice,
      ],
    }),
  };
}
