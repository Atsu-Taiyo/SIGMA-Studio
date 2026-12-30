import { getShapeBounds, pageIndexForY } from "@/features/drawing";
import {
  getPageMetrics,
  normalizeOverlaySnapshot,
  PAGE_GAP_PX,
  type BoxBlockNode,
  type EstimatedBlockRect,
  type HeadingNode,
  type ListItemNode,
  type OverlayBounds,
  type OverlayLineShape,
  type OverlayPoint,
  type OverlayShape,
  type ProblemNode,
  type SigmaBlock,
  type SigmaDocument,
} from "@/features/document";
import { getAiBlockRects, getAiPlacedOverlayShapes } from "@/lib/ai/measured-block-layout";
import { inspectAiSvgDiagnostics } from "@/lib/ai/svg-diagnostics";
import { resolveBoxFrame } from "@/lib/box-blocks";
import { findBlock, walkDocumentBlocks } from "@/lib/document-tree";
import { inspectGraphFillLeak } from "@/lib/graph-fill";
import { decodeSvgDataUrl, isSvgImageAsset } from "@/lib/svg-to-sigma";
import { inlineNodesToPlainText } from "@/lib/tiptap-adapter";

// Thresholds for detecting circular polyline approximations (Kåsa method)
const CIRCULAR_POLYLINE_MIN_POINTS = 6;
const CIRCULAR_POLYLINE_RMSE_THRESHOLD_PERCENT = 3;  // 3% of radius
const CIRCULAR_POLYLINE_MIN_ARC_DEGREES = 90;

export function detectCircularPolyline(points: OverlayPoint[]): {
  isCircular: boolean;
  radius?: number;
  center?: { x: number; y: number };
  rmse?: number;
} {
  // If less than minimum points, cannot be circular
  if (points.length < CIRCULAR_POLYLINE_MIN_POINTS) {
    return { isCircular: false };
  }

  // Kåsa method: fit circle equation x² + y² + Dx + Ey + F = 0
  let sumX = 0, sumY = 0, sumX2 = 0, sumY2 = 0, sumXY = 0, sumX3 = 0, sumY3 = 0, sumX2Y = 0, sumXY2 = 0;

  for (const p of points) {
    const x = p.x;
    const y = p.y;
    sumX += x;
    sumY += y;
    sumX2 += x * x;
    sumY2 += y * y;
    sumXY += x * y;
    sumX3 += x * x * x;
    sumY3 += y * y * y;
    sumX2Y += x * x * y;
    sumXY2 += x * y * y;
  }

  const n = points.length;
  const A = n * sumX2 - sumX * sumX;
  const B = n * sumXY - sumX * sumY;
  const C = n * sumY2 - sumY * sumY;
  const D = 0.5 * (n * (sumX3 + sumXY2) - sumX * (sumX2 + sumY2));
  const E = 0.5 * (n * (sumX2Y + sumY3) - sumY * (sumX2 + sumY2));

  const denom = A * C - B * B;
  if (Math.abs(denom) < 1e-10) {
    return { isCircular: false };
  }

  const cx = (D * C - B * E) / denom;
  const cy = (A * E - B * D) / denom;

  // Calculate radius
  let radius = 0;
  const angles: number[] = [];

  for (const p of points) {
    const dx = p.x - cx;
    const dy = p.y - cy;
    radius += Math.sqrt(dx * dx + dy * dy);
    const angle = Math.atan2(dy, dx);
    angles.push(angle);
  }
  radius /= n;

  // Calculate RMSE
  let sumSquaredDiff = 0;
  for (const p of points) {
    const dx = p.x - cx;
    const dy = p.y - cy;
    const r = Math.sqrt(dx * dx + dy * dy);
    sumSquaredDiff += (r - radius) ** 2;
  }
  const rmse = Math.sqrt(sumSquaredDiff / n);

  // Check if fit is good enough
  if (rmse > (radius * CIRCULAR_POLYLINE_RMSE_THRESHOLD_PERCENT) / 100) {
    return { isCircular: false };
  }

  // Check angle coverage
  const sorted = angles.slice().sort((a, b) => a - b);

  // Find the largest gap between consecutive angles
  // This includes the wrap-around gap from sorted[n-1] to sorted[0]
  let maxGap = 2 * Math.PI - (sorted[sorted.length - 1] - sorted[0]);
  for (let i = 0; i < sorted.length - 1; i++) {
    maxGap = Math.max(maxGap, sorted[i + 1] - sorted[i]);
  }

  // Coverage is 2π minus the largest gap
  const coverage = 2 * Math.PI - maxGap;
  const minAngleDiff = (CIRCULAR_POLYLINE_MIN_ARC_DEGREES * Math.PI) / 180;
  if (coverage < minAngleDiff) {
    return { isCircular: false };
  }

  return {
    isCircular: true,
    radius: Math.round(radius * 100) / 100,
    center: { x: Math.round(cx * 100) / 100, y: Math.round(cy * 100) / 100 },
    rmse: Math.round(rmse * 100) / 100,
  };
}

type VisualInspectionSeverity = "error" | "warning";

export interface VisualInspectionIssue {
  severity: VisualInspectionSeverity;
  code: string;
  message: string;
  shapeId?: string;
  blockId?: string;
}

