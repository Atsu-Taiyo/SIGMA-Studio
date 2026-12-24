import { canShapeStyleStroke, canShapeStyleFill, canShapeStyleLine, canShapeStyleLineEndpoints } from "./style-patch";
import type {
  OverlayActionRequestInput,
  OverlayAlignAction,
  OverlayArrangeAction,
  OverlayDistributeAxis,
  OverlayQuickTransformAction,
} from "../page-overlay-types";
import { getTopmostSelectedShapes } from "@/features/drawing";
import { canChangeOverlayShapeType } from "./shape-type-change";
import type { OverlayShape } from "./types";

/**
 * 図形を選んだときのメニューの項目一覧。**右クリック**と、選択カードの **「…」ボタン**は、
 * どちらもこの一覧から作った同じメニュー (`OverlayShapeContextMenu`) を開く。項目を足すときは
 * ここに足せば両方に出る (片方だけに足す場所は無い)。
 *
 * 画面のことは知らない純粋関数で、何を選んでいるか・書き換えられるかだけから、並び・区切り・
 * 使えないとき (灰色) を決める。文言とアイコンは `context-menu.tsx` が項目の id ごとに持つ。
 */
export type ShapeMenuItemId =
  | "chartFromTable"
  | "chartSettings"
  | "editChemistry"
  | "graphSettings"
  | "graphCrop"
  | "graphOriginPick"
  | "graphFillPick"
  | "graph3dSettings"
  | "svgConvert"
  | "imageCrop"
  | "imageReplace"
  | "imageResetCrop"
  | "imageNaturalSize"
  | "placement"
  | "group"
  | "ungroup"
  | "changeShapeType"
  | `arrange.${OverlayArrangeAction}`
  | `transform.${OverlayQuickTransformAction}`
  | `align.${OverlayAlignAction}`
  | `distribute.${OverlayDistributeAxis}`
  | "lock"
  | "unlock"
  | "saveAsMaterial"
  | "exportPdf"
  | "exportPng"
  | "exportSvg"
  | "copyImage"
  | "duplicate"
  | "delete";

export interface ShapeMenuItem {
  kind: "item";
  id: ShapeMenuItemId;
  disabled: boolean;
}

export type FormatControl = "text" | "stroke" | "fill" | "lineStyle" | "lineEndpoints" | "opacity";

export type ShapeMenuEntry =
  | { kind: "format"; controls: FormatControl[]; disabled: boolean }
  | ShapeMenuItem
  | { kind: "separator" }
  /** 重なり順・回転反転は、それぞれ 1 つの項目から開く下位メニューにまとめる。 */
  | { kind: "submenu"; id: "order" | "rotate"; items: ShapeMenuItem[] }
  /** 整列の 6 つは、アイコンだけの 3 列の並び。 */
  | { kind: "grid"; id: "align"; items: ShapeMenuItem[] }
  /** 画像の不透明度。項目ではなく、その場で動かすスライダー。 */
  | { kind: "opacity"; value: number; disabled: boolean };

export interface ShapeMenuInput {
  /** 選んでいる図形。グループの中身を一緒に渡してもよい (書式は中身にも効く)。数えるときはグループで 1 つ。 */
  shapes: readonly OverlayShape[];
  /** 選んだ図形がすべてロックされている。 */
  locked: boolean;
  /** ほかの機能 (AI の編集中など) が押さえている図形を含む。どの書き換えも断られる。 */
  policyLocked: boolean;
  /** 教材を書き換えられる。閲覧だけの共有や、読み取り専用で開いた教材では false。 */
  writable: boolean;
  /** 1 つだけ選んだ画像が SVG で、図形に分解できる。 */
  svgConvertible: boolean;
  /** この面が「素材に追加」「PDFを書き出し」を受けられる (ヘッダー・フッターと素材の編集面は受けない)。 */
  canSaveAsMaterial: boolean;
  canExportPdf: boolean;
  /** 選んだ図の位置とサイズを数値で指定するダイアログを開ける (書き換えられて、ロックされていない図だけ)。 */
  canPlace?: boolean;
}

