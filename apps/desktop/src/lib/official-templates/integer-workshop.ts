import type { LayoutSectionChildBlock, ParagraphNode } from "@/features/document";

import { GOTHIC, MINCHO, NUMERAL, TemplateBuilder, type OfficialTemplateBuild, runningRegion, templateDocument } from "./build";
import { worksheetMark, worksheetNumberLine } from "./worksheet-figures";

/**
 * 横長の演習紙。設問、解説、振り返りが同じ段に来るよう各段の開始を固定する。
 * 364 − 2×17 − 2×9 = 312 mm。1問につき 104 mm、中央は薄い罫。
 */
export function createIntegerWorkshopTemplate(): OfficialTemplateBuild {
  const b = new TemplateBuilder("tpl_integer_workshop", { font: MINCHO, size: 10.5 });
  const label = (text: string, size = 10) => b.text(text, { font: GOTHIC, size, bold: true });
  const line = (text: string, spaceAfterPx = 4) => b.p(text, { lineHeight: "1.68", spaceAfterPx });
  const equation = (tex: string) => b.p([b.math(tex, { size: 11 })], { align: "center", lineHeight: "1.8", spaceAfterPx: 5 });
  const topic = (text: string) => b.p([label(text, 10.5)], { spaceAfterPx: 6 });
  const question = (number: number, points: number, text: string): ParagraphNode[] => [
    b.p([label("第 "), b.text(String(number), { font: NUMERAL, size: 13, bold: true }), label(" 問"),
      b.text(`　（${points} 点）`, { size: 9 })], { align: "center", spaceAfterPx: 7 }),
    line(text, 11),
  ];
  const row = (columns: LayoutSectionChildBlock[][]) => b.columns(columns, {
    gapMm: 9, widths: [1 / 3, 1 / 3, 1 / 3], rule: { style: "solid", widthPx: 0.8, color: "#777777" },
  });
  const rule = (spaceAfterPx: number) => ({ type: "divider" as const, id: b.id("rule"), spaceAfterPx });

  const questions = row([
    question(1, 8, "正の整数 $x,y$ が $x\\leqq y$ および $xy=3(x+y)+9$ を満たす。すべての組 $(x,y)$ を求めよ。"),
    question(2, 12, "正の整数 $n$ について，$n^2+6n+29$ がある整数の平方となるような $n$ をすべて求めよ。"),
    question(3, 10, "$3$ より大きいすべての素数 $p$ に対し，$p^2-1$ を割り切る最大の正の整数を求め，その理由を述べよ。"),
  ]);
  const entries = ["$(x,y)=$", "$n=$", "最大の整数は"].map((field) =>
    b.p([label("　　記入　", 9), ...b.rich(field)], { spaceAfterPx: 30 }));
  const fields = row(entries.map((entry) => [entry]));
  const interval = b.p([label("例　", 8.5), ...b.rich("$n=12$", { size: 9 })], { spaceAfterPx: 21 });
  const shapes = [
    ...entries.map((entry, i) => worksheetMark(b, "pencil", entry, 66 + 427 * i, 284)),
    ...worksheetNumberLine(b, {
      anchor: interval, x: 586, y: 605, dx: 92, dy: -2, width: 265, min: 221, max: 260,
      points: [
        { at: 225, label: "15^2=225", width: 65 },
        { at: 245, label: "245", width: 36 },
        { at: 256, label: "16^2=256", width: 65 },
      ],
    }),
  ];
  const solutions = row([
    [
      topic("１　積の形に戻す"),
      line("両辺から $3x+3y$ を引く。左辺を積にするには，さらに $9$ を加えればよい。"),
      equation("xy-3x-3y+9=18"),
      equation("(x-3)(y-3)=18"),
      line("ここで $x(y-3)=3y+9>0$ だから $y>3$。積が正なので $x>3$ でもある。"),
      line("$x-3\\leqq y-3$ より，小さい方の因数 $x-3$ は $\\sqrt{18}$ 以下の正の約数である。"),
      equation("x-3=1,\\ 2,\\ 3"),
      line("順に $y-3=18,\\ 9,\\ 6$ となる。それぞれの組は元の条件を満たす。"),
    ],
    [
      topic("２　平方数の間隔を見る"),
      line("平方完成すると，次の平方数までの距離と比べられる。"),
      equation("n^2+6n+29=(n+3)^2+20"),
      line("もし $n\\geqq7$ ならば，"),
      equation("(n+4)^2-(n+3)^2=2n+7>20"),
      line("よって与式は連続する二つの平方数の間にあり，平方数にはならない。"),
      interval,
      line("残る $n=1,2,\\ldots,6$ を順に代入すると，"),
      equation("36,\\ 45,\\ 56,\\ 69,\\ 84,\\ 101"),
      line("このうち平方数は，最初の $36=6^2$ だけである。"),
    ],
    [
      topic("３　全体の条件と一例を使い分ける"),
      line("$p$ は奇数なので，$p-1$ と $p+1$ は連続する二つの偶数。一方は $4$ の倍数である。"),
      equation("8\\mid (p-1)(p+1)"),
      line("また，連続する三つの整数 $p-1,p,p+1$ のうち，$p$ は $3$ の倍数ではない。よって"),
      equation("3\\mid (p-1)(p+1)"),
      line("$8$ と $3$ は互いに素だから，どの $p$ に対しても $p^2-1$ は $24$ の倍数である。"),
      line("これだけでは最大とはいえない。そこで最小の候補 $p=5$ を調べると，"),
      equation("5^2-1=24"),
      line("これより大きい正の整数は $24$ を割り切れない。"),
    ],
  ]);
  const answer = (tex: string) => b.p([label("答　"), b.math(tex, { size: 11, bold: true })], { spaceAfterPx: 7 });
  const review = row([
    [answer("(x,y)=(4,21),\\ (5,12),\\ (6,9)"), topic("再考　符号を調べたのはなぜか。")],
    [answer("n=1"), topic("別解　平方の差を積に直すとどうなるか。")],
    [answer("24"), topic("確認　最大である根拠はどの一行か。")],
  ]);
  const paper = b.problem({
    tags: ["整数", "入試演習"],
    prompt: [
      b.columns([
        [b.p([label("整数の定石", 15)])],
        [b.p([label("実施日　　月　　日　　　氏名　　　　　　　　　　　　得点　　　　／ 30", 9.5)], { align: "right" })],
      ], { widths: [0.34, 0.66], gapMm: 5 }),
      rule(9),
      questions,
      fields,
      rule(11),
    ],
    solution: [solutions, rule(10), review],
  });

  const tags = ["入試演習", "整数", "３段組み", "白黒"];
  b.part("paper", { name: "入試演習 ３問一式", description: "整数の３問と各問の解説を横に並べた演習紙", tags }, paper);
  b.part("fields", { name: "入試演習 ３段の記入欄", description: "各段の幅を出題と揃えた書き込み用の欄", tags }, fields);
  b.part("questions", { name: "入試演習 ３問の出題欄", description: "配点と設問を細い縦罫で区切る３段の問題欄", tags }, questions);

  return {
    parts: b.parts,
    document: templateDocument({
      docId: "official_template_integer_workshop",
      title: "入試演習　整数の定石",
      pageLayout: {
        overlay: { overlaySnapshot: { version: 1, shapes, assets: {} } },
        preset: "B4", orientation: "landscape",
        pageSize: { widthMm: 364, heightMm: 257 },
        marginsMm: { top: 18, right: 17, bottom: 17, left: 17 },
        header: runningRegion([b.p([label("入 試 数 学 演 習　／　第 １ 回　　　制限時間　30 分", 9)])]),
        footer: runningRegion([b.p([b.text("—　{page}　—", { size: 9 })], { align: "center" })]),
      },
      content: [paper],
    }),
  };
}
