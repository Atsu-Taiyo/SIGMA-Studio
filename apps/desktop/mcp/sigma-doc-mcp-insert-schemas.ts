import { z } from "zod";

import { OVERLAY_ARROWHEADS } from "@/features/document";

type JsonObject = Record<string, unknown>;

/**
 * The input of the tools that add a shape, a table or a graph (insert_shape, insert_table, insert_graph), shared by
 * the MCP server and the iPad's SIGMA AI (`apps/ipad/ai/insert.ts`), which run the same draft tools: the same fields,
 * descriptions, checks and conversion to the draft tools' arguments. Pure: zod and the document model only.
 */

export const JsonRecordSchema = z.record(z.string(), z.unknown());
// 新しく作るものの ID はアプリが付ける (MISS R29)。前からの呼び出しを断らないよう受け取るが、使わない。
export const NEW_ITEM_ID_DESCRIPTION = "使われません。新しく作るもののIDはアプリが付け、結果のtoolResult.changedIdsで返します。同じ提案の中で後から指すときはそのIDを使います。";
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

export const ProblemAreaInputSchema = z.enum(["lead", "prompt", "solution", "hints"]).describe(
  "problem内の配置先。lead=問題番号の右の導入、prompt=問題文、solution=解答・解説、hints=コメント/ヒント。対象がproblemの場合だけ指定します。",
);
export const OverlayShapeKindInputSchema = z.enum([
  "rectangle",
  "circle",
  "ellipse",
  "triangle",
  "diamond",
  "pentagon",
  "blockArrow",
  "arc",
  "sector",
  "arrow",
  "line",
  "polyline",
  "curve",
  "freehand",
  "highlight",
  "text",
  "callout",
]);
export const OverlayPointInputSchema = z.object({
  x: z.number(),
  y: z.number(),
});
/**
 * insert系overlayツールの x/y はすべて同じ座標系 (ページ左上基準の絶対座標)。
 * insert_shape だけ形状別の補足があるので個別に書くが、規約本文はここで共有する。
 */
export const OVERLAY_ABSOLUTE_X_DESCRIPTION =
  "ページ左上基準の左上絶対x座標。get_insertion_candidates の rect(推定値) や get_document_outline の blockRects / overlayShapes の x を基準に決めます。省略時はアンカーブロック直下24pxに配置します。";
export const OVERLAY_ABSOLUTE_Y_DESCRIPTION =
  "ページ左上基準の左上絶対y座標。基準の取り方と省略時の位置はxと同じです。";