// exported for a focused unit test: the public visual-session MCP tools always validate
// anchor targetId against the document before a shape is created, so this defensive check
// cannot currently be triggered end-to-end through the tool surface.
// 図形寸法の常識的な上限。この値自体を強制するのではなく、超過時にwarningでclampを
// 促すためだけに使う(ロードマップ「幅、高さ...の最小/最大値を正規化する」の"最大"側)。
const MAX_REASONABLE_SHAPE_DIMENSION_PX = 4000;
const FONT_SIZE_MIN_PT = 6;
const FONT_SIZE_MAX_PT = 96;
/** opacity系propの中で最も外れ値になりやすいキー。図形propsは種類ごとに形が違うため、
 * ここでは共通で出てくる名前だけをduck-typeで見る(深いprops構造全体は正規化対象外)。 */
const OPACITY_LIKE_PROP_KEYS = ["fillOpacity", "strokeOpacity"] as const;

function axisOutsideFraction(min: number, size: number, pageMin: number, pageSize: number): number {
  if (size <= 0) {
    return 1;
  }
  const overlapStart = Math.max(min, pageMin);
  const overlapEnd = Math.min(min + size, pageMin + pageSize);
  const overlap = Math.max(0, overlapEnd - overlapStart);
  return 1 - overlap / size;
}

/**
 * page boundsから極端にはみ出した図形を「flagするだけ」ではなく確実にauto-failさせる
 * (docs/ai-edit-tool-roadmap.md の検証強化項目)。既存のoutside_page_x/outside_page_y
 * (ページ範囲に少しでもはみ出したらerror)は挙動を変えずに残し、これらに加えて、
 * 「ページに全く重ならない」「片軸で50%を超えてはみ出す」場合を明示的なerrorにする。
 * 縦方向はページ境界をまたぐ程度なら従来どおりwarning(crosses_page_boundary)のままにする。
 */
function inspectPageOverflow(
  shape: OverlayShape,
  bounds: OverlayBounds,
  pageY: number,
  pagePxSize: { width: number; height: number },
  issues: VisualInspectionIssue[],
): void {
  const xOutsideFraction = axisOutsideFraction(bounds.x, bounds.w, 0, pagePxSize.width);
  const yOutsideFraction = axisOutsideFraction(pageY, bounds.h, 0, pagePxSize.height);
  if (xOutsideFraction >= 1 || yOutsideFraction >= 1) {
    issues.push({
      severity: "error",
      code: "shape_outside_page",
      message: "図形がページ範囲に全く重なっていません。位置を修正してください。",
      shapeId: shape.id,
    });
    return;
  }
  if (xOutsideFraction > 0.5 || yOutsideFraction > 0.5) {
    issues.push({
      severity: "error",
      code: "shape_mostly_outside_page",
      message: "図形の半分を超える部分がページ範囲外にはみ出しています。位置またはサイズを修正してください。",
      shapeId: shape.id,
    });
  }
}

/**
 * 幅、高さ、opacity、font sizeの想定範囲外をwarningとして知らせる(ロードマップの
 * 正規化項目)。ツール側で無断でclampはしない — メッセージで修正を促すだけ。
 */
function inspectNormalizationRanges(shape: OverlayShape, bounds: OverlayBounds, issues: VisualInspectionIssue[]): void {
  if (bounds.w > MAX_REASONABLE_SHAPE_DIMENSION_PX || bounds.h > MAX_REASONABLE_SHAPE_DIMENSION_PX) {
    issues.push({
      severity: "warning",
      code: "oversized_dimension",
      message: `図形のサイズが大きすぎます(w:${Math.round(bounds.w)}px, h:${Math.round(bounds.h)}px)。width/heightを${MAX_REASONABLE_SHAPE_DIMENSION_PX}px以下に調整してください(自動補正はしません)。`,
      shapeId: shape.id,
    });
  }

  if (typeof shape.opacity === "number" && (shape.opacity < 0 || shape.opacity > 1)) {
    issues.push({
      severity: "warning",
      code: "opacity_out_of_range",
      message: `opacityが0〜1の範囲外です(${shape.opacity})。0〜1に調整してください(自動補正はしません)。`,
      shapeId: shape.id,
    });
  }

  const props = shape.props as Record<string, unknown> | undefined;
  for (const key of OPACITY_LIKE_PROP_KEYS) {
    const value = props?.[key];
    if (typeof value === "number" && (value < 0 || value > 1)) {
      issues.push({
        severity: "warning",
        code: "opacity_out_of_range",
        message: `${key}が0〜1の範囲外です(${value})。0〜1に調整してください(自動補正はしません)。`,
        shapeId: shape.id,
      });
    }
  }

  const fontSize = props?.fontSize;
  if (typeof fontSize === "number" && (fontSize < FONT_SIZE_MIN_PT || fontSize > FONT_SIZE_MAX_PT)) {
    issues.push({
      severity: "warning",
      code: "font_size_out_of_range",
      message: `fontSizeが妥当な範囲(${FONT_SIZE_MIN_PT}〜${FONT_SIZE_MAX_PT}pt)外です(${fontSize})。調整してください(自動補正はしません)。`,
      shapeId: shape.id,
    });
  }
}

