/** Shared card-grid width; placement may shrink it to the compact panel width. */
export const GRAPH_SETTINGS_GRID_PANEL_WIDTH_PX = 620;

/**
 * グラフ設定パネルの配置計算。
 *
 * パネルはグラフを覆ってはならない（編集結果をリアルタイムに観察できることが目的）。
 * 右 → 左 → 下 の順に「グラフと交差しない置き場所」を探し、どこにも収まらないときだけ
 * viewport 端へ clamp する。DOM に触れない純粋関数にして単体テストで担保する。
 */

export interface GraphSettingsPanelRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface GraphSettingsPanelSize {
  width: number;
  height: number;
  /**
   * 横に置けないときに縮めてよい下限。省略時は `width` (= 縮めない)。
   * 広いパネルを固定幅のまま扱うと、狭い viewport で「グラフを覆わない」を満たせなくなる。
   */
  minWidth?: number;
}

export interface GraphSettingsPanelViewport {
  width: number;
  height: number;
  /** 上にある道具の帯の下端。パネルはここより上に出ない。その下が狭いとき (キーボードが出ている間など) は守らない。 */
  top?: number;
  /** 左右と下に置いた道具の、内側の端。パネルはその外へも出ない。間にパネルが入らないほど狭いときは守らない。 */
  left?: number;
  right?: number;
  bottom?: number;
}

export interface GraphSettingsPanelOffset {
  dx: number;
  dy: number;
}

export type GraphSettingsPanelSide = "right" | "left" | "below" | "clamped";

export interface GraphSettingsPanelPlacement {
  left: number;
  top: number;
  width: number;
  maxHeight: number;
  side: GraphSettingsPanelSide;
}

/** 幅は固定。`--graph-panel-width` と同じ値を保つこと。 */
export const GRAPH_SETTINGS_PANEL_WIDTH_PX = 300;
export const GRAPH_SETTINGS_PANEL_MARGIN_PX = 8;
export const GRAPH_SETTINGS_PANEL_GAP_PX = 12;
/** 帯の下に残る高さがこれより低いときは、帯に重ねてでもパネルを高くする。 */
const MIN_HEIGHT_UNDER_TOP_PX = 400;

export function getGraphSettingsPanelPlacement(
  graphRect: GraphSettingsPanelRect,
  panelSize: GraphSettingsPanelSize,
  viewport: GraphSettingsPanelViewport,
  manualOffset: GraphSettingsPanelOffset | null,
): GraphSettingsPanelPlacement {
  const margin = GRAPH_SETTINGS_PANEL_MARGIN_PX;
  const gap = GRAPH_SETTINGS_PANEL_GAP_PX;
  const widest = Math.max(1, panelSize.width || GRAPH_SETTINGS_PANEL_WIDTH_PX);
  const least = Math.min(widest, panelSize.minWidth ?? widest) + margin * 2;
  const between = { left: viewport.left ?? 0, right: Math.min(viewport.width, viewport.right ?? viewport.width) };
  const { left: start, right: end } = between.right - between.left >= least ? between : { left: 0, right: viewport.width };
  const lowest = Math.min(viewport.height, viewport.bottom ?? viewport.height);
  const ceiling = viewport.top !== undefined && lowest - viewport.top >= MIN_HEIGHT_UNDER_TOP_PX ? viewport.top : 0;
  const floor = lowest - ceiling >= MIN_HEIGHT_UNDER_TOP_PX ? lowest : viewport.height;
  const preferredWidth = Math.min(widest, Math.max(1, end - start - margin * 2));
  const minWidth = Math.min(Math.max(1, panelSize.minWidth ?? preferredWidth), preferredWidth);
  let maxHeight = Math.max(1, floor - ceiling - margin * 2);
  let height = Math.min(Math.max(1, panelSize.height), maxHeight);
  const graphRight = graphRect.left + graphRect.width;
  const graphBottom = graphRect.top + graphRect.height;

  // 横に置ける幅。希望幅に足りなくても下限まで縮めば置けるなら、覆うより縮むほうがよい。
  const roomOnRight = end - margin - (graphRight + gap);
  const roomOnLeft = graphRect.left - gap - margin - start;
  const roomBelow = floor - margin - (graphBottom + gap);

  let side: GraphSettingsPanelSide;
  let width: number;

  if (roomOnRight >= minWidth) {
    side = "right";
    width = Math.min(preferredWidth, roomOnRight);
  } else if (roomOnLeft >= minWidth) {
    side = "left";
    width = Math.min(preferredWidth, roomOnLeft);
  } else if (roomBelow >= Math.min(height, 160)) {
    // A scrollable settings body can fit below the graph even when its full content cannot.
    side = "below";
    width = preferredWidth;
    maxHeight = Math.min(maxHeight, roomBelow);
    height = Math.min(height, maxHeight);
  } else {
    side = "clamped";
    width = preferredWidth;
  }

  const clampLeft = (value: number): number =>
    Math.max(start + margin, Math.min(value, end - margin - width));
  const clampTop = (value: number): number =>
    Math.max(ceiling + margin, Math.min(value, floor - margin - height));

  let left: number;
  let top: number;

  if (side === "right") {
    left = graphRight + gap;
    top = clampTop(graphRect.top);
  } else if (side === "left") {
    left = graphRect.left - gap - width;
    top = clampTop(graphRect.top);
  } else if (side === "below") {
    left = clampLeft(graphRect.left);
    top = graphBottom + gap;
  } else {
    // どの側にも収まらない狭い viewport。グラフに重なるが、画面外へ出すよりはよい。
    side = "clamped";
    left = clampLeft(end - margin - width);
    top = clampTop(graphRect.top);
  }

  if (manualOffset) {
    // 自動配置を基準に移動量だけ足す。グラフが動いてもユーザーが決めた相対位置が残る。
    left += manualOffset.dx;
    top += manualOffset.dy;
  }

  return {
    left: clampLeft(left),
    top: clampTop(top),
    width,
    maxHeight,
    side,
  };
}