export const ShapeToolInputSchema = {
  area: ProblemAreaInputSchema.optional(),
  id: z.string().min(1).optional().describe(NEW_ITEM_ID_DESCRIPTION),
  kind: OverlayShapeKindInputSchema.describe("形状の意味に合う標準kindを選びます。円はcircle、三角形はtriangle、線分はline、矢印はarrow。polylineは折れ曲がった線分列と、標準kindにない多角形(closed:true)だけに使います。"),
  x: z.number().optional().describe("ページ左上基準の絶対x座標。四角形などの図形・text・calloutは左上、線・矢印は始点の位置で、points/start/endを渡したときはそちらが位置を決めます。get_insertion_candidates の rect(推定値) や get_document_outline の blockRects / overlayShapes の x を基準に決めます。circle/arc/sectorではx/yはその円全体のバウンディングボックス左上で、中心は(x+r, y+r)です。ellipseの中心は(x+rx, y+ry)です。省略時はアンカーブロック直下24pxに配置します。位置を意味で指定できるなら placement を優先してください。"),
  y: z.number().optional().describe("ページ左上基準の絶対y座標。何の位置か・基準の取り方・円の扱い・省略時の位置はxと同じです。"),
  placement: z.object({
    anchorBlockId: z.string().min(1).describe("位置の基準となるブロックID。このブロック周辺に図形を配置します。get_document_outlineでブロックIDを確認してください。"),
    position: z.enum(["below", "above", "rightOf", "leftOf"]).describe("相対位置。below=ブロック直下、above=ブロック上、rightOf=ブロック右側、leftOf=ブロック左側。"),
    offsetX: z.number().optional().describe("水平オフセット(px)。位置によって意味が異なります: below/above=x方向の追加オフセット、rightOf/leftOf=ブロック端からの距離。省略時はpositionごとの既定値を使用します。"),
    offsetY: z.number().optional().describe("垂直オフセット(px)。位置によって意味が異なります: below=ブロック直下からの余白(既定8px)、above=ブロック上端からの距離、rightOf/leftOf=y方向の追加オフセット。"),
  }).optional().describe("意味ベース配置。推奨で、x/yは絶対座標が分かる場合だけ使います。x/yとplacementは排他で、両方指定するとエラーになります。"),
  w: z.number().positive().optional().describe("kind:textの折り返し幅、またはkind:calloutの本文矩形幅(px)。textでは省略すると既定幅になります。"),
  h: z.number().positive().optional().describe("kind:calloutの本文矩形高さ(px)。kind:textの高さは内容から導出されるので指定できません。"),
  rotationDeg: z.number().optional().describe("時計回りの回転角(度)。回転が必要な場合だけ指定します。"),
  label: z.string().optional().describe("図形内または図形に付属する短いラベル。独立注記は kind:text の text/tex を使います。"),
  text: z.string().optional().describe("kind:text/calloutの通常文。数式だけの注記はtexを使います。"),
  tex: z.string().optional().describe('kind:text/calloutのMathLive TeX。例: "\\\\angle ABC=60^\\\\circ"。$...$区切りは入れません。'),
  markdown: z.string().optional().describe('kind:textの複数段落リッチテキスト。insert_contentのmarkdownと同じ規則(見出し・リスト・$...$数式)。text/tex/labelとは併用不可。'),
  points: z.array(OverlayPointInputSchema).min(2).max(24).optional().describe("line/arrow/polyline/curve/freehandの点列。x/yと同じページ左上基準の絶対座標で、折れ線は経路の順に指定します。円や楕円の近似には使いません。"),
  start: OverlayPointInputSchema.optional().describe("line/arrowの開始点(ページ左上基準の絶対座標)。pointsの代わりにendと対で指定できます。"),
  end: OverlayPointInputSchema.optional().describe("line/arrowの終点(ページ左上基準の絶対座標)。pointsの代わりにstartと対で指定できます。"),
  closed: z.boolean().optional().describe("polyline/curveを閉じる場合だけtrue。開いた経路では省略またはfalse。"),
  color: z.string().optional(),
  fill: z.enum(["none", "solid"]).optional(),
  fillColor: z.string().optional(),
  fillOpacity: z.number().min(0).max(1).optional(),
  strokeOpacity: z.number().min(0).max(1).optional(),
  opacity: z.number().min(0).max(1).optional(),
  dash: z.enum(["solid", "dashed", "dotted"]).optional(),
  size: z.enum(["xs", "s", "m", "l", "xl"]).optional().describe("既定サイズ(線の太さ。xs=極細0.75px、s=1.25px、m=2px、l=3px、xl=5px)。通常はm、細かい注記はs、細い補助線はxs、主図はl/xl。図形内ラベルの寸法はこれに合わせてtool側が決めます。"),
  fontSize: z.number().positive().optional().describe("kind:text/calloutの文字サイズ(pt)。省略時はsizeから決まります。"),
  arrowheadStart: z.enum(OVERLAY_ARROWHEADS).optional(),
  arrowheadEnd: z.enum(OVERLAY_ARROWHEADS).optional(),
  tailBaseStart: OverlayPointInputSchema.optional().describe("kind:calloutの口の麓1。吹き出し本文の左上を原点とする相対座標で、最寄りの外周へ吸着します。"),
  tailBaseEnd: OverlayPointInputSchema.optional().describe("kind:calloutの口の麓2。麓1とは独立して別の辺にも配置できます。"),
  tailTip: OverlayPointInputSchema.optional().describe("kind:calloutの口の頂点。吹き出し本文の左上を原点とする自由座標です。"),
  cornerRadius: z.number().nonnegative().optional().describe("kind:calloutの本文矩形の角丸半径(px)。"),
  startAngleDeg: z.number().optional().describe("arc/sectorの開始角(度)。0°=右(x正方向)、90°=下(ページ座標はy軸下向き)で、弧はstartAngleDegからendAngleDegへ画面上の時計回りに描画されます。数学の慣習(y軸上向き・反時計回り)とは上下が逆です。例: 下半円(下に膨らむ)はstartAngleDeg:0, endAngleDeg:180、上半円(上に膨らむ)はstartAngleDeg:180, endAngleDeg:360、右上4分の1円弧は270→360です。"),
  endAngleDeg: z.number().optional().describe("arc/sectorの終了角(度)。startAngleDegから画面上の時計回りに描きます。角度の向きと例はstartAngleDegのとおりです。"),
  r: z.number().positive().optional().describe("circle/arc/sectorの半径。"),
  rx: z.number().positive().optional().describe("ellipseのx方向半径。"),
  ry: z.number().positive().optional().describe("ellipseのy方向半径。"),
  stackLayer: z.enum(["foreground", "background"]).optional().describe("本文や他図形との重なり順。背景の強調だけbackground、通常はforeground。"),
  reserveSpace: z.boolean().optional().describe("旧クライアント互換用。overlayと本文は独立しているため、現在は本文レイアウトへ影響しません。"),
} as const;

