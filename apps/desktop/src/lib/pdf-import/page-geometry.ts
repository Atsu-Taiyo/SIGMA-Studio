import type { PageOrientation } from "@/features/document";

/**
 * 1ページの紙面の寸法を、描いた絵から測る。AI が「再現して」と頼まれたとき、用紙・段・枠を
 * 画像の見た目から推し量らずに済むよう、教材の道具へそのまま渡せる値にして返す。
 *
 * PDF の描画命令ではなく画素から測る。スキャンした PDF にも同じ手順が効き、線の引き方
 * (線・細い塗り・画像) の違いも受けない。位置と長さは、紙の左上を原点とする CSS px (96dpi)。
 */
export type PageLineStyle = "solid" | "dashed" | "dotted" | "double";

export interface PageGeometryFrame {
  x: number;
  y: number;
  w: number;
  h: number;
  style: PageLineStyle;
  lineWidthPx: number;
  /** 角が丸い枠。 */
  rounded?: true;
  /** 上辺が途切れて、そこに見出しが入っている枠。 */
  titleOnBorder?: true;
  /** 吹き出しの口の先。`insert_shape` の `tailTip` と同じく、枠の左上からの相対座標。 */
  tailTip?: { x: number; y: number };
  /** 中が罫線で区切られた枠 (表)。 */
  grid?: { rows: number; columns: number };
  /** 左から数えた段 (1始まり)。複数の段にまたがるときは無い。 */
  column?: number;
  /** 枠の中の文字の始まり。どの枠かを見分ける手がかり。 */
  text?: string;
  /** 枠の中の文字の大きさと揃え。 */
  fontSizePt?: number;
  textAlign?: "left" | "center";
  /**
   * 文を囲む枠を、本文の箱にする指定。`blocks` に中の文を入れれば、そのまま本文のブロックになる。
   * 枠が文と一緒に流れるので、行の送りがずれても線が文字に重ならない。
   */
  boxBlock?: PageGeometryBoxArgs;
  /** `insert_shape` にそのまま渡せる引数。吹き出しと、本文の流れに入らない枠 (空の枠・横に文が並ぶ枠) だけに付く。 */
  insertShape?: PageGeometryShapeArgs;
}

export interface PageGeometryBoxArgs {
  type: "boxBlock";
  styleId: "fancybox" | "itembox";
  frame: {
    titleVisible?: false;
    borderWidthPx: number;
    borderStyle: PageLineStyle;
    cornerStyle?: "round";
    /** 枠の外の空き。左右は段の端から、上下は前後の行から。ほかの枠の中にある枠には、上下は無い。 */
    marginPx: { left: number; right: number; top?: number; bottom?: number };
    paddingPx: { top: number; right: number; bottom: number; left: number };
  };
}

type ShapeSize = "xs" | "s" | "m" | "l" | "xl";
export type PageGeometryShapeArgs =
  | { kind: "callout"; x: number; y: number; w: number; h: number; tailTip: { x: number; y: number }; cornerRadius: number; size: ShapeSize; dash?: "dashed" | "dotted"; fontSize?: number; textAlign?: "left" | "center" }
  | { kind: "rectangle"; x: number; y: number; w: number; h: number; size: ShapeSize; dash?: "dashed" | "dotted"; stackLayer: "background" }
  | { kind: "line"; start: { x: number; y: number }; end: { x: number; y: number }; size: ShapeSize; dash?: "dashed" | "dotted" };

export interface PageGeometryLine {
  direction: "horizontal" | "vertical";
  x: number;
  y: number;
  length: number;
  style: PageLineStyle;
  widthPx: number;
  insertShape: PageGeometryShapeArgs;
}

export interface PageGeometryBand { y: number; h: number; text?: string; rule?: { style: PageLineStyle; widthPx: number; insertShape: PageGeometryShapeArgs } }

export interface PageGeometry {
  /** `update_page_layout` の引数と同じ名前。 */
  pageLayout: {
    preset: "A4" | "A3" | "B5" | "B4" | "custom";
    orientation: PageOrientation;
    customSizeMm?: { widthMm: number; heightMm: number };
    marginsMm: { top: number; right: number; bottom: number; left: number };
  };
  /** `update_column_layout` (scope: document) の引数と同じ名前。 */
  columnLayout: {
    columnCount: number;
    columnGapMm?: number;
    columnRule?: { style: PageLineStyle; widthPx: number };
  };
  pageWidthPx: number;
  pageHeightPx: number;
  /** 本文の範囲。`marginsMm` の内側。 */
  columnTopPx: number;
  columnBottomPx: number;
  /** 各段の左端と幅。 */
  columns: Array<{ x: number; w: number }>;
  header?: PageGeometryBand;
  footer?: PageGeometryBand;
  bodyFontSizePt?: number;
  /** 行の送り ÷ 文字の大きさ。 */
  lineHeight?: number;
  frames: PageGeometryFrame[];
  lines: PageGeometryLine[];
}

/** ページの文字。位置と大きさは CSS px、`y` はベースライン。 */
export interface PageGeometryText { text: string; x: number; y: number; w: number; fontSizePx: number }

export interface PageGeometryInput {
  /** 1 = インク。`width * height` 個。 */
  ink: Uint8Array;
  width: number;
  height: number;
  widthPt: number;
  heightPt: number;
  texts?: readonly PageGeometryText[];
}

const MM_PER_PT = 25.4 / 72;
const CSS_PX_PER_MM = 96 / 25.4;
const PAPERS = [["A4", 210, 297], ["A3", 297, 420], ["B5", 182, 257], ["B4", 257, 364]] as const;
const MAX_FRAMES = 40;
const MAX_LINES = 16;

/** 絵の上の線分。`pos` は線の太さの中央、`from`〜`to` は線の向きの範囲 (いずれも画素)。 */
interface Segment { pos: number; first: number; last: number; from: number; to: number; style: PageLineStyle }
interface Box { left: number; right: number; top: number; bottom: number }

/** 線の太さと種類を、`insert_shape` の size と dash に置き換える (二重線の図形は無いので実線にする)。 */
function strokeArgs(style: PageLineStyle, widthPx: number): { size: ShapeSize; dash?: "dashed" | "dotted" } {
  const sizes = [["xs", 0.75], ["s", 1.25], ["m", 2], ["l", 3], ["xl", 5]] as const;
  const size = sizes.reduce((best, item) => Math.abs(item[1] - widthPx) < Math.abs(best[1] - widthPx) ? item : best)[0];
  return { size, ...(style === "dashed" || style === "dotted" ? { dash: style } : {}) };
}