const ARRANGE_ACTIONS: readonly OverlayArrangeAction[] = ["front", "forward", "backward", "back"];
const TRANSFORM_ACTIONS: readonly OverlayQuickTransformAction[] = ["rotateClockwise", "rotateCounterclockwise", "horizontal", "vertical"];
const ALIGN_ACTIONS: readonly OverlayAlignAction[] = ["left", "center", "right", "top", "middle", "bottom"];
const DISTRIBUTE_AXES: readonly OverlayDistributeAxis[] = ["horizontal", "vertical"];

export function buildShapeActionMenu(input: ShapeMenuInput): ShapeMenuEntry[] {
  const { shapes } = input;
  if (shapes.length === 0) {
    return [];
  }
  const units = getTopmostSelectedShapes(shapes);
  const only = units.length === 1 ? units[0] : null;
  // 教材を書き換える項目。ロック中・ほかの機能が押さえている間・閲覧だけのときは灰色にする。
  const canChange = input.writable && !input.policyLocked;
  const canEdit = canChange && !input.locked;
  const item = (id: ShapeMenuItemId, disabled = !canEdit): ShapeMenuItem => ({ kind: "item", id, disabled });

  const sections: ShapeMenuEntry[][] = [];

  const controls: FormatControl[] = [];
  if (only?.type === "text") controls.push("text");
  if (shapes.some(canShapeStyleStroke)) controls.push("stroke");
  if (shapes.some(canShapeStyleFill)) controls.push("fill");
  if (shapes.some(canShapeStyleLine)) controls.push("lineStyle");
  if (shapes.some(canShapeStyleLineEndpoints)) controls.push("lineEndpoints");
  if (only?.type !== "image" && ((!controls.includes("fill") && !controls.includes("stroke")) ||
      shapes.some(shape => (shape.opacity ?? 1) !== 1))) controls.push("opacity");
  if (controls.length) sections.push([{ kind: "format", controls, disabled: !canEdit }]);

  if (only?.type === "tableShape") {
    sections.push([item("chartFromTable")]);
  } else if (only?.type === "chartShape") {
    sections.push([item("chartSettings")]);
  } else if (only?.type === "chemicalStructureShape") {
    sections.push([item("editChemistry")]);
  } else if (only?.type === "graph2dShape") {
    sections.push([
      item("graphSettings"),
      item("graphCrop"),
      item("graphOriginPick"),
      item("graphFillPick", !canEdit || only.props.spec.kind !== "cartesian"),
    ]);
  } else if (only?.type === "graph3dShape") {
    sections.push([item("graph3dSettings")]);
  } else if (only?.type === "image") {
    sections.push([
      ...(input.svgConvertible ? [item("svgConvert")] : []),
      item("imageCrop"),
      item("imageReplace"),
      item("imageResetCrop", !canEdit || !only.props.crop),
      item("imageNaturalSize"),
      { kind: "opacity", value: Math.min(1, Math.max(0, only.opacity ?? 1)), disabled: !canEdit },
    ]);
  }

  const grouping: ShapeMenuItem[] = [];
  if (input.canPlace) grouping.push(item("placement", false));
  if (units.length >= 2) grouping.push(item("group"));
  if (units.some((shape) => shape.type === "group")) grouping.push(item("ungroup"));
  if (grouping.length > 0) sections.push(grouping);

  if (only && canChangeOverlayShapeType(only)) {
    sections.push([item("changeShapeType")]);
  }

  sections.push([
    { kind: "submenu", id: "order", items: ARRANGE_ACTIONS.map((action) => item(`arrange.${action}`)) },
    { kind: "submenu", id: "rotate", items: TRANSFORM_ACTIONS.map((action) => item(`transform.${action}`)) },
  ]);
  if (units.length >= 2) {
    sections.push([{ kind: "grid", id: "align", items: ALIGN_ACTIONS.map((action) => item(`align.${action}`)) }]);
  }
  if (units.length >= 3) {
    sections.push(DISTRIBUTE_AXES.map((axis) => item(`distribute.${axis}`)));
  }

  sections.push([
    // ロックの切り替えと複製は、ロックしたままでもできる (複製はロックを外した写しを作る)。
    item(input.locked ? "unlock" : "lock", !canChange),
    // 素材への追加と PDF の書き出しは教材を書き換えないので、閲覧だけでも使える。
    ...(input.canSaveAsMaterial ? [item("saveAsMaterial", false)] : []),
    ...(input.canExportPdf ? [item("exportPdf", false)] : []),
    item("exportPng", false), item("exportSvg", false), item("copyImage", false),
    item("duplicate", !canChange),
    item("delete"),
  ]);

  return sections.flatMap((section, index) => index === 0 ? section : [{ kind: "separator" as const }, ...section]);
}