export const TableTrackSizeSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("auto"), min: z.number().positive().optional(), max: z.number().positive().optional() }).strict(),
  z.object({ mode: z.literal("fixed"), value: z.number().positive() }).strict(),
  z.object({ mode: z.literal("fr"), value: z.number().positive(), min: z.number().positive().optional(), max: z.number().positive().optional() }).strict(),
]).meta({ id: "TableTrackSize" });
export const TableGridSchema = z.object({
  borderColor: z.string().optional(),
  borderWidth: z.number().nonnegative().optional(),
  borderStyle: z.enum(["solid", "dashed", "dotted", "double"]).optional(),
  showOuterBorder: z.boolean().optional(),
  showInnerBorders: z.boolean().optional(),
}).strict();
export const TableCellStyleSchema = z.object({
  align: z.enum(["left", "center", "right"]).optional(),
  verticalAlign: z.enum(["top", "middle", "bottom"]).optional(),
  paddingX: z.number().nonnegative().optional(),
  paddingY: z.number().nonnegative().optional(),
  color: z.string().optional(),
  backgroundColor: z.string().optional(),
  fontFamily: z.string().optional(),
  fontSize: z.number().positive().optional(),
  fontWeight: z.enum(["normal", "bold"]).optional(),
}).strict().meta({ id: "TableCellStyle" });
// Required (non-optional) cell content: string/number/null or the structured cell object.
export const TableCellContentInputSchema = z.union([
  z.string(),
  z.number(),
  z.null(),
  z.object({
    id: z.string().optional(),
    text: z.string().optional(),
    tex: z.string().optional(),
    runs: z.array(z.union([z.string(), JsonRecordSchema])).min(1).optional()
      .describe('セルの一部だけを太字・数式にするとき。例: ["I know ",{"type":"text","text":"who","marks":["bold"]}," he is."]。text・texと同時に指定しない。'),
    rowSpan: z.number().int().positive().optional(),
    colSpan: z.number().int().positive().optional(),
    style: TableCellStyleSchema.optional(),
  }).strict().refine(cell => cell.runs === undefined || (cell.text === undefined && cell.tex === undefined), "runsはtext・texと同時に指定できません。"),
]).meta({ id: "TableCellContent" });
export const TableCellInputSchema = TableCellContentInputSchema.optional();
// update_table専用。既存表の1セルだけをcontentで置き換える(列幅・行高さ・grid・defaultCellStyle・
// 他セルは一切触らない)。root causeだった「一部編集のつもりが表全体を再構成してユーザーの
// 手動リサイズを失う」を避けるための最小粒度パス。
export const TableCellPatchInputSchema = z.object({
  row: z.number().int().min(0).describe("0始まりの行インデックス。"),
  col: z.number().int().min(0).describe("0始まりの列インデックス。"),
  // contentは必須。省略はセルの誤消去につながるため、空にする場合はnullまたは空文字を明示する。
  content: TableCellContentInputSchema.describe("文字列・数値または{text,tex,runs,style}。{style}だけなら本文を保ち、指定した書式の項目だけを変更します。空にする場合はnullまたは空文字を明示します。"),
}).strict();
export const TableCellPatchesInputSchema = z.array(TableCellPatchInputSchema).min(1).max(48)
  .describe("既存表の特定セルだけを書き換えます。列幅・行高さ・grid・defaultCellStyle・他のセルは変更しません。列幅・行高さや表の内容も指定した場合は、その更新後にcellPatchesを適用します。");
