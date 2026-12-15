import type { OverlayGraphShape, OverlayTextShape } from "@/features/document";
import { BOOK_MATH_FONT_FAMILY } from "@/lib/reference-book-box-styles";

import { GOTHIC, MINCHO, NUMERAL, TemplateBuilder, type OfficialTemplateBuild, runningRegion, templateDocument } from "./build";

/**
 * 二つの証明を視線の往復だけで比べられるように組む。解説図は静止画ではなく、
 * 解答欄の段落をアンカーにしたグラフ。問題だけを印刷する場合には図も消える。
 */
export function createProofComparisonTemplate(): OfficialTemplateBuild {
  const b = new TemplateBuilder("tpl_proof_comparison", { font: MINCHO, size: 10 }, BOOK_MATH_FONT_FAMILY);
  const accent = "#773528";
  const label = (text: string, size = 9.5) => b.text(text, { font: GOTHIC, size, color: accent, bold: true });
  const line = (text: string) => b.p(text, { lineHeight: "1.6", spaceAfterPx: 3 });
  const eq = (tex: string) => b.p([b.math(tex, { size: 10.5 })], { align: "center", lineHeight: "1.75", spaceAfterPx: 3 });
  const heading = (index: string, title: string) => b.p([
    b.text(` ${index} `, { font: NUMERAL, size: 9, bold: true, color: "#ffffff", background: accent }),
    label("　" + title, 10.5),
  ], { spaceAfterPx: 6 });
  const prompt = b.box({
    titleVisible: false, borderWidthPx: 1, borderStyle: "solid", borderColor: accent, cornerStyle: "sharp",
    paddingPx: { top: 9, right: 13, bottom: 9, left: 13 },
  }, [
    b.p([label("例題　"), ...b.rich("実数 $x,y$ は $x\\geqq0,\\ y\\geqq0,\\ x+y=6$ を満たす。")]),
    line("$x^2y$ の最大値と，その値をとるときの $(x,y)$ を求めよ。"),
    b.p([label("最大値　　　　　　　　　　そのときの ", 8.5), b.math("(x,y)=", { size: 9 })], { spaceAfterPx: 10 }),
  ], { spaceAfterPx: 10 });

  // 内寸 154 mm。2本の証明は 73 mm ずつ、段間 8 mm。
  const proofs = b.columns([
    [
      heading("A", "和を三つに分ける"),
      line("積には $x$ が二つ，$y$ が一つある。そこで，和を次の３項で表す。"),
      eq("\\dfrac{x}{2}+\\dfrac{x}{2}+y=6"),
      line("相加平均と相乗平均の関係より，"),
      eq("2\\geqq\\sqrt[3]{\\dfrac{x^2y}{4}}"),
      line("ゆえに $x^2y\\leqq32$。等号が成り立つのは $x/2=y=2$ のとき。"),
    ],
    [
      heading("B", "上限との差を調べる"),
      line("$y=6-x$ を代入する。左の解法で得た上限と，求める式の差をとる。"),
      eq("32-x^2(6-x)=(x-4)^2(x+2)"),
      line("$0\\leqq x\\leqq6$ より $x+2>0$。よって差は負にならない。"),
      line("差が $0$ となるのは $x=4$ のときだけ。このとき $y=2$ である。"),
    ],
  ], { widths: [0.5, 0.5], gapMm: 8, rule: { style: "solid", widthPx: 0.8, color: "#969090" }, spaceAfterPx: 9 });

  const figureAnchor = b.p([label("図　", 8.5), ...b.rich("$V=x^2(6-x)$ と上限", { size: 8.5 })], { spaceAfterPx: 135 });
  const check = b.columns([
    [
      b.p([label("結論　"), ...b.rich("$(x,y)=(4,2)$ で最大値 $32$。", { bold: true })], { spaceAfterPx: 8 }),
      line("Ａは上限を見つける方法。Ｂは，なぜそこを超えないかを確認する方法である。"),
      line("破線は $V=32$。破線と曲線の縦の差が，Ｂで求めた積にあたる。"),
    ],
    [figureAnchor],
  ], { widths: [0.56, 0.44], gapMm: 7, spaceAfterPx: 5 });

  const maxId = b.id("max");
  const endId = b.id("end");
  const graph: OverlayGraphShape = {
    id: b.id("graph"), type: "graph2dShape",
    x: 406, y: 578, anchor: { type: "block", blockId: figureAnchor.id, dx: 13, dy: 29 },
    props: {
      boundsMode: "plot", w: 189, h: 105,
      spec: {
        kind: "cartesian", title: "", width: 270, height: 150,
        viewBox: { xMin: "-0.6", xMax: "6.9", yMin: "-4", yMax: "40" },
        axes: { grid: false, showTicks: false, showX: true, showY: true, xLabel: "", yLabel: "", originLabel: "" },
        curves: [
          { id: b.id("curve"), mode: "yOfX", expr: "x^2*(6-x)", color: "#222222", strokeWidth: 2, domain: { min: "0", max: "6" } },
          { id: b.id("bound"), mode: "yOfX", expr: "32", color: accent, strokeWidth: 1.4, dash: "dashed", domain: { min: "0", max: "6" } },
        ],
        points: [
          { id: maxId, x: "4", y: "32", label: "(4,32)", labelPlacement: "n", color: accent, radius: 3 },
          { id: endId, x: "6", y: "0", label: "6", labelPlacement: "s", radius: 2 },
        ],
      },
    },
  };

  // 軸名と座標は編集できるラベル。図の左上からの版面座標で置き、拡縮にも追従させる。
  // 公式素材の一覧を作るだけで描画エンジンやブラウザーに依存しないよう、位置は固定する。
  const note = (tex: string, left: number, top: number, width = 14): OverlayTextShape => ({
    id: b.id("label"), type: "text", x: graph.x + left, y: graph.y + top,
    anchor: { type: "shape", shapeId: graph.id, dx: 0, dy: 0, rx: left / graph.props.w, ry: top / graph.props.h },
    props: {
      w: width, h: 15, color: "#222222", size: "s", fontSize: 9,
      blocks: [b.p([b.math(tex, { size: 9 })], { align: "center" })],
    },
  });
  const x = note("x", 178, 96);
  const y = note("V", 0, -5);
  const origin = note("O", 0, 95);
  const peak = note("(4,32)", 93, -2, 46);
  const end = note("6", 159, 96);
  graph.props.axisLabelTextShapeIds = { x: x.id, y: y.id, origin: origin.id };
  graph.props.pointLabelTextShapeIdsByPointId = { [maxId]: peak.id, [endId]: end.id };
  const shapes = [graph, x, y, origin, peak, end];

  const example = b.problem({
    tags: ["最大値", "不等式"], prompt: [prompt],
    hints: [b.p([label("方針　"), b.text("等号が成立する条件を，二通りの方法で照らし合わせる。")], { spaceAfterPx: 9 })],
    solution: [proofs, check],
  });
  const practice = b.problem({
    tags: ["不等式", "発展"],
    prompt: [
      { type: "divider", id: b.id("rule"), spaceAfterPx: 6 },
      b.p([label("発展　"), ...b.rich("実数 $x,y\\geqq0$ が $x+2y=12$ を満たすとき，$x^2y$ の最大値を求めよ。")], { spaceAfterPx: 6 }),
      b.p([label("等号条件　　　　　　　　　　　　最大値　　　　　　　　　", 9)], { spaceAfterPx: 5 }),
    ],
    solution: [
      line("$x/2+x/2+2y=12$ より $x^2y/2\\leqq4^3$。等号は $x/2=2y=4$ のとき。"),
      b.p([label("答　"), ...b.rich("$(x,y)=(8,2)$ で最大値 $128$。", { bold: true })]),
    ],
  });
  const tags = ["発展演習", "別解", "比較", "不等式"];
  // 公式素材は本文ブロック単位。グラフがない状態でも意味の通る箇所を切り出す。
  b.part("proofs", { name: "発展演習 二つの証明", description: "上限の発見と確認を独立した２段で読み比べる", tags }, {
    ...example, solution: [proofs],
  });
  b.part("practice", { name: "発展演習 条件を変える問題", description: "条件を一つだけ変えて考える発展問題", tags }, practice);

  return {
    parts: b.parts,
    document: templateDocument({
      docId: "official_template_proof_comparison",
      title: "発展演習　解法の比較",
      pageLayout: {
        preset: "B5", pageSize: { widthMm: 182, heightMm: 257 },
        marginsMm: { top: 16, right: 14, bottom: 15, left: 14 },
        header: runningRegion([b.p([label("発展演習　／　不等式　　　　　　　　　実施日　　　月　　　日", 8.5)])]),
        footer: runningRegion([b.p([b.text("—　{page}　—", { size: 9 })], { align: "center" })]),
        overlay: { overlaySnapshot: { version: 1, shapes, assets: {} } },
      },
      content: [
        b.p([b.text("上限を見つける，確かめる", { font: GOTHIC, size: 14, bold: true })], { spaceAfterPx: 10 }),
        example, practice,
      ],
    }),
  };
}