export function inspectShapeBasics(shape: OverlayShape, issues: VisualInspectionIssue[], draftDocument: SigmaDocument): void {
  const bounds = getShapeBounds(shape);
  const pageMetrics = getPageMetrics(draftDocument.pageLayout);
  const pagePxSize = { width: pageMetrics.page.widthPx, height: pageMetrics.page.heightPx };
  const pageStridePx = pagePxSize.height + PAGE_GAP_PX;
  if (shape.anchor?.type === "block" && !findBlock(draftDocument, shape.anchor.blockId)) {
    issues.push({
      severity: "error",
      code: "anchor_missing_block",
      message: "図形のアンカー先ブロックがdraftDocument内に見つかりません。",
      shapeId: shape.id,
    });
  }
  if (shape.hidden) {
    issues.push({
      severity: "error",
      code: "hidden_shape",
      message: "図形がhiddenになっています。",
      shapeId: shape.id,
    });
  }
  if ((shape.opacity ?? 1) <= 0.03) {
    issues.push({
      severity: "error",
      code: "transparent_shape",
      message: "図形のopacityが低すぎて見えません。",
      shapeId: shape.id,
    });
  }
  if (bounds.w < 4 || bounds.h < 4) {
    issues.push({
      severity: "error",
      code: "too_small",
      message: "図形の表示サイズが小さすぎます。",
      shapeId: shape.id,
    });
  }
  if (bounds.x < 0 || bounds.x + bounds.w > pagePxSize.width) {
    issues.push({
      severity: "error",
      code: "outside_page_x",
      message: "図形がページの左右範囲からはみ出しています。",
      shapeId: shape.id,
    });
  }
  if (bounds.y < 0) {
    issues.push({
      severity: "error",
      code: "outside_page_y",
      message: "図形がページ上端より上にあります。",
      shapeId: shape.id,
    });
  }
  const { localY: pageY } = pageIndexForY(bounds.y, pageStridePx);
  if (pageY + bounds.h > pagePxSize.height) {
    issues.push({
      severity: "warning",
      code: "crosses_page_boundary",
      message: "図形がページ境界をまたいでいる可能性があります。",
      shapeId: shape.id,
    });
  }
  inspectPageOverflow(shape, bounds, pageY, pagePxSize, issues);
  inspectNormalizationRanges(shape, bounds, issues);

  // Check for circular polyline approximations
  if (shape.type === "line") {
    const lineShape = shape as OverlayLineShape;
    const props = lineShape.props;
    const isCurveOrPolyline =
      props.kind === "polyline" ||
      props.kind === "freehand" ||
      props.kind === "curve";

    if (isCurveOrPolyline && props.points && Array.isArray(props.points) && props.points.length > 0) {
      const circularDetection = detectCircularPolyline(props.points);
      if (circularDetection.isCircular) {
        issues.push({
          severity: "error",
          code: "circular_polyline_approximation",
          message: `この折れ線は円/円弧の近似です (中心(${circularDetection.center?.x},${circularDetection.center?.y}), 半径${circularDetection.radius})。kind:"arc" または "circle"/"sector" で表現し直してください`,
          shapeId: shape.id,
        });
      }
    }
  }
}

function areAdjacentSegments(first: number, second: number, segmentCount: number, closed: boolean): boolean {
  if (Math.abs(first - second) <= 1) {
    return true;
  }
  return closed && first === 0 && second === segmentCount - 1;
}

export function hasSelfIntersection(points: OverlayPoint[], closed: boolean): boolean {
  const segmentCount = closed ? points.length : points.length - 1;
  for (let i = 0; i < segmentCount; i += 1) {
    const a1 = points[i];
    const a2 = points[(i + 1) % points.length];
    for (let j = i + 1; j < segmentCount; j += 1) {
      if (areAdjacentSegments(i, j, segmentCount, closed)) {
        continue;
      }
      const b1 = points[j];
      const b2 = points[(j + 1) % points.length];
      if (segmentsIntersect(a1, a2, b1, b2)) {
        return true;
      }
    }
  }
  return false;
}

export function segmentsIntersect(a1: OverlayPoint, a2: OverlayPoint, b1: OverlayPoint, b2: OverlayPoint): boolean {
  const d1 = orientation(a1, a2, b1);
  const d2 = orientation(a1, a2, b2);
  const d3 = orientation(b1, b2, a1);
  const d4 = orientation(b1, b2, a2);
  return d1 * d2 < 0 && d3 * d4 < 0;
}

export function orientation(a: OverlayPoint, b: OverlayPoint, c: OverlayPoint): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

const RAW_TEX_LABEL_REGEX = /\$(?:[^$\n]|\\\$)+\$|\\(?:frac|dfrac|tfrac|sqrt|theta|alpha|beta|gamma|pi|sin|cos|tan|log|vec|angle|triangle|circ|cdot|times|pm|leq|leqq|geq|geqq|neq|ne|infty|to|rightarrow)\b/;
const MAX_DIRECT_DIAGNOSTICS = 16;

/** Neither the first nor the last piece of the anchor block is on a page the shape touches. */
function isOnOtherPageThanAnchor(shape: OverlayShape, rect: EstimatedBlockRect, document: SigmaDocument): boolean {
  const stride = getPageMetrics(document.pageLayout).page.heightPx + PAGE_GAP_PX;
  const pageOf = (y: number) => pageIndexForY(y, stride).pageIndex;
  const bounds = getShapeBounds(shape);
  const last = rect.lastPiece ?? rect;
  return pageOf(bounds.y) > pageOf(last.top + last.height) || pageOf(bounds.y + bounds.h) < pageOf(rect.top);
}