export const VariationValueSchema = z.union([z.string(), z.number(), z.null()]);
export const TableContentToolInputSchema = {
  w: z.number().positive().optional(),
  h: z.number().positive().optional(),
  kind: z.enum(["plain", "variation"]).optional(),
  cells: z.array(z.array(TableCellInputSchema).max(12)).min(1).max(24).optional(),
  rows: z.array(z.object({
    id: z.string().optional(),
    height: TableTrackSizeSchema.optional(),
    role: z.enum(["header", "body", "variable", "derivative", "variation", "note"]).optional(),
    label: TableCellInputSchema,
    cells: z.array(TableCellInputSchema).max(12).optional(),
  }).strict()).min(1).max(24).optional(),
  columns: z.array(z.object({
    id: z.string().optional(),
    width: TableTrackSizeSchema.optional(),
    role: z.enum(["label", "point", "interval", "value"]).optional(),
  }).strict()).min(1).max(12).optional(),
  grid: TableGridSchema.optional().describe("表全体のborderStyle/borderColor/borderWidthと内外罫線表示。"),
  defaultCellStyle: TableCellStyleSchema.optional().describe("全セルの共通文字・背景・paddingスタイル。"),
  variableLabel: z.string().optional(),
  derivativeLabel: z.string().optional(),
  functionLabel: z.string().optional(),
  leftEndpoint: VariationValueSchema.optional(),
  rightEndpoint: VariationValueSchema.optional(),
  endpointValues: z.array(VariationValueSchema).max(2).optional(),
  criticalPoints: z.array(VariationValueSchema).max(12).optional().describe("有限の臨界点を左から右の順に指定。増減表の更新では、省略時は既存の見出し・端点・符号・増減・値の指定分だけを変更。再構成は全データとともに指定（臨界点なしは[]）。"),
  intervalSigns: z.array(VariationValueSchema).max(13).optional().describe("criticalPointsがn個なら、各開区間の符号をn+1個指定。"),
  trends: z.array(z.enum(["up", "down", "flat"])).max(13).optional().describe("criticalPointsがn個なら、各開区間の増減をn+1個指定。"),
  criticalValues: z.array(VariationValueSchema).max(12).optional().describe("criticalPointsと同じ個数の関数値を指定。"),
} as const;
export const TableToolInputSchema = {
  area: ProblemAreaInputSchema.optional(),
  id: z.string().min(1).optional().describe(NEW_ITEM_ID_DESCRIPTION),
  x: z.number().optional().describe(OVERLAY_ABSOLUTE_X_DESCRIPTION),
  y: z.number().optional().describe(OVERLAY_ABSOLUTE_Y_DESCRIPTION),
  ...TableContentToolInputSchema,
} as const;

export const GraphViewBoxInputSchema = z.object({
  xMin: z.string(), xMax: z.string(), yMin: z.string(), yMax: z.string(),
}).strict();
export const GraphAxesInputSchema = z.object({
  grid: z.boolean().optional(),
  showX: z.boolean().optional(),
  showY: z.boolean().optional(),
  showTicks: z.boolean().optional(),
  xLabel: z.string().optional(),
  yLabel: z.string().optional(),
  originLabel: z.string().optional(),
  tickFontSize: z.number().positive().optional().describe("目盛りラベルのフォントサイズ(pt)。"),
  xTickStep: z.string().optional(),
  yTickStep: z.string().optional(),
  xTickMode: z.enum(["number", "pi"]).optional(),
  yTickMode: z.enum(["number", "pi"]).optional(),
}).strict();
export const GraphCurveInputSchema = z.object({
  id: z.string().min(1),
  expr: z.string().min(1),
  yExpr: z.string().min(1).optional(),
  label: z.string().optional(),
  color: z.string().optional(),
  mode: z.enum(["yOfX", "xOfY", "parametric", "implicit"]).optional(),
  dash: z.enum(["solid", "dashed", "dotted"]).optional(),
  strokeWidth: z.number().positive().optional(),
  domain: z.object({ min: z.string().optional(), max: z.string().optional() }).strict().optional(),
  samples: z.number().int().positive().optional(),
}).strict();
export const GraphPointInputSchema = z.object({
  id: z.string().min(1), x: z.string(), y: z.string(), label: z.string().optional(),
  labelPlacement: z.enum(["n", "ne", "e", "se", "s", "sw", "w", "nw"]).optional(),
  color: z.string().optional(), fill: z.enum(["solid", "none"]).optional(), radius: z.number().positive().optional(),
  showXProjection: z.boolean().optional(), showYProjection: z.boolean().optional(),
}).strict();
export const GraphAnnotationInputSchema = z.object({ id: z.string().min(1), x: z.string(), y: z.string(), text: z.string() }).strict();
export const GraphFillInputSchema = z.object({
  id: z.string().min(1), x: z.string(), y: z.string(), color: z.string().optional(),
  opacity: z.number().min(0).max(1).optional(),
  pattern: z.enum(["solid", "diagonal", "diagonalBack", "cross", "horizontal", "vertical", "dots"]).optional(),
}).strict();
export const GraphContentToolInputSchema = {
  w: z.number().positive().describe("グラフのプロット範囲の幅(px)").optional(),
  h: z.number().positive().describe("グラフのプロット範囲の高さ(px)").optional(),
  kind: z.enum(["cartesian", "numberLine"]).optional(),
  title: z.string().optional(),
  viewBox: GraphViewBoxInputSchema.optional(),
  graphViewBox: GraphViewBoxInputSchema.optional(),
  axes: GraphAxesInputSchema.optional(),
  curves: z.array(GraphCurveInputSchema).max(16).optional(),
  points: z.array(GraphPointInputSchema).max(64).optional(),
  annotations: z.array(GraphAnnotationInputSchema).max(32).optional(),
  fills: z.array(GraphFillInputSchema).max(24).optional(),
  showFormulaLabels: z.boolean().optional(),
} as const;
export const GraphToolInputSchema = {
  area: ProblemAreaInputSchema.optional(),
  id: z.string().min(1).optional().describe(NEW_ITEM_ID_DESCRIPTION),
  x: z.number().optional().describe(OVERLAY_ABSOLUTE_X_DESCRIPTION),
  y: z.number().optional().describe(OVERLAY_ABSOLUTE_Y_DESCRIPTION),
  ...GraphContentToolInputSchema,
} as const;