export function analyzePageGeometry(input: PageGeometryInput): PageGeometry | null {
  const { width, height } = input;
  const widthMm = input.widthPt * MM_PER_PT;
  const heightMm = input.heightPt * MM_PER_PT;
  if (!(widthMm > 0) || !(heightMm > 0) || width < 50 || height < 50) return null;
  const mm = width / widthMm;
  const px = (value: number) => Math.round(value / mm * CSS_PX_PER_MM);
  // にじんだ端の画素も数えているので、平均して半画素ぶん太く出る。
  const linePx = (thickness: number) => Math.max(0.5, Math.round((thickness - 0.5) / mm * CSS_PX_PER_MM * 4) / 4);

  const horizontal = findSegments(input.ink, width, height, mm);
  const vertical = findSegments(transpose(input.ink, width, height), height, width, mm);
  const boxes = findFrames(horizontal, vertical, mm);
  for (const box of boxes) if (box.style === "solid" && !box.titleOnBorder) box.tail = findTail(input.ink, width, height, box, mm);
  const inBox = new Set(boxes.flatMap((box) => box.members));

  const ink = boundsOf(input.ink, width, height, { left: 0, right: width - 1, top: 0, bottom: height - 1 });
  const paper = paperOf(widthMm, heightMm);
  const base = { pageWidthPx: px(width), pageHeightPx: px(height), columnTopPx: 0, columnBottomPx: px(height) };
  if (!ink) {
    return {
      ...base,
      pageLayout: { ...paper, marginsMm: { top: 20, right: 20, bottom: 20, left: 20 } },
      columnLayout: { columnCount: 1 }, columns: [], frames: [], lines: [],
    };
  }

  const texts = (input.texts ?? []).filter((item) => item.text.trim());
  const toCss = (value: number) => value / mm * CSS_PX_PER_MM;
  const textIn = (box: Box, limit: number): string | undefined => {
    const text = texts
      .filter((item) => {
        const x = item.x + item.w / 2;
        const y = item.y - item.fontSizePx / 2;
        return x >= toCss(box.left) && x <= toCss(box.right) && y >= toCss(box.top) && y <= toCss(box.bottom);
      })
      // 独自の書体は、文字の代わりに制御文字や私用領域の番号を返すことがある。読めないので出さない。
      .map((item) => item.text.replace(/[\p{Cc}\p{Co}]/gu, " ").trim()).filter(Boolean).join(" ").replace(/\s+/g, " ")
      .replace(/(?<=[\u3000-\u9fff]) (?=[\u3000-\u9fff])/g, "").slice(0, limit).trim();
    return text || undefined;
  };

  const { body, header, headerRule, footer } = splitBands(input.ink, width, height, ink, horizontal.filter((line) => !inBox.has(line)), mm);
  const columns = findColumns(input.ink, width, body, vertical.filter((line) => !inBox.has(line)), horizontal, boxes, mm);
  const columnOf = (left: number, right: number) => {
    const index = columns.ranges.findIndex((range) => left >= range.left - 2 * mm && right <= range.right + 2 * mm);
    return columns.ranges.length > 1 && index >= 0 ? index + 1 : undefined;
  };

  const typography = measureText(texts.filter((item) => item.y >= toCss(body.top) && item.y <= toCss(body.bottom)), columns.ranges.map((range) => ({ left: toCss(range.left), right: toCss(range.right) })));
  const boxBlocks = flowBoxes({ ink: input.ink, width, height, mm, boxes, ranges: columns.ranges, body });
  // 行の送りのうち、文字の上と下に付く空き。箱の余白に数えると、二重に空く。
  const leading = (fontSizePt: number | undefined) => Math.max(0, ((typography.lineHeight ?? 1.6) - 1) / 2 * (fontSizePt ?? typography.bodyFontSizePt ?? 10) / 0.75);

  // 段の端にそろう枠に出る数pxは、測り方の揺れ。
  const side = <K extends "left" | "right">(name: K, value: number) => ({ [name]: px(value) > 3 ? px(value) : 0 }) as Record<K, number>;

  const frames = boxes.map((box): PageGeometryFrame => {
    const column = columnOf(box.left, box.right);
    const text = textIn(box, 24);
    const place = { x: px(box.left), y: px(box.top), w: px(box.right - box.left), h: px(box.bottom - box.top) };
    const lineWidthPx = linePx(box.thickness);
    const tailTip = box.tail ? { x: px(box.tail.x - box.left), y: px(box.tail.y - box.top) } : null;
    const inner = textStyleIn(texts, { left: toCss(box.left), right: toCss(box.right), top: toCss(box.top), bottom: toCss(box.bottom) });
    const flow = boxBlocks.get(box);
    const boxBlock: PageGeometryBoxArgs | undefined = flow && {
      type: "boxBlock",
      styleId: box.titleOnBorder ? "itembox" : "fancybox",
      frame: {
        ...(box.titleOnBorder ? {} : { titleVisible: false as const }),
        borderWidthPx: lineWidthPx, borderStyle: box.style, ...(box.rounded ? { cornerStyle: "round" as const } : {}),
        marginPx: {
          ...side("left", flow.margin.left), ...side("right", flow.margin.right),
          ...(flow.gap ? {
            top: Math.max(0, Math.round(px(flow.gap.top) - leading(undefined))),
            bottom: Math.max(0, Math.round(px(flow.gap.bottom) - leading(undefined))),
          } : {}),
        },
        paddingPx: {
          top: Math.max(0, Math.round(px(flow.padding.top) - leading(inner.fontSizePt))), right: px(flow.padding.right),
          bottom: Math.max(0, Math.round(px(flow.padding.bottom) - leading(inner.fontSizePt))), left: px(flow.padding.left),
        },
      },
    };
    // 番号を囲む小さな枠は囲み文字、罫線で区切られた枠は表で作る。
    const drawn = !flow && box.rows * box.columns === 1 && !box.titleOnBorder && box.right - box.left >= 15 * mm;
    return {
      ...place,
      style: box.style, lineWidthPx,
      ...(box.rounded ? { rounded: true as const } : {}),
      ...(box.titleOnBorder ? { titleOnBorder: true as const } : {}),
      ...(tailTip ? { tailTip } : {}),
      ...(box.rows * box.columns > 1 ? { grid: { rows: box.rows, columns: box.columns } } : {}),
      ...(column ? { column } : {}),
      ...(text ? { text } : {}),
      ...inner,
      ...(tailTip
        ? { insertShape: { kind: "callout" as const, ...place, tailTip, cornerRadius: box.rounded ? 12 : 0, ...strokeArgs(box.style, lineWidthPx), ...(inner.fontSizePt ? { fontSize: inner.fontSizePt } : {}), ...(inner.textAlign ? { textAlign: inner.textAlign } : {}) } }
        : boxBlock ? { boxBlock } : drawn ? { insertShape: { kind: "rectangle" as const, ...place, ...strokeArgs(box.style, lineWidthPx), stackLayer: "background" as const } } : {}),
    };
  }).sort((a, b) => (a.column ?? 0) - (b.column ?? 0) || a.y - b.y || a.x - b.x).slice(0, MAX_FRAMES);

  const lineArgs = (segment: Segment, direction: "horizontal" | "vertical"): PageGeometryShapeArgs => {
    const [from, to, pos] = [px(segment.from), px(segment.to), px(segment.pos)];
    return {
      kind: "line",
      start: direction === "horizontal" ? { x: from, y: pos } : { x: pos, y: from },
      end: direction === "horizontal" ? { x: to, y: pos } : { x: pos, y: to },
      ...strokeArgs(segment.style, linePx(segment.last - segment.first + 1)),
    };
  };
  const lines = [
    ...horizontal.map((segment) => ({ segment, direction: "horizontal" as const })),
    ...vertical.map((segment) => ({ segment, direction: "vertical" as const })),
  ]
    .filter(({ segment }) => !inBox.has(segment) && segment !== columns.rule && segment !== headerRule && segment.to - segment.from >= 25 * mm)
    // 枠の辺と、枠の中の線 (表の罫線など) は、枠のほうで伝えてある。
    .filter(({ segment, direction }) => !boxes.some((box) => direction === "horizontal"
      ? segment.pos >= box.top - mm && segment.pos <= box.bottom + mm && segment.from >= box.left - mm && segment.to <= box.right + mm
      : segment.pos >= box.left - mm && segment.pos <= box.right + mm && segment.from >= box.top - mm && segment.to <= box.bottom + mm))
    .filter(({ segment, direction }) => direction === "vertical" || !isFractionBar(input.ink, width, height, segment, mm))
    .map(({ segment, direction }): PageGeometryLine => ({
      direction,
      x: px(direction === "horizontal" ? segment.from : segment.pos),
      y: px(direction === "horizontal" ? segment.pos : segment.from),
      length: px(segment.to - segment.from),
      style: segment.style,
      widthPx: linePx(segment.last - segment.first + 1),
      insertShape: lineArgs(segment, direction),
    }))
    .sort((a, b) => b.length - a.length).slice(0, MAX_LINES);

  const band = (box: Box | null): PageGeometryBand | undefined => {
    if (!box) return undefined;
    const text = textIn(box, 60);
    return { y: px(box.top), h: px(box.bottom - box.top), ...(text ? { text } : {}) };
  };
  const headerBand = band(header);
  if (headerBand && headerRule) headerBand.rule = { style: headerRule.style, widthPx: linePx(headerRule.last - headerRule.first + 1), insertShape: lineArgs(headerRule, "horizontal") };
  const footerBand = band(footer);
  const roundMm = (value: number) => Math.max(0, Math.round(value / mm * 2) / 2);

  return {
    ...base,
    columnTopPx: px(body.top),
    columnBottomPx: px(body.bottom),
    pageLayout: {
      ...paper,
      marginsMm: {
        top: roundMm(body.top), right: roundMm(width - 1 - body.right),
        bottom: roundMm(height - 1 - body.bottom), left: roundMm(body.left),
      },
    },
    columnLayout: {
      columnCount: columns.ranges.length,
      ...(columns.ranges.length > 1 ? { columnGapMm: roundMm(columns.gap) } : {}),
      ...(columns.rule ? { columnRule: { style: columns.rule.style, widthPx: linePx(columns.rule.last - columns.rule.first + 1) } } : {}),
    },
    columns: columns.ranges.map((range) => ({ x: px(range.left), w: px(range.right - range.left) })),
    ...(headerBand ? { header: headerBand } : {}),
    ...(footerBand ? { footer: footerBand } : {}),
    ...typography,
    frames,
    lines,
  };
}