function isHighlightLikeGeo(shape: Extract<OverlayShape, { type: "geo" }>): boolean {
  return (
    shape.props.geo === "rectangle" &&
    shape.props.fill === "solid" &&
    ((shape.opacity ?? 1) <= 0.6 || (shape.props.fillOpacity ?? 1) <= 0.6)
  );
}

const SOLUTION_LABEL_HEADING_INSIDE_PROBLEM_REGEX = /^(?:解答|解説|解法|証明|答え|略解|着眼|ヒント|ポイント|別解|考え方|方針|補足|注意|Solution|Proof|Answer|Hint|Note)(?:[\s　:：]*\d*)?$/iu;
const SUBLABEL_HEADING_TOP_LEVEL_REGEX = /^(?:解説|解法|証明|答え|略解|着眼|ヒント|ポイント|別解|考え方|方針|補足|注意|(?:例題|問題|演習問題|練習問題|確認問題|問|設問|大問)[\s　]*[\d０-９①-⑳]+.*)$/iu;
const COLORED_BUILTIN_BOX_STYLES = new Set(["theorembox", "tabbox"]);

function isChromaticHex(color: string | undefined): boolean {
  const match = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})/iu.exec(color?.trim() ?? "");
  if (!match) return false;
  const r = parseInt(match[1]!, 16);
  const g = parseInt(match[2]!, 16);
  const b = parseInt(match[3]!, 16);
  return Math.max(r, g, b) - Math.min(r, g, b) > 24;
}

function isDrawnBoxBlock(block: BoxBlockNode): boolean {
  const frame = resolveBoxFrame(block);
  return (frame.borderStyle !== "none" && (frame.borderWidthPx ?? 0) > 0) || Boolean(frame.custom) || (frame.decorations?.length ?? 0) > 0;
}

const DOUBLE_ESCAPED_TEX_CMD_DIAG_REGEX = /\\\\(?:ne|neq|geqq|leqq|geq|leq|sum|prod|frac|dfrac|tfrac|sqrt|lim|int|sin|cos|tan|log|ln|to|rightarrow|Rightarrow|Leftrightarrow|infty|pm|mp|times|cdot|div|mathrm|text|left|right|begin|end)(?![A-Za-z])|\\\\[{}]/u;
const STRUCTURED_MULTILINE_MATH_REGEX = /\\begin\{(?:aligned|align\*?|cases|dcases|array|[pbBvV]?matrix)\}|&=/u;

function collectMathInlinesFromBlock(block: SigmaBlock | ListItemNode): Array<{ blockId: string; tex: string }> {
  const out: Array<{ blockId: string; tex: string }> = [];
  const visitInline = (blockId: string, nodes: readonly { type?: string; tex?: string }[] | undefined) => {
    for (const node of nodes ?? []) {
      if (node.type === "mathInline" && typeof node.tex === "string") {
        out.push({ blockId, tex: node.tex });
      }
    }
  };
  const visit = (b: SigmaBlock | ListItemNode) => {
    if (b.type === "paragraph" || b.type === "heading") visitInline(b.id, b.children);
    else if (b.type === "listItem") {
      visitInline(b.id, b.children);
      b.continuations?.forEach(visit);
      b.nested?.forEach(visit);
    } else if (b.type === "list") {
      for (const item of b.items) visit(item);
    } else if (b.type === "boxBlock") {
      visitInline(b.id, b.title);
      b.blocks.forEach((child) => visit(child as SigmaBlock));
    } else if (b.type === "problem") {
      [...b.lead, ...b.prompt, ...b.solution, ...b.hints].forEach((child) => visit(child as SigmaBlock));
    } else if (b.type === "quote") {
      b.blocks.forEach((child) => visit(child as SigmaBlock));
    } else if (b.type === "layoutSection") {
      b.children.forEach((child) => visit(child as SigmaBlock));
    }
  };
  visit(block);
  return out;
}