const SHAPE_TOOL_ARG_KEYS = [
  "area",
  "id",
  "kind",
  "x",
  "y",
  "w",
  "h",
  "label",
  "text",
  "tex",
  "markdown",
  "points",
  "start",
  "end",
  "closed",
  "color",
  "fill",
  "fillColor",
  "fillOpacity",
  "strokeOpacity",
  "opacity",
  "dash",
  "size",
  "fontSize",
  "arrowheadStart",
  "arrowheadEnd",
  "tailBaseStart",
  "tailBaseEnd",
  "tailTip",
  "cornerRadius",
  "r",
  "rx",
  "ry",
  "stackLayer",
  "reserveSpace",
] as const;

export function validateTableToolArgs(args: Record<string, unknown>, defaultPointCount?: number): void {
  if (args.kind !== "variation" && !Array.isArray(args.criticalPoints)) {
    return;
  }
  // On update, omitted criticalPoints refers to the existing table. Its dimensions
  // are checked by patchVariationTable after resolving the target, not guessed here.
  const pointCount = Array.isArray(args.criticalPoints) ? args.criticalPoints.length : defaultPointCount;
  if (pointCount === undefined) return;
  const intervalCount = pointCount + 1;
  for (const key of ["intervalSigns", "trends"] as const) {
    const values = args[key];
    if (Array.isArray(values) && values.length !== intervalCount) {
      throw new Error(`${key} はcriticalPoints ${pointCount}個に対して ${intervalCount}個必要です。`);
    }
  }
  if (Array.isArray(args.criticalValues) && args.criticalValues.length !== pointCount) {
    throw new Error(`criticalValues はcriticalPointsと同じ ${pointCount}個必要です。`);
  }
  if (Array.isArray(args.endpointValues) && args.endpointValues.length !== 2) {
    throw new Error("endpointValues は[左端,右端]の2個で指定してください。");
  }
}

export function validateGraphToolArgs(args: Record<string, unknown>): void {
  if (!Array.isArray(args.curves)) {
    return;
  }
  args.curves.forEach((curve, index) => {
    if (!isRecord(curve)) {
      return;
    }
    if (curve.mode === "parametric" && (typeof curve.yExpr !== "string" || !curve.yExpr.trim())) {
      throw new Error(`curves.${index}.yExpr: parametric曲線では yExpr が必須です。`);
    }
  });
}

export function createShapeToolArgs(args: Record<string, unknown>, targetId?: string | null): JsonObject {
  const toolArgs: JsonObject = {};
  for (const key of SHAPE_TOOL_ARG_KEYS) {
    const value = args[key];
    if (value !== undefined) {
      toolArgs[key] = value;
    }
  }
  for (const [inputKey, internalKey] of [
    ["rotationDeg", "rotation"],
    ["startAngleDeg", "startAngle"],
    ["endAngleDeg", "endAngle"],
  ] as const) {
    const degrees = args[inputKey];
    if (typeof degrees === "number") {
      toolArgs[internalKey] = degreesToRadians(degrees);
    }
  }
  if (targetId && toolArgs.targetId === undefined) {
    toolArgs.targetId = targetId;
  }
  return toolArgs;
}

export function degreesToRadians(degrees: number): number {
  return degrees * Math.PI / 180;
}