/**
 * 元の枠があるはずの場所に、4辺の線が引いてあるかを確かめる。文字が枠の線に重なっていると
 * 紙面全体からの測定では枠と読めないので、見比べるときはこちらでも探す。見つかれば、その位置を返す。
 */
export function findExpectedFrame(
  page: Pick<PageGeometryInput, "ink" | "width" | "height" | "widthPt">,
  frame: PageGeometryFrame,
): PageGeometryFrame | null {
  const scale = page.width / (page.widthPt / 72 * 96);
  const needed = frame.style === "dashed" || frame.style === "dotted" ? 0.35 : frame.tailTip ? 0.6 : 0.85;
  const [left, right, top, bottom] = [frame.x, frame.x + frame.w, frame.y, frame.y + frame.h].map((value) => Math.round(value * scale)) as [number, number, number, number];
  /** `expected` の近くで、`from`〜`to` にいちばん長く線が続く位置。 */
  const nearestLine = (expected: number, from: number, to: number, reach: number, horizontal: boolean): number | null => {
    const limit = horizontal ? page.height : page.width;
    let best: { position: number; share: number } | null = null;
    for (let distance = 0; distance <= reach * scale; distance += 1) {
      for (const position of distance === 0 ? [expected] : [expected - distance, expected + distance]) {
        if (position < 0 || position >= limit) continue;
        let inked = 0;
        for (let at = from; at <= to; at += 1) inked += page.ink[horizontal ? position * page.width + at : at * page.width + position] ?? 0;
        const share = inked / (to - from + 1);
        if (share > (best?.share ?? 0) + 0.05) best = { position, share };
      }
    }
    return best && best.share >= needed ? best.position : null;
  };
  const inset = Math.round(4 * scale);
  const reachY = 24;
  const y1 = nearestLine(top, left + inset, right - inset, reachY, true);
  const y2 = nearestLine(bottom, left + inset, right - inset, reachY, true);
  if (y1 === null || y2 === null || y2 <= y1) return null;
  const x1 = nearestLine(left, y1 + inset, y2 - inset, 14, false);
  const x2 = nearestLine(right, y1 + inset, y2 - inset, 14, false);
  if (x1 === null || x2 === null || x2 <= x1) return null;
  const css = (value: number) => Math.round(value / scale);
  return { ...frame, x: css(x1), y: css(y1), w: css(x2 - x1), h: css(y2 - y1) };
}