function inspectTexDocumentDiagnostics(
  document: SigmaDocument,
  changedSet: ReadonlySet<string>,
  blockRects: Map<string, EstimatedBlockRect> | null,
  pageMetrics: ReturnType<typeof getPageMetrics> | null,
  push: (issue: VisualInspectionIssue) => void,
): void {
  const allBlocks = [...walkDocumentBlocks(document)];
  const changedBodyBlocks = allBlocks.filter((block) => changedSet.has(block.id));
  if (changedBodyBlocks.length === 0) return;

  // Track which heading IDs live inside a problem (solution/hints/prompt/lead).
  const problemInnerIds = new Set<string>();
  const collectInner = (blocks: readonly SigmaBlock[]) => {
    for (const block of blocks) {
      problemInnerIds.add(block.id);
      if (block.type === "boxBlock") collectInner(block.blocks as SigmaBlock[]);
      else if (block.type === "layoutSection") collectInner(block.children as SigmaBlock[]);
      else if (block.type === "quote") collectInner(block.blocks as SigmaBlock[]);
    }
  };
  for (const block of allBlocks) {
    if (block.type === "problem") {
      collectInner([...block.lead, ...block.prompt, ...block.solution, ...block.hints] as SigmaBlock[]);
    }
  }

  // 1. Standalone heading used for mechanical labels (解答/解説/証明/例題1 etc.) -> Google-Docs bloat & orphan headings.
  const inspectHeadingNode = (heading: HeadingNode) => {
    const label = inlineNodesToPlainText(heading.children).trim();
    if (!label) return;
    const insideProblem = problemInnerIds.has(heading.id);
    if (insideProblem && SOLUTION_LABEL_HEADING_INSIDE_PROBLEM_REGEX.test(label)) {
      push({
        severity: "warning",
        code: "solution_label_heading",
        blockId: heading.id,
        message: `問題内の「${label}」を見出し(heading)にしています。独立見出しにすると孤立見出しやGoogleドキュメント風の膨張を招くため、本文段落の先頭に太字で「【解】」「【解説】」「【証明】」と書く形に直してください。`,
      });
    } else if (!insideProblem && SUBLABEL_HEADING_TOP_LEVEL_REGEX.test(label)) {
      push({
        severity: "warning",
        code: "solution_label_heading",
        blockId: heading.id,
        message: `「${label}」を独立見出し(heading)にしています。大問・例題は edit_problem(lead+prompt)、解法や着眼は本文段落の先頭太字(【解】【着眼】【証明】)を使って見出し乱発を避けてください。`,
      });
    }
  };

  const touchedHeadings = new Set<string>();
  for (const block of changedBodyBlocks) {
    if (block.type === "heading") {
      touchedHeadings.add(block.id);
      inspectHeadingNode(block);
    } else if (block.type === "problem") {
      const inner = [...block.lead, ...block.prompt, ...block.solution, ...block.hints];
      for (const child of inner) {
        if (child.type === "heading") {
          touchedHeadings.add(child.id);
          inspectHeadingNode(child);
        }
      }
    }
  }

  // 2. Excessive headings across the document when headings were touched.
  if (touchedHeadings.size > 0) {
    const allHeadings = allBlocks.filter((b): b is HeadingNode => b.type === "heading");
    const h1s = allHeadings.filter((h) => h.level === 1);
    if (h1s.length > 1) {
      push({
        severity: "warning",
        code: "excessive_headings",
        blockId: h1s.at(-1)?.id,
        message: `level 1 見出しが ${h1s.length} 個あります。level 1 は教材タイトルに1回だけ使い、節見出しは level 2（最小限）にしてください。`,
      });
    }
    const nonAnswerHeadings = allHeadings.filter((h) => inlineNodesToPlainText(h.children).trim() !== "解答");
    if (nonAnswerHeadings.length >= 5) {
      push({
        severity: "warning",
        code: "excessive_headings",
        blockId: [...touchedHeadings][0],
        message: `見出し(heading)が ${nonAnswerHeadings.length} 個あり過多です。Googleドキュメント風の見出し羅列を避け、節見出しは2〜3個以内に絞り、問題・例題は edit_problem、定義・定理は boxBlock、解法見出しは本文先頭太字【解】で組んでください。`,
      });
    }
  }

  // 3. Non-monochrome or excessive boxBlocks.
  const changedBoxes = changedBodyBlocks.filter((b): b is BoxBlockNode => b.type === "boxBlock");
  if (changedBoxes.length > 0) {
    for (const box of changedBoxes) {
      const frame = resolveBoxFrame(box);
      const colored = COLORED_BUILTIN_BOX_STYLES.has(box.styleId)
        || isChromaticHex(frame.borderColor)
        || isChromaticHex(frame.backgroundColor)
        || isChromaticHex(frame.titleBackgroundColor);
      if (colored) {
        push({
          severity: "warning",
          code: "non_monochrome_box",
          blockId: box.id,
          message: `囲み枠 ${box.id} (${box.styleId}) に有彩色が使われています。白黒TeX教材の既定では itembox / fancybox / ruledbox / leftbar / doublebox などの無彩色枠を使ってください（色指定の依頼時を除く）。`,
        });
      }
    }
    const drawnBoxes = allBlocks.filter((b): b is BoxBlockNode => b.type === "boxBlock" && isDrawnBoxBlock(b));
    if (drawnBoxes.length > 3) {
      push({
        severity: "warning",
        code: "excessive_boxes",
        blockId: changedBoxes[0]!.id,
        message: `囲み枠が文書全体で ${drawnBoxes.length} 個あります。本当に見返す定義・定理・公式だけに絞り、1ページ2個以内・連続配置なしに抑えてください。`,
      });
    } else {
      for (let i = 1; i < document.content.length; i++) {
        const prev = document.content[i - 1];
        const curr = document.content[i];
        if (
          prev?.type === "boxBlock"
          && curr?.type === "boxBlock"
          && (changedSet.has(prev.id) || changedSet.has(curr.id))
          && isDrawnBoxBlock(prev)
          && isDrawnBoxBlock(curr)
        ) {
          push({
            severity: "warning",
            code: "excessive_boxes",
            blockId: curr.id,
            message: `囲み枠 ${prev.id} と ${curr.id} が連続しています。枠を続けて並べず、解説本文を挟むか1つの枠へまとめてください。`,
          });
          break;
        }
      }
    }
  }

  // 4. Suspicious manual page breaks (common cause of completely blank or 2-line pages).
  const manualBreaks = allBlocks.filter((b) => "pagination" in b && b.pagination?.break === true);
  const changedBreaks = changedBodyBlocks.filter((b) => "pagination" in b && b.pagination?.break === true);
  if (changedBreaks.length > 0) {
    if (manualBreaks.length >= 3 && document.content.length <= 25) {
      push({
        severity: "warning",
        code: "suspicious_manual_page_break",
        blockId: changedBreaks[0]!.id,
        message: `手動改ページ(pagination.break)が ${manualBreaks.length} か所あります。手動改ページの多用はスカスカのページや白紙ページの原因になるため、解答セクションの先頭など必要最小限に絞ってください。`,
      });
    }
    for (const brk of changedBreaks) {
      const idx = document.content.findIndex((b) => b.id === brk.id);
      if (idx > 0) {
        // Look back past any auto-inserted empty separator paragraph.
        let prevIdx = idx - 1;
        while (
          prevIdx > 0
          && document.content[prevIdx]?.type === "paragraph"
          && inlineNodesToPlainText((document.content[prevIdx] as Extract<SigmaBlock, { type: "paragraph" }>).children).trim() === ""
        ) {
          prevIdx--;
        }
        const prev = document.content[prevIdx];
        if (prev?.type === "problem" && ((prev as ProblemNode).areaLayout?.prompt?.minHeightMm ?? 0) >= 50) {
          push({
            severity: "warning",
            code: "suspicious_manual_page_break",
            blockId: brk.id,
            message: `大きな記入欄(minHeightMm=${(prev as ProblemNode).areaLayout?.prompt?.minHeightMm}mm)の直後に手動改ページ(pagination.break)があります。自動改ページと重なって白紙ページが発生しやすいため、pagination.break を外すか minHeightMm を調整してください。`,
          });
        } else if (prev && blockRects && pageMetrics) {
          const prevRect = blockRects.get(prev.id);
          if (prevRect) {
            const pageStride = pageMetrics.page.heightPx + PAGE_GAP_PX;
            const prevBottom = pageIndexForY(prevRect.top + prevRect.height, pageStride);
            const prevTop = pageIndexForY(prevRect.top, pageStride);
            const usedOnPrevPage = Math.max(0, prevBottom.localY - pageMetrics.margins.topPx);
            if (prevBottom.pageIndex >= 1 && (prevTop.pageIndex !== prevBottom.pageIndex || usedOnPrevPage < 140)) {
              push({
                severity: "warning",
                code: "suspicious_manual_page_break",
                blockId: brk.id,
                message: `手動改ページ(${brk.id})の直前ブロック ${prev.id} が推定 ${prevBottom.pageIndex + 1} ページ目の先頭付近だけで終わる見込みです。手前の余白や minHeightMm を詰めて前のページへ収めるか、pagination.break を外して白紙・数行ページを防いでください。`,
              });
            }
          }
        }
      }
    }
  }

  // 5. Math quality checks on changed blocks: double-escaped TeX commands & unaligned multi-line equations.
  let flaggedDoubleEscape = false;
  let flaggedUnalignedMath = false;
  for (const block of changedBodyBlocks) {
    for (const { blockId, tex } of collectMathInlinesFromBlock(block)) {
      if (!flaggedDoubleEscape && DOUBLE_ESCAPED_TEX_CMD_DIAG_REGEX.test(tex)) {
        flaggedDoubleEscape = true;
        push({
          severity: "warning",
          code: "double_escaped_tex_command",
          blockId,
          message: `数式「${tex.slice(0, 60)}」にバックスラッシュ2重のTeXコマンド（\\\\ne, \\\\geqq, \\\\sum 等）が含まれています。KaTeXでは改行＋生文字として崩れるため、実値のバックスラッシュは1個（\\ne, \\geqq, \\sum）にしてください。`,
        });
      }
      if (
        !flaggedUnalignedMath
        && tex.includes("\\\\")
        && (tex.match(/=/gu)?.length ?? 0) >= 2
        && !STRUCTURED_MULTILINE_MATH_REGEX.test(tex)
      ) {
        flaggedUnalignedMath = true;
        push({
          severity: "warning",
          code: "unaligned_multiline_math",
          blockId,
          message: `複数行の等式「${tex.slice(0, 60)}」で等号位置が揃っていません。\\begin{aligned} ... &= ... \\\\ &= ... \\end{aligned} を使って等号(&=)を揃えてください。`,
        });
      }
    }
  }

  // 6. Estimated pagination hygiene: orphan problem lead and tiny trailing spill pages.
  if (blockRects && pageMetrics && pageMetrics.content.heightPx > 0) {
    const pageStride = pageMetrics.page.heightPx + PAGE_GAP_PX;
    for (const block of allBlocks) {
      if (block.type !== "problem" || block.lead.length === 0 || block.prompt.length === 0) continue;
      if (!changedSet.has(block.id) && !block.lead.some((b) => changedSet.has(b.id)) && !block.prompt.some((b) => changedSet.has(b.id))) continue;
      const leadRect = blockRects.get(block.lead[0]!.id);
      const promptRect = blockRects.get(block.prompt[0]!.id);
      if (leadRect && promptRect) {
        const leadPage = pageIndexForY(leadRect.top, pageStride).pageIndex;
        const promptPage = pageIndexForY(promptRect.top, pageStride).pageIndex;
        if (leadPage !== promptPage) {
          push({
            severity: "warning",
            code: "orphan_problem_lead",
            blockId: block.id,
            message: `問題 ${block.id} の導入文(lead)と問題文(prompt)がページ境界（${leadPage + 1}→${promptPage + 1}頁）で分断される見込みです。手前の余白や記入欄を少し縮めるか、この問題に pagination:{break:true} を付けて一体に保ってください。`,
          });
        }
      }
    }

    const pageExtents = new Map<number, { minTop: number; maxBottom: number; count: number; lastId: string }>();
    for (const [id, rect] of blockRects) {
      if (rect.height <= 0) continue;
      const { pageIndex, localY } = pageIndexForY(rect.top, pageStride);
      const localTop = Math.max(0, localY - pageMetrics.margins.topPx);
      const localBottom = Math.max(localTop, localTop + rect.height);
      const prev = pageExtents.get(pageIndex);
      if (!prev) {
        pageExtents.set(pageIndex, { minTop: localTop, maxBottom: localBottom, count: 1, lastId: id });
      } else {
        prev.minTop = Math.min(prev.minTop, localTop);
        prev.maxBottom = Math.max(prev.maxBottom, localBottom);
        prev.count += 1;
        prev.lastId = id;
      }
    }
    const maxPage = Math.max(-1, ...pageExtents.keys());
    if (maxPage >= 1) {
      const lastExtent = pageExtents.get(maxPage);
      if (lastExtent) {
        const fillRatio = lastExtent.maxBottom / pageMetrics.content.heightPx;
        if (fillRatio > 0 && fillRatio < 0.16 && lastExtent.count <= 4) {
          push({
            severity: "warning",
            code: "trailing_spill_page",
            blockId: lastExtent.lastId,
            message: `最終ページ（推定 ${maxPage + 1} ページ目）に数行（紙面の約 ${Math.round(fillRatio * 100)}%）だけ溢れる見込みです。手前の spaceAfterPx・minHeightMm・図の高さや文量を少し詰めて ${maxPage} ページ以内に収めてください。`,
          });
        }
      }
    }
  }
}