/** 項目を選んだときの操作。ほとんどは外からの要求 (`OverlayActionRequestInput`) と同じ形で、同じ処理を通る。 */
export type ShapeMenuAction =
  | Extract<OverlayActionRequestInput, { type: "duplicate" | "delete" | "arrange" | "align" | "distribute" | "group" | "ungroup" | "toggleLock" | "transform" | "shapeCommand" }>
  | { type: "editChemistry" }
  | { type: "svgConvert" }
  | { type: "saveAsMaterial" }
  | { type: "exportPdf" }
  | { type: "exportPng" | "exportSvg" | "copyImage" }
  | { type: "placement" };

/** 項目の操作。図形の種類の変更 (`changeShapeType`) は、種類の一覧をメニューの中に開くので、ここには無い。 */
export function shapeMenuItemAction(id: Exclude<ShapeMenuItemId, "changeShapeType">): ShapeMenuAction {
  switch (id) {
    case "chartFromTable":
    case "chartSettings":
    case "graphSettings":
    case "graphCrop":
    case "graphOriginPick":
    case "graphFillPick":
    case "imageCrop":
    case "imageReplace":
    case "imageResetCrop":
    case "imageNaturalSize":
      return { type: "shapeCommand", command: id };
    case "graph3dSettings":
      return { type: "shapeCommand", command: "graph3dSettings" };
    case "editChemistry":
    case "svgConvert":
    case "placement":
    case "saveAsMaterial":
    case "exportPdf":
    case "exportPng":
    case "exportSvg":
    case "copyImage":
    case "duplicate":
    case "delete":
    case "group":
    case "ungroup":
      return { type: id };
    case "lock":
    case "unlock":
      return { type: "toggleLock" };
    default:
      return compoundItemAction(id);
  }
}

function compoundItemAction(id: `${"arrange" | "transform" | "align" | "distribute"}.${string}`): ShapeMenuAction {
  const [kind, value] = id.split(".") as [string, string];
  if (kind === "arrange") return { type: "arrange", action: value as OverlayArrangeAction };
  if (kind === "transform") return { type: "transform", action: value as OverlayQuickTransformAction };
  if (kind === "align") return { type: "align", action: value as OverlayAlignAction };
  return { type: "distribute", axis: value as OverlayDistributeAxis };
}

/** メニューに出る項目 (下位メニュー・整列の並びの中も含む) を上から順に。検査と、項目ごとの扱いの確認に使う。 */
export function listShapeMenuItems(entries: readonly ShapeMenuEntry[]): ShapeMenuItem[] {
  return entries.flatMap((entry) => {
    if (entry.kind === "item") return [entry];
    if (entry.kind === "submenu" || entry.kind === "grid") return entry.items;
    return [];
  });
}

/** 選択カードは、詳細に存在する項目からだけ選ぶ。 */
export function quickShapeActions(entries: readonly ShapeMenuEntry[]) {
  const ids = new Set(listShapeMenuItems(entries).map(item => item.id));
  if (ids.has("unlock")) return ["unlock"] as const;
  const quick: (ShapeMenuItemId | FormatControl)[] = [];
  for (const entry of entries) {
    if (entry.kind === "format") quick.push(...entry.controls.filter(id => id !== "lineEndpoints"));
    if (entry.kind === "opacity") quick.push("opacity");
    if (entry.kind === "item" && [
      "imageCrop", "imageReplace", "graphSettings", "graphCrop", "graph3dSettings",
      "chartSettings", "chartFromTable", "group", "ungroup",
    ].includes(entry.id)) quick.push(entry.id);
  }
  return quick;
}