/**
 * 枠の線が文字を貫いている所の数。線の両側のすぐ外にインクが続く所を1か所と数える。
 * 本文の上に置いた枠が行の送りとずれたときと、文が枠からはみ出したときに出る。
 */
export function countLineCrossings(page: Pick<PageGeometryInput, "ink" | "width" | "height" | "widthPt">, frame: PageGeometryFrame): number {
  const scale = page.width / (page.widthPt / 72 * 96);
  // 線の外側に、字の画が続いていると見なす長さ。長くすると、斜めの画を見落とす。
  const beyond = Math.max(1, Math.round(scale));
  const inset = Math.ceil(5 * scale);
  const [left, right, top, bottom] = [frame.x, frame.x + frame.w, frame.y, frame.y + frame.h].map((value) => Math.round(value * scale)) as [number, number, number, number];
  const crossings = (expected: number, from: number, to: number, horizontal: boolean): number => {
    const limit = horizontal ? page.height : page.width;
    const inked = (position: number, at: number) => position >= 0 && position < limit
      && page.ink[horizontal ? position * page.width + at : at * page.width + position] === 1;
    const inkAt = (position: number) => { let total = 0; for (let at = from; at <= to; at += 1) if (inked(position, at)) total += 1; return total; };
    // 文字に重なった線は、測った位置が数pxずれる。いちばん濃い行 (列) を近くで探し、そこから線の太さぶん広げる。
    const reach = Math.ceil(6 * scale);
    let line = expected;
    for (let position = expected - reach; position <= expected + reach; position += 1) if (inkAt(position) > inkAt(line)) line = position;
    const enough = inkAt(line) * 0.8;
    if (enough === 0) return 0;
    let [first, last] = [line, line];
    while (inkAt(first - 1) >= enough) first -= 1;
    while (inkAt(last + 1) >= enough) last += 1;
    // 斜めや曲がった画は、線の上と下で少し横にずれて出る。
    const slant = Math.max(1, Math.round(1.5 * scale));
    const touches = (position: number, at: number) => { for (let shift = -slant; shift <= slant; shift += 1) if (inked(position, at + shift)) return true; return false; };
    let count = 0;
    let inside = false;
    for (let at = from; at <= to; at += 1) {
      const through = touches(first - beyond, at) && touches(last + beyond, at);
      if (through && !inside) count += 1;
      inside = through;
    }
    return count;
  };
  return crossings(top, left + inset, right - inset, true) + crossings(bottom, left + inset, right - inset, true)
    + crossings(left, top + inset, bottom - inset, false) + crossings(right, top + inset, bottom - inset, false);
}

interface FlowBox { margin: { left: number; right: number }; gap?: { top: number; bottom: number }; padding: Box }

/**
 * 本文の箱にできる枠と、その左右の空きと内側の余白 (画素)。1つの段に収まり、中に文があり、横に
 * 本文が並ばないものに限る。吹き出しは本文に重ねて置くものなので、横にあっても並びとは数えない。
 */
function flowBoxes({ ink, width, height, mm, boxes, ranges, body }: {
  ink: Uint8Array; width: number; height: number; mm: number; boxes: readonly FrameBox[]; ranges: ReadonlyArray<{ left: number; right: number }>; body: Box;
}): Map<FrameBox, FlowBox> {
  const floating = boxes.filter((box) => box.tail).map((box): Box => ({
    left: Math.min(box.left, box.tail!.x) - mm, right: Math.max(box.right, box.tail!.x) + mm,
    top: Math.min(box.top, box.tail!.y) - mm, bottom: Math.max(box.bottom, box.tail!.y) + mm,
  }));
  const paddingOf = (box: FrameBox): Box | null => {
    const edge = box.thickness / 2 + 0.3 * mm;
    const inner = boundsOf(ink, width, height, { left: box.left + edge, right: box.right - edge, top: box.top + edge, bottom: box.bottom - edge });
    if (!inner) return null;
    const left = Math.max(0, inner.left - box.left - box.thickness / 2);
    // 右の空きは行の長さしだいで広く出る。左と同じより広げると、元に無い折り返しができる。
    return { left, right: Math.min(left, Math.max(0, box.right - box.thickness / 2 - inner.right)), top: Math.max(0, inner.top - box.top - box.thickness / 2), bottom: Math.max(0, box.bottom - box.thickness / 2 - inner.bottom) };
  };
  const flow = new Map<FrameBox, FlowBox>();
  for (const box of boxes) {
    if (box.tail || box.rows * box.columns > 1 || box.right - box.left < 15 * mm) continue;
    const padding = paddingOf(box);
    if (!padding) continue;
    const outer = boxes
      .filter((other) => other !== box && !other.tail && other.left <= box.left && other.right >= box.right && other.top <= box.top && other.bottom >= box.bottom)
      .sort((a, b) => (a.right - a.left) - (b.right - b.left))[0];
    const outerPadding = outer && paddingOf(outer);
    const range = outer && outerPadding
      ? { left: outer.left + outerPadding.left, right: outer.right - outerPadding.right }
      : ranges.find((item) => box.left >= item.left - 2 * mm && box.right <= item.right + 2 * mm);
    if (!range) continue;
    const occupied = (y: number, from: number, to: number) => {
      for (let x = Math.ceil(from); x <= to; x += 1) {
        if (ink[y * width + x] && !floating.some((item) => x >= item.left && x <= item.right && y >= item.top && y <= item.bottom)) return true;
      }
      return false;
    };
    const beside = (from: number, to: number) => {
      for (let y = Math.ceil(box.top + mm); y <= box.bottom - mm; y += 1) if (occupied(y, from, to)) return true;
      return false;
    };
    /** 枠の外側で、次に文字か線が出てくるまでの空き。段の端まで何も無ければ、上は端まで、下は 0。 */
    const gapFrom = (edge: number, step: -1 | 1) => {
      let y = Math.round(edge + step * (box.thickness / 2 + 0.4 * mm));
      while (y > body.top && y < body.bottom && !occupied(y, range.left, range.right)) y += step;
      return step === 1 && y >= body.bottom ? 0 : Math.abs(y - edge);
    };
    if (beside(range.left + mm, box.left - mm) || beside(box.right + mm, range.right - mm)) continue;
    flow.set(box, { margin: { left: Math.max(0, box.left - range.left), right: Math.max(0, range.right - box.right) }, ...(outer ? {} : { gap: { top: gapFrom(box.top, -1), bottom: gapFrom(box.bottom, 1) } }), padding });
  }
  return flow;
}