/**
 * パネルが避ける範囲。ふつうはグラフだけ。道具の帯 (`avoid`) に重なる置き場所になるときは、帯も合わせた範囲にする。
 * 合わせるとどの側にも置けなくなるなら、帯よりグラフを優先する。
 */
export function getGraphSettingsPanelAnchor(
  graphRect: GraphSettingsPanelRect,
  avoid: GraphSettingsPanelRect | null | undefined,
  panelSize: GraphSettingsPanelSize,
  viewport: GraphSettingsPanelViewport,
): GraphSettingsPanelRect {
  if (!avoid) {
    return graphRect;
  }
  const { left, top, width, maxHeight } = getGraphSettingsPanelPlacement(graphRect, panelSize, viewport, null);
  const height = Math.min(panelSize.height, maxHeight);
  const overlaps = left < avoid.left + avoid.width && avoid.left < left + width
    && top < avoid.top + avoid.height && avoid.top < top + height;
  if (!overlaps) {
    return graphRect;
  }
  const joined = { left: Math.min(graphRect.left, avoid.left), top: Math.min(graphRect.top, avoid.top), width: 0, height: 0 };
  joined.width = Math.max(graphRect.left + graphRect.width, avoid.left + avoid.width) - joined.left;
  joined.height = Math.max(graphRect.top + graphRect.height, avoid.top + avoid.height) - joined.top;
  return getGraphSettingsPanelPlacement(joined, panelSize, viewport, null).side === "clamped" ? graphRect : joined;
}

/** カードと詳細の間。カードどうしの間 (`.cardGrid` の 8px) より狭くし、詳細へ移る途中で隣のカードに乗らないようにする。 */
export const GRAPH_CARD_DETAILS_GAP_PX = 4;
const CARD_DETAILS_WIDTH_PX = 380;
/** 横に置くときに縮めてよい下限。カードの最小幅と同じで、「x の範囲」の1行が折り返さずに収まる。 */
const CARD_DETAILS_MIN_WIDTH_PX = 258;
const CARD_DETAILS_MAX_HEIGHT_PX = 640;

/**
 * カードに乗ると開く詳細の置き場所。開いたカードは覆わず (名前と主式をそのまま押せる)、変えた結果が見えるよう、
 * パネルの左端より左にある図も覆わない。カードの右、左、どちらにも入らない1列のパネルでは上下の広いほうに置く。
 */
export function getGraphCardDetailsPlacement(
  card: GraphSettingsPanelRect,
  panelLeft: number,
  contentHeight: number,
  viewport: GraphSettingsPanelViewport,
): Omit<GraphSettingsPanelPlacement, "side"> {
  const margin = GRAPH_SETTINGS_PANEL_MARGIN_PX;
  const gap = GRAPH_CARD_DETAILS_GAP_PX;
  const cardRight = card.left + card.width;
  const cardBottom = card.top + card.height;
  const roomOnRight = viewport.width - margin - (cardRight + gap);
  const roomOnLeft = card.left - gap - (panelLeft + margin);
  const roomBeside = roomOnRight >= CARD_DETAILS_MIN_WIDTH_PX ? roomOnRight : roomOnLeft;

  if (roomBeside >= CARD_DETAILS_MIN_WIDTH_PX) {
    const width = Math.min(CARD_DETAILS_WIDTH_PX, roomBeside);
    const maxHeight = Math.min(CARD_DETAILS_MAX_HEIGHT_PX, viewport.height - margin * 2);
    const lowestTop = viewport.height - margin - Math.min(contentHeight, maxHeight);
    return {
      left: roomBeside === roomOnRight ? cardRight + gap : card.left - gap - width,
      top: Math.max(margin, Math.min(card.top, lowestTop)),
      width,
      maxHeight,
    };
  }

  const roomBelow = viewport.height - margin - (cardBottom + gap);
  const roomAbove = card.top - gap - margin;
  const below = roomBelow >= Math.min(contentHeight, roomAbove);
  const maxHeight = Math.min(CARD_DETAILS_MAX_HEIGHT_PX, Math.max(0, below ? roomBelow : roomAbove));
  const width = Math.min(CARD_DETAILS_WIDTH_PX, viewport.width - margin * 2);
  return {
    left: Math.max(margin, Math.min(card.left, viewport.width - margin - width)),
    top: below ? cardBottom + gap : card.top - gap - Math.min(contentHeight, maxHeight),
    width,
    maxHeight,
  };
}