function allTopOrNestedBlock(document: SigmaDocument, blockId: string): SigmaBlock | ListItemNode | undefined {
  for (const block of walkDocumentBlocks(document)) {
    if (block.id === blockId) return block;
  }
  return undefined;
}

/**
 * Post-write self-check diagnostics for direct writes (body, problem, layout, and overlay tools).
 * Non-blocking: surfaces concrete geometric/typography/TeX-layout hazards in `verification.diagnostics`
 * so the AI can self-correct in one turn instead of relying on vision alone.
 */
export function inspectDirectWriteDiagnostics(
  document: SigmaDocument,
  changedIds: readonly string[],
): VisualInspectionIssue[] {
  if (changedIds.length === 0) return [];
  const snapshot = normalizeOverlaySnapshot(document.pageLayout?.overlay?.overlaySnapshot);
  const changedSet = new Set(changedIds);
  const targetShapes = getAiPlacedOverlayShapes(document).filter((shape) => changedSet.has(shape.id));

  const isWhiteboard = document.pageLayout?.preset === "whiteboard";
  const blockRects = isWhiteboard ? null : getAiBlockRects(document);
  const pageMetrics = isWhiteboard ? null : getPageMetrics(document.pageLayout);
  const issues: VisualInspectionIssue[] = [];
  const push = (issue: VisualInspectionIssue) => {
    if (issues.length < MAX_DIRECT_DIAGNOSTICS) issues.push(issue);
  };

  if (!isWhiteboard) {
    inspectTexDocumentDiagnostics(document, changedSet, blockRects, pageMetrics, push);
  }

  for (const shape of targetShapes) {
    // 1. Reuse standard shape geometry/page-bounds checks on paginated documents.
    if (!isWhiteboard) {
      const shapeBasics: VisualInspectionIssue[] = [];
      inspectShapeBasics(shape, shapeBasics, document);
      for (const item of shapeBasics) {
        // Direct writes are already saved/proposed; surface as actionable diagnostics.
        push(item);
      }
      const anchorRect = shape.anchor?.type === "block" ? blockRects?.get(shape.anchor.blockId) : undefined;
      if (anchorRect && isOnOtherPageThanAnchor(shape, anchorRect, document)) {
        push({
          severity: "warning",
          code: "shape_far_from_anchor",
          message: `図形が固定先のブロック ${anchorRect.id} と別のページにあります${anchorRect.measured ? "" : "(固定先の位置は推定)"}。固定先の本文が動くと図形も同じだけ動きます。図形と同じページのブロックを targetId に指定するか、placement で固定先からの位置を指定してください。`,
          shapeId: shape.id,
        });
      }
    }

    // 2. Raw TeX inside plain shape `label` (arrow / line / geo) renders literally, not via MathLive.
    if (shape.type === "arrow" || shape.type === "line" || shape.type === "geo") {
      const rawLabel = shape.props.label;
      if (rawLabel && RAW_TEX_LABEL_REGEX.test(rawLabel)) {
        push({
          severity: "warning",
          code: "raw_tex_in_shape_label",
          message: `${shape.type} の label「${rawLabel}」にはTeX記法が含まれていますが、labelはTeXを解釈せずそのまま文字として表示されます。数式付き注記には insert_shape(kind:"text", tex) または callout を使ってください。`,
          shapeId: shape.id,
        });
      }
    }

    // 3. Static SVG self-check diagnostics (viewBox overflow, raw TeX, tiny text, overlaps, fill="none").
    if (shape.type === "image") {
      const asset = snapshot.assets[shape.props.assetId];
      if (asset && isSvgImageAsset(asset)) {
        try {
          const svgSource = decodeSvgDataUrl(asset.props.src);
          for (const diag of inspectAiSvgDiagnostics(svgSource, {
            displayWidth: shape.props.w,
            displayHeight: shape.props.h,
          })) {
            push({
              severity: "warning",
              code: diag.code,
              message: diag.message,
              shapeId: shape.id,
            });
          }
        } catch {
          // Non-base64/external storage refs are skipped cleanly.
        }
      }
    }

    // 4. Graph2D fill boundary leak detection (seed outside enclosed region or curve domain gap).
    if (shape.type === "graph2dShape" && shape.props.spec.fills?.length) {
      for (const fill of shape.props.spec.fills) {
        const leak = inspectGraphFillLeak(shape.props.spec, fill);
        if (leak && leak.touchesFrame && leak.areaRatioToPlot >= 0.2) {
          push({
            severity: "warning",
            code: "graph_fill_leaks_to_frame",
            message: `グラフの塗りつぶし ${fill.id} がプロット外枠まで広がっています（領域比 ${Math.round(leak.areaRatioToPlot * 100)}%）。fills の内部点 (x, y) が閉領域の内側にあるか、境界曲線の domain が交点まで届いているか確認してください。`,
            shapeId: shape.id,
          });
        }
      }
    }

    // 5. Overlay figure/graph/table/rectangle overlapping body blocks OR bottom/footer margin.
    const isContentOverlay =
      shape.type === "image"
      || shape.type === "graph2dShape"
      || shape.type === "graph3dShape"
      || shape.type === "tableShape"
      || (shape.type === "geo" && shape.props.geo === "rectangle" && !isHighlightLikeGeo(shape));

    if (blockRects && shape.stackLayer !== "background" && isContentOverlay) {
      const bounds = getShapeBounds(shape);
      const shapeRight = bounds.x + bounds.w;
      const shapeBottom = bounds.y + bounds.h;
      const anchorBlockId = shape.anchor?.type === "block" ? shape.anchor.blockId : undefined;
      const recommendedSpaceAfter = Math.ceil(bounds.h + 24);

      for (const [blockId, rect] of blockRects) {
        if (rect.width <= 0 || rect.height <= 0) continue;
        const ox = Math.max(0, Math.min(shapeRight, rect.left + rect.width) - Math.max(bounds.x, rect.left));
        const oy = Math.max(0, Math.min(shapeBottom, rect.top + rect.height) - Math.max(bounds.y, rect.top));
        if (ox <= 0 || oy <= 0) continue;
        const widthOverlap = ox / Math.min(bounds.w, rect.width);
        const heightOverlap = oy / Math.min(bounds.h, rect.height);
        if ((widthOverlap >= 0.15 && heightOverlap >= 0.15) || (ox >= 16 && oy >= 8)) {
          if (shape.type === "geo") {
            push({
              severity: "warning",
              code: "shape_overlaps_body_block",
              message: `四角形 ${shape.id} が本文ブロック ${blockId} の領域と重なっています。段落や公式を囲む場合は本文に追従する insert_content の boxBlock を使ってください（overlay矩形は行ずれで本文を貫通します）。部分強調なら stackLayer:"background" を指定してください。`,
              shapeId: shape.id,
              blockId,
            });
          } else {
            const anchorHint = anchorBlockId
              ? `アンカー段落 ${anchorBlockId} に spaceAfterPx:${recommendedSpaceAfter} を設定し、`
              : "";
            push({
              severity: "warning",
              code: "shape_overlaps_body_block",
              message: `${shape.type} (${shape.id}) が本文ブロック ${blockId} の領域と重なっています。overlay図表は本文を回り込まないため、placement:{anchorBlockId,position:"below",offsetY:8} で段落の直下へ配置し、${anchorHint}直後の本文との重なりを解消してください。`,
              shapeId: shape.id,
              blockId,
            });
          }
          break;
        }
      }

      if (anchorBlockId) {
        const anchorBlock = allTopOrNestedBlock(document, anchorBlockId);
        const anchorSpaceAfter = anchorBlock && "spaceAfterPx" in anchorBlock && typeof anchorBlock.spaceAfterPx === "number"
          ? anchorBlock.spaceAfterPx
          : 0;
        if (anchorSpaceAfter > 0 && anchorSpaceAfter < bounds.h + 24) {
          push({
            severity: "warning",
            code: "insufficient_anchor_space_after",
            shapeId: shape.id,
            blockId: anchorBlockId,
            message: `${shape.type} (${shape.id}, 高さ ${Math.round(bounds.h)}px) に対し、アンカー段落 ${anchorBlockId} の spaceAfterPx=${anchorSpaceAfter}px が不足しており、直後の段落に下端が重なる見込みです。spaceAfterPx を ${Math.ceil(bounds.h + 28)}px 以上にしてください。`,
          });
        }
      }

      if (pageMetrics) {
        const pageStride = pageMetrics.page.heightPx + PAGE_GAP_PX;
        const { localY } = pageIndexForY(bounds.y, pageStride);
        const contentBottom = pageMetrics.page.heightPx - pageMetrics.margins.bottomPx;
        const localBottom = localY + bounds.h;
        if (localBottom > contentBottom + 4 && localY < pageMetrics.page.heightPx) {
          push({
            severity: "warning",
            code: "shape_overlaps_footer_margin",
            message: `${shape.type} (${shape.id}) の下端が本文領域の下余白・フッター領域へはみ出しています（約 ${Math.round(localBottom - contentBottom)}px 超過）。図の高さを縮めるか、直前ブロックを次ページへ送ってフッターとの重なりを防いでください。`,
            shapeId: shape.id,
          });
        }
      }
    }
  }

  return issues;
}