function paperOf(widthMm: number, heightMm: number): Pick<PageGeometry["pageLayout"], "preset" | "orientation" | "customSizeMm"> {
  const orientation: PageOrientation = widthMm > heightMm ? "landscape" : "portrait";
  const short = Math.min(widthMm, heightMm);
  const long = Math.max(widthMm, heightMm);
  const known = PAPERS.find(([, w, h]) => Math.abs(short - w) <= 2 && Math.abs(long - h) <= 2);
  return known
    ? { preset: known[0], orientation }
    : { preset: "custom", orientation, customSizeMm: { widthMm: Math.round(widthMm * 10) / 10, heightMm: Math.round(heightMm * 10) / 10 } };
}

function transpose(ink: Uint8Array, width: number, height: number): Uint8Array {
  const result = new Uint8Array(ink.length);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) result[x * height + y] = ink[y * width + x]!;
  }
  return result;
}

/**
 * 横の線を探す。実線は途切れない長い並び、破線・点線は「上下が空いた細い並び」のくり返しで見分ける。
 * 後の条件が無いと、文字の行も短い並びのくり返しに見える。
 */
function findSegments(ink: Uint8Array, width: number, height: number, mm: number): Segment[] {
  const maxThickness = Math.max(3, Math.ceil(1.3 * mm));
  const minSolid = 5 * mm;
  const minDashed = 15 * mm;
  const maxGap = 2.5 * mm;
  const clear = Math.max(2, Math.round(0.5 * mm));
  // その画素を通る縦の並びが線の太さに収まり、上下が空いているか。
  const thin = new Uint8Array(ink.length);
  for (let x = 0; x < width; x += 1) {
    let start = -1;
    let previousEnd = -clear - 1;
    for (let y = 0; y <= height; y += 1) {
      const on = y < height && ink[y * width + x] === 1;
      if (on && start < 0) start = y;
      if (!on && start >= 0) {
        if (y - start <= maxThickness) {
          let next = y;
          while (next < Math.min(height, y + clear) && ink[next * width + x] === 0) next += 1;
          const isolated = start - previousEnd >= clear && (next >= height || next - y >= clear);
          for (let row = start; row < y; row += 1) thin[row * width + x] = isolated ? 2 : 1;
        }
        previousEnd = y;
        start = -1;
      }
    }
  }

  const raw: Segment[] = [];
  for (let y = 0; y < height; y += 1) {
    const runs: Array<{ from: number; to: number; isolated: number }> = [];
    for (let x = 0; x < width; x += 1) {
      if (!thin[y * width + x]) continue;
      const from = x;
      let isolated = 0;
      while (x < width && thin[y * width + x]) {
        if (thin[y * width + x] === 2) isolated += 1;
        x += 1;
      }
      runs.push({ from, to: x - 1, isolated });
    }
    let index = 0;
    while (index < runs.length) {
      const run = runs[index]!;
      if (run.to - run.from + 1 >= minSolid) {
        // 線に交わる縦線の所で、わずかに途切れることがある。
        let to = run.to;
        while (index + 1 < runs.length && runs[index + 1]!.from - to <= maxThickness + 1 && runs[index + 1]!.to - runs[index + 1]!.from + 1 >= minSolid) {
          index += 1;
          to = runs[index]!.to;
        }
        raw.push({ pos: y, first: y, last: y, from: run.from, to, style: "solid" });
        index += 1;
        continue;
      }
      // 上下の空いた短い並びが、近い間隔で続くところ。
      const group = [run];
      while (index + 1 < runs.length) {
        const next = runs[index + 1]!;
        if (next.from - group.at(-1)!.to > maxGap || next.to - next.from + 1 >= minSolid) break;
        group.push(next);
        index += 1;
      }
      index += 1;
      const from = group[0]!.from;
      const to = group.at(-1)!.to;
      const inked = group.reduce((sum, item) => sum + item.to - item.from + 1, 0);
      const isolated = group.reduce((sum, item) => sum + item.isolated, 0);
      const crossed = countCrossed(ink, thin, width, y, from, to);
      if (to - from + 1 >= minDashed && group.length >= 6 && isolated >= inked * 0.85 && crossed <= (to - from + 1) * 0.1) {
        const average = inked / group.length;
        raw.push({ pos: y, first: y, last: y, from, to, style: average <= Math.max(3, 0.6 * mm) ? "dotted" : "dashed" });
      }
    }
  }
  return pairDoubleLines(joinRows(raw, maxThickness, mm), mm);
}

/** 並びの範囲のうち、線より太いもの (文字など) が通っている画素の数。 */
function countCrossed(ink: Uint8Array, thin: Uint8Array, width: number, y: number, from: number, to: number): number {
  let count = 0;
  for (let x = from; x <= to; x += 1) if (ink[y * width + x] && !thin[y * width + x]) count += 1;
  return count;
}

/** となり合う行の並びを、太さのある 1 本の線にまとめる。 */
function joinRows(raw: readonly Segment[], maxThickness: number, mm: number): Segment[] {
  const done: Segment[] = [];
  let open: Segment[] = [];
  for (const item of raw) {
    const still: Segment[] = [];
    for (const line of open) (item.first - line.last > 1 ? done : still).push(line);
    open = still;
    const match = open.find((line) => Math.min(line.to, item.to) - Math.max(line.from, item.from) >= 0.6 * Math.min(line.to - line.from, item.to - item.from)
      && item.last - line.first < maxThickness * 1.5);
    if (match) {
      if (item.to - item.from > match.to - match.from) match.style = item.style;
      match.last = item.last;
      match.from = Math.min(match.from, item.from);
      match.to = Math.max(match.to, item.to);
      match.pos = (match.first + match.last) / 2;
    } else {
      open.push({ ...item });
    }
  }
  done.push(...open);
  return done.filter((line) => line.last - line.first + 1 <= maxThickness && line.to - line.from >= 4 * mm).sort((a, b) => a.pos - b.pos);
}

/** すぐ隣に並ぶ同じ長さの 2 本を、二重線 1 本として扱う。 */
function pairDoubleLines(lines: readonly Segment[], mm: number): Segment[] {
  const used = new Set<Segment>();
  const result: Segment[] = [];
  for (const line of lines) {
    if (used.has(line)) continue;
    const mate = lines.find((other) => other !== line && !used.has(other) && other.first > line.last && other.first - line.last <= 1.6 * mm
      && Math.abs(other.from - line.from) <= 2 * mm && Math.abs(other.to - line.to) <= 2 * mm);
    if (mate) {
      used.add(mate);
      result.push({
        pos: (line.first + mate.last) / 2, first: line.first, last: mate.last,
        from: Math.min(line.from, mate.from), to: Math.max(line.to, mate.to), style: "double",
      });
    } else {
      result.push(line);
    }
  }
  return result;
}

interface FrameBox extends Box { style: PageLineStyle; thickness: number; rounded: boolean; rows: number; columns: number; members: Segment[]; titleOnBorder: boolean; tail?: { x: number; y: number } }

/**
 * 四辺がそろう枠を探す。1 辺だけは、途切れていても枠と読む: 吹き出しは口のある辺が切れ、
 * 見出しを枠線に載せた枠は上辺が 2 本に分かれる。
 */
function findFrames(horizontal: readonly Segment[], vertical: readonly Segment[], mm: number): FrameBox[] {
  const corner = 4 * mm;
  const near = 1.2 * mm;
  const frames: FrameBox[] = [];
  const add = (top: Segment, bottom: Segment, left: Segment, right: Segment, titleOnBorder = false) => {
    if (right.pos - left.pos < 5 * mm || bottom.pos - top.pos < 3 * mm) return;
    const box = { left: left.pos, right: right.pos, top: top.pos, bottom: bottom.pos };
    const inner = (lines: readonly Segment[], from: number, to: number, start: number, stop: number) => lines.filter((line) => (
      line.pos > from + 2 * mm && line.pos < to - 2 * mm && Math.abs(line.from - start) <= near && Math.abs(line.to - stop) <= near)).length;
    const members = [top, bottom, left, right];
    const thicknesses = members.map((line) => line.last - line.first + 1).sort((a, b) => a - b);
    frames.push({
      ...box,
      // 四辺のうち、多い側の線の種類。
      style: (["double", "dashed", "dotted"] as const).find((style) => members.filter((line) => line.style === style).length >= 2) ?? "solid",
      thickness: thicknesses[1]!,
      rounded: [top.from - left.pos, right.pos - top.to, left.from - top.pos, bottom.pos - left.to].filter((gap) => gap > 0.7 * mm).length >= 3,
      rows: inner(horizontal, box.top, box.bottom, box.left, box.right) + 1,
      columns: inner(vertical, box.left, box.right, box.top, box.bottom) + 1,
      members,
      titleOnBorder,
    });
  };
  const closes = (a: number, b: number) => Math.abs(a - b) <= corner;
  const splitTops = horizontal.flatMap((first) => horizontal
    .filter((second) => second !== first && Math.abs(second.pos - first.pos) <= Math.max(1, 0.3 * mm) && second.from > first.to && second.style === first.style)
    .map((second): Segment => ({ ...first, to: second.to })));

  for (const [tops, titled] of [[horizontal, false], [splitTops, true]] as const) {
    for (const top of tops) {
      const lefts = vertical.filter((side) => closes(side.pos, top.from) && closes(side.from, top.pos));
      const rights = vertical.filter((side) => closes(side.pos, top.to) && closes(side.from, top.pos));
      for (const left of lefts) {
        for (const right of rights) {
          if (!closes(left.to, right.to)) continue;
          for (const bottom of horizontal) {
            if (closes(bottom.pos, left.to) && closes(bottom.pos, right.to) && closes(bottom.from, left.pos) && closes(bottom.to, right.pos)) {
              add(top, bottom, left, right, titled);
            }
          }
        }
      }
    }
  }
  // 1 辺が途切れた枠。残りの 3 辺の角がぴったり合うものだけを採る。
  const meets = (a: number, b: number) => Math.abs(a - b) <= 0.6 * mm;
  for (const [index, top] of horizontal.entries()) {
    for (const bottom of horizontal.slice(index + 1)) {
      if (!meets(top.from, bottom.from) || !meets(top.to, bottom.to) || top.style !== bottom.style) continue;
      for (const side of vertical) {
        if (!meets(side.from, top.pos) || !meets(side.to, bottom.pos)) continue;
        if (meets(side.pos, top.to)) add(top, bottom, { ...side, pos: top.from, first: top.from, last: top.from + side.last - side.first }, side);
        else if (meets(side.pos, top.from)) add(top, bottom, side, { ...side, pos: top.to, first: top.to, last: top.to + side.last - side.first });
      }
    }
  }
  for (const [index, left] of vertical.entries()) {
    for (const right of vertical.slice(index + 1)) {
      if (!meets(left.from, right.from) || !meets(left.to, right.to) || left.style !== right.style) continue;
      for (const side of horizontal) {
        if (!meets(side.from, left.pos) || !meets(side.to, right.pos)) continue;
        if (meets(side.pos, left.to)) add({ ...side, pos: left.from, first: left.from, last: left.from + side.last - side.first }, side, left, right);
        else if (meets(side.pos, left.from)) add(side, { ...side, pos: left.to, first: left.to, last: left.to + side.last - side.first }, left, right);
      }
    }
  }
  // 角のよく合うものから採る。同じ枠の別の読み方と、同じ左上の角を使うゆるい読み方は捨てる。
  const chosen: FrameBox[] = [];
  for (const frame of frames.sort((a, b) => misfit(a) - misfit(b))) {
    const same = (a: number, b: number) => Math.abs(a - b) <= near;
    if (!chosen.some((other) => same(other.left, frame.left) && same(other.top, frame.top)
      || [same(other.left, frame.left), same(other.top, frame.top), same(other.right, frame.right), same(other.bottom, frame.bottom)].filter(Boolean).length >= 3
        && frame.members.some((line) => other.members.includes(line)))) chosen.push(frame);
  }
  return chosen;
}

/** 枠の線とつながったまま外へ伸びる先。吹き出しの口は 1 つの向きにだけ短く伸びる。 */
function findTail(ink: Uint8Array, width: number, height: number, box: Box, mm: number): { x: number; y: number } | undefined {
  const reach = 60 * mm;
  const limit = { left: Math.max(0, Math.floor(box.left - reach)), right: Math.min(width - 1, Math.ceil(box.right + reach)), top: Math.max(0, Math.floor(box.top - reach)), bottom: Math.min(height - 1, Math.ceil(box.bottom + reach)) };
  const seen = new Uint8Array(ink.length);
  const queue: number[] = [];
  const push = (x: number, y: number) => {
    if (x < limit.left || x > limit.right || y < limit.top || y > limit.bottom) return;
    const index = y * width + x;
    if (!ink[index] || seen[index]) return;
    seen[index] = 1;
    queue.push(index);
  };
  for (let x = Math.ceil(box.left); x <= box.right; x += 1) { push(x, Math.round(box.top)); push(x, Math.round(box.bottom)); }
  let left = { x: box.left, y: 0 };
  let right = { x: box.right, y: 0 };
  let top = { x: 0, y: box.top };
  let bottom = { x: 0, y: box.bottom };
  while (queue.length > 0) {
    const index = queue.pop()!;
    const x = index % width;
    const y = (index - x) / width;
    if (x < left.x) left = { x, y };
    if (x > right.x) right = { x, y };
    if (y < top.y) top = { x, y };
    if (y > bottom.y) bottom = { x, y };
    for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) push(x + dx, y + dy);
  }
  const reaches = [
    { tip: left, by: box.left - left.x }, { tip: right, by: right.x - box.right },
    { tip: top, by: box.top - top.y }, { tip: bottom, by: bottom.y - box.bottom },
  ].sort((a, b) => b.by - a.by);
  // 端まで届くのは、段の線や、つながった別の枠。
  return reaches[0]!.by >= 2 * mm && reaches[0]!.by < reach - 1 && reaches[1]!.by <= Math.max(1.5 * mm, reaches[0]!.by * 0.8) ? reaches[0]!.tip : undefined;
}

/** 分数の横線は、上下のすぐ近くに文字がある。分子か分母の一方が短くても、もう一方は線の幅の大半を占める。 */
function isFractionBar(ink: Uint8Array, width: number, height: number, line: Segment, mm: number): boolean {
  const covered = (from: number, to: number) => {
    let count = 0;
    for (let x = line.from; x <= line.to; x += 1) {
      for (let y = Math.max(0, Math.floor(from)); y <= Math.min(height - 1, to); y += 1) if (ink[y * width + x]) { count += 1; break; }
    }
    return count / (line.to - line.from + 1);
  };
  const above = covered(line.first - 3 * mm, line.first - 0.4 * mm);
  const below = covered(line.last + 0.4 * mm, line.last + 3 * mm);
  return Math.max(above, below) > 0.4 && Math.min(above, below) > 0.12;
}

function misfit(frame: FrameBox): number {
  const [top, bottom, left, right] = frame.members as [Segment, Segment, Segment, Segment];
  return Math.abs(top.from - left.pos) + Math.abs(top.to - right.pos) + Math.abs(bottom.from - left.pos) + Math.abs(bottom.to - right.pos)
    + Math.abs(left.from - top.pos) + Math.abs(right.from - top.pos) + Math.abs(left.to - bottom.pos) + Math.abs(right.to - bottom.pos);
}

function boundsOf(ink: Uint8Array, width: number, height: number, within: Box): Box | null {
  let left = width;
  let right = -1;
  let top = height;
  let bottom = -1;
  for (let y = Math.max(0, Math.floor(within.top)); y <= Math.min(height - 1, within.bottom); y += 1) {
    for (let x = Math.max(0, Math.floor(within.left)); x <= Math.min(width - 1, within.right); x += 1) {
      if (!ink[y * width + x]) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      bottom = y;
    }
  }
  return right < 0 ? null : { left, right, top, bottom };
}

/** 上の帯 (ほぼ全幅の線で本文と分かれているもの) と、下のページ番号を、本文から分ける。 */
function splitBands(ink: Uint8Array, width: number, height: number, bounds: Box, horizontal: readonly Segment[], mm: number): { body: Box; header: Box | null; headerRule: Segment | null; footer: Box | null } {
  const inkWidth = bounds.right - bounds.left;
  let body = bounds;
  let header: Box | null = null;
  let headerRule: Segment | null = null;
  let footer: Box | null = null;
  const rule = horizontal.filter((line) => line.pos < height * 0.2 && line.to - line.from >= inkWidth * 0.85).at(-1);
  if (rule && rule.first - bounds.top >= 3 * mm) {
    const below = boundsOf(ink, width, height, { left: 0, right: width - 1, top: rule.last + 1, bottom: height - 1 });
    if (below) {
      header = { ...bounds, bottom: rule.last };
      // 線にくっついた枠があると、そこで線分が切れる。インクが続くところまで延ばす。
      const row = Math.round((rule.first + rule.last) / 2) * width;
      const inked = (x: number) => ink[row + x] === 1 || ink[row - width + x] === 1 || ink[row + width + x] === 1;
      let [from, to] = [Math.round(rule.from), Math.round(rule.to)];
      while (from > 0 && inked(from - 1)) from -= 1;
      while (to < width - 1 && inked(to + 1)) to += 1;
      headerRule = Object.assign(rule, { from, to });
      // 最後の段の行が短いページでも、本文の幅は上の線の幅でわかる。
      body = { ...below, left: Math.min(below.left, rule.from), right: Math.max(below.right, rule.to) };
    }
  }
  const occupied = (y: number) => {
    for (let x = body.left; x <= body.right; x += 1) if (ink[y * width + x]) return true;
    return false;
  };
  let y = body.bottom;
  while (y > body.top && occupied(y)) y -= 1;
  const bandTop = y + 1;
  while (y > body.top && !occupied(y)) y -= 1;
  if (y > body.top && bandTop - y >= 1.2 * mm && body.bottom - bandTop <= 6 * mm && bandTop > height * 0.88) {
    const band = boundsOf(ink, width, height, { left: 0, right: width - 1, top: bandTop, bottom: height - 1 });
    if (band && band.right - band.left <= width * 0.25) {
      footer = band;
      body = (header ? null : boundsOf(ink, width, height, { left: 0, right: width - 1, top: body.top, bottom: y })) ?? { ...body, bottom: y };
    }
  }
  return { body, header, headerRule, footer };
}

/** 段を分ける縦の空き (か縦線) を探す。 */
function findColumns(
  ink: Uint8Array, width: number, body: Box, vertical: readonly Segment[], horizontal: readonly Segment[], boxes: readonly Box[], mm: number,
): { ranges: Array<{ left: number; right: number }>; gap: number; rule: Segment | null } {
  const bodyWidth = body.right - body.left + 1;
  const bodyHeight = body.bottom - body.top + 1;
  const single = { ranges: [{ left: body.left, right: body.right }], gap: 0, rule: null };
  const rules = vertical.filter((line) => line.to - line.from >= bodyHeight * 0.5
    && line.pos > body.left + bodyWidth * 0.15 && line.pos < body.right - bodyWidth * 0.15);
  const occupancy = new Uint32Array(width);
  const skippedRows = new Set<number>();
  for (const line of horizontal) {
    if (line.to - line.from >= bodyWidth * 0.85) for (let y = Math.floor(line.first); y <= line.last; y += 1) skippedRows.add(y);
  }
  for (let y = Math.floor(body.top); y <= body.bottom; y += 1) {
    if (skippedRows.has(y)) continue;
    for (let x = body.left; x <= body.right; x += 1) occupancy[x]! += ink[y * width + x]!;
  }
  // 枠の中の空きは段の間ではない。
  for (const box of boxes) {
    if (box.right - box.left < bodyWidth * 0.8) for (let x = Math.ceil(box.left); x <= box.right; x += 1) occupancy[x] = bodyHeight;
  }
  const isRule = (x: number) => rules.some((line) => x >= line.first - 1 && x <= line.last + 1);
  const quiet = (x: number) => isRule(x) || occupancy[x]! <= bodyHeight * 0.015;
  const gutters: Array<{ left: number; right: number; rule: Segment | null }> = [];
  for (let x = body.left; x <= body.right; x += 1) {
    if (!quiet(x)) continue;
    const left = x;
    while (x <= body.right && quiet(x)) x += 1;
    const right = x - 1;
    const rule = rules.find((line) => line.pos >= left && line.pos <= right) ?? null;
    // 縦線の両側に空きが無ければ、段の罫線ではなく枠や表の線。
    const wideEnough = rule ? rule.first - left >= mm && right - rule.last >= mm : right - left >= 4 * mm;
    if (wideEnough && left > body.left && right < body.right) gutters.push({ left, right, rule });
  }
  const ruled = gutters.filter((gutter) => gutter.rule);
  const chosen = ruled.length > 0 ? ruled : gutters;
  if (chosen.length === 0 || chosen.length > 3) return single;
  const ranges = [body.left, ...chosen.map((gutter) => gutter.right + 1)]
    .map((left, index) => ({ left, right: chosen[index] ? chosen[index].left - 1 : body.right }));
  // 罫線の段は、線を挟んで左右の空きが同じ。右端まで届かない行ばかりの段でも、段の幅を狭く読まない。
  const gaps = chosen.map((gutter) => gutter.rule ? 2 * Math.min(gutter.rule.pos - gutter.left, gutter.right - gutter.rule.pos) : gutter.right - gutter.left + 1);
  chosen.forEach((gutter, index) => {
    if (!gutter.rule) return;
    ranges[index]!.right = gutter.rule.pos - gaps[index]! / 2;
    ranges[index + 1]!.left = gutter.rule.pos + gaps[index]! / 2;
  });
  const widths = ranges.map((range) => range.right - range.left);
  const average = widths.reduce((sum, value) => sum + value, 0) / widths.length;
  const allRuled = chosen.every((gutter) => gutter.rule);
  if (!allRuled && widths.some((value) => Math.abs(value - average) > average * 0.25)) return single;
  // どの段にも、ある程度の中身があること。
  const filled = ranges.every((range) => {
    let rows = 0;
    for (let y = Math.floor(body.top); y <= body.bottom; y += 1) {
      for (let x = Math.ceil(range.left); x <= range.right; x += 1) {
        if (ink[y * width + x]) { rows += 1; break; }
      }
    }
    return rows >= bodyHeight * (allRuled ? 0.02 : 0.15);
  });
  if (!filled) return single;
  return {
    ranges,
    gap: gaps.reduce((sum, value) => sum + value, 0) / gaps.length,
    rule: chosen[0]!.rule,
  };
}

/** 本文の文字の大きさ (文字数で重みを付けた中央値) と、行の送り。 */
/** 枠の中の文字の大きさと揃え (CSS px の範囲で受け取る)。 */
function textStyleIn(texts: readonly PageGeometryText[], box: Box): Pick<PageGeometryFrame, "fontSizePt" | "textAlign"> {
  const inside = texts.filter((item) => item.fontSizePx > 0 && item.x + item.w / 2 >= box.left && item.x + item.w / 2 <= box.right && item.y >= box.top && item.y <= box.bottom + 2);
  if (inside.length === 0) return {};
  const sizes = inside.flatMap((item) => Array.from({ length: item.text.length }, () => item.fontSizePx)).sort((a, b) => a - b);
  const size = sizes[Math.floor(sizes.length / 2)]!;
  const rows = new Map<number, { left: number; right: number }>();
  for (const item of inside) {
    // 添字や分数でベースラインが揺れるので、文字の大きさほどの幅でまとめる。
    const key = [...rows.keys()].find((y) => Math.abs(y - item.y) < size * 0.6) ?? item.y;
    const row = rows.get(key);
    rows.set(key, { left: Math.min(row?.left ?? Infinity, item.x), right: Math.max(row?.right ?? -Infinity, item.x + item.w) });
  }
  const list = [...rows.values()];
  const spread = (values: number[]) => Math.max(...values) - Math.min(...values);
  const centered = Math.abs((list[0]!.left + list[0]!.right) / 2 - (box.left + box.right) / 2) < size;
  const textAlign = list.length > 1
    ? spread(list.map((row) => row.left)) < size ? "left" as const : spread(list.map((row) => row.left + row.right)) < size * 2 ? "center" as const : undefined
    : centered ? "center" as const : "left" as const;
  return { fontSizePt: Math.round(size * 0.75 * 10) / 10, ...(textAlign ? { textAlign } : {}) };
}

function measureText(texts: readonly PageGeometryText[], columns: ReadonlyArray<{ left: number; right: number }>): { bodyFontSizePt?: number; lineHeight?: number } {
  const sizes = texts.filter((item) => item.fontSizePx > 0).sort((a, b) => a.fontSizePx - b.fontSizePx);
  const total = sizes.reduce((sum, item) => sum + item.text.length, 0);
  if (total < 20) return {};
  let seen = 0;
  const middle = sizes.find((item) => (seen += item.text.length) >= total / 2)!.fontSizePx;
  const deltas: number[] = [];
  for (const column of columns) {
    const baselines = [...new Set(sizes
      .filter((item) => Math.abs(item.fontSizePx - middle) <= middle * 0.15 && item.text.trim().length >= 3 && item.x >= column.left - 2 && item.x < column.right)
      .map((item) => Math.round(item.y)))].sort((a, b) => a - b);
    for (let index = 1; index < baselines.length; index += 1) {
      const delta = baselines[index]! - baselines[index - 1]!;
      if (delta >= middle && delta <= middle * 3) deltas.push(delta);
    }
  }
  deltas.sort((a, b) => a - b);
  return {
    bodyFontSizePt: Math.round(middle * 0.75 * 10) / 10,
    ...(deltas.length >= 3 ? { lineHeight: Math.round(deltas[Math.floor(deltas.length / 2)]! / middle * 20) / 20 } : {}),
  };
}
