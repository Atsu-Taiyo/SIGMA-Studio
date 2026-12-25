import { resolveGraph2DParameters } from "@/features/rendering/core";
import { useGraphParameterPreview } from "./use-graph-parameter-preview";
import { FingerPull } from "@/features/drawing/finger-pull";
import { axisX, axisY, intersectGraphRanges } from "@/features/drawing/graph-coordinate-label";
import katex from "katex";
import "katex/contrib/mhchem";

import { useT } from "@/lib/i18n/react";
import { mathRenderEnvironmentCacheKey, type MathRenderEnvironment } from "@/lib/math-environment";
import { trustSigmaKatexMacro } from "@/lib/math-macros";
// `memo` は本セッションの追加 (グラフは打鍵で変わらないので再描画を止める)。
import  {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";

import { DEFAULT_GRAPH_AXIS_END_STYLE, type Graph2DSpec, type GraphAxisEndStyle, type GraphFillPattern } from "@/features/document";
import { isSafeCssColor } from "@/features/document/css-safety";
import { ptToPx } from "@/lib/font-size-units";
import  {
  DEFAULT_GRAPH_FILL_COLOR,
  getGraphFillPath,
  normalizeGraphFillOpacity,
  normalizeGraphFillPattern,
} from "@/lib/graph-fill";
import  {
  buildFunctionPath,
  cropGraphSpecToSvgBox,
  describeGraphSpec,
  formatGraphWarning,
  formatTickLabelTex,
  generateTicks,
  getGraphDisplayClipBox,
  getGraphDisplayRange,
  getGraphNumericRange,
  getGraphPlotBox,
  getGraphVisibilityWarnings,
  graphCurveStrokeDasharray,
  mapGraphPoint,
  normalizeGraphColor,
  normalizeGraphCurveStrokeWidth,
  parseGraphPoint,
  type GraphPlotBox,
  type GraphSpecChangeMeta,
  type GraphSvgCropBox,
} from "@/lib/graph2d";
import {
  clientDeltaToSvgDelta,
  dragGraphCropBox,
  getGraphCropExpansionClipPath,
  getGraphCropShadowRects,
  graphCropBoxExtendsBeyondPlot,
  restGraphCropBoxAtPlot,
} from "@/lib/graph-crop-box";
import { countPerformanceEvent, measurePerformance } from "@/lib/performance";

import {
  applyMathTypesetStyle,
  arrowheadPathData,
  getArrowheadMarkerSpec,
  NO_ARROWHEAD_PLACEMENT,
  planArrowheadEndpoints,
  type ArrowheadMarkerSpec,
  type ArrowheadPlacement,
} from "@/features/rendering/core";

import { sanitizeMathMarkup } from "../math-markup";
import { measureTexBoxEm } from "../math-metrics";
import { escapeHtml } from "../rich-text-html";
import { useMathEnvironment } from "./MathEnvironment";

interface Graph2DPreviewProps {
  spec: Graph2DSpec;
  className?: string;
  idSeed?: string;
  /** Editor instance receiving parameter playback previews. */
  shapeId?: string;
  staticMode?: boolean;
  onSpecChange?: (nextSpec: Graph2DSpec, meta?: GraphSpecChangeMeta) => void;
  /** When true, immediately enter crop mode (used by overlay editing state). */
  autoStartCrop?: boolean;
  /** When true, user gestures cannot enter or toggle crop mode. */
  disableCropInteraction?: boolean;
  /** Called when crop mode ends (confirm or cancel). */
  onCropEnd?: () => void;
  /**
   * 指とペンで切り取る。値はハンドルを掴める半径 (図の座標)。⌥ が無いので枠はいつでもプロットの外へ広げられ、
   * 結果は枠を離すたびに書く (抜けるときに書き残しが無いので、どの操作で抜けてもよい)。
   */
  cropTouchRadius?: number;
  /** 切り取りの枠の線とハンドルを描く倍率。紙面を拡大しても画面で同じ大きさに描く面が渡す。省くと紙面と一緒に大きくなる。 */
  cropFrameScale?: number;
  /**
   * グラフが原点の名前 (O) の文字図形を持っている。原点の真下に来る横軸の「0」の目盛り数字は
   * O と重なるので出さない (縦軸の「0」は左の余白にあり重ならないので残す)。
   */
  originLabeled?: boolean;
}

type TexAlign = "start" | "middle" | "end";
const GRAPH_CACHE_LIMIT = 300;
const DEFAULT_GRAPH_TICK_FONT_SIZE_PT = 9;
const graphCurvePathCache = new Map<string, string>();
const graphFillPathCache = new Map<string, string>();
const graphTicksCache = new Map<string, number[]>();

interface TexLabelProps {
  cx: number;
  cy: number;
  width: number;
  height: number;
  align: TexAlign;
  vAlign: TexAlign;
  tex: string;
  className?: string;
  fontSize?: number;
  staticMode?: boolean;
}

// グラフのラベルは軸目盛りの数だけ描き直されるので、TeX ごとに 1 回だけ変換して使い回す。
const graphTexMarkupCache = new Map<string, string>();
const GRAPH_TEX_MARKUP_CACHE_LIMIT = 2000;

/**
 * `renderMathHtml` を通らないもう 1 つの数式 markup 生成口。KaTeX は `trust:false` の既定で
 * 既に安全だが、`<foreignObject>` へ `dangerouslySetInnerHTML` する出口を 1 種類に保つため
 * 同じサニタイザを通す。tex はグラフ仕様、つまり文書データ由来である。
 */
function renderTex(tex: string, environment: MathRenderEnvironment): string {
  const cacheKey = mathRenderEnvironmentCacheKey(environment, tex);
  const cached = graphTexMarkupCache.get(cacheKey);
  if (cached !== undefined) {
    return cached;
  }

  let html: string;
  try {
    const markup = katex.renderToString(applyMathTypesetStyle(tex || "\\square", environment.typesetStyle), {
      macros: environment.macroSet.katexMacros,
      throwOnError: false,
      strict: "ignore",
      output: "html",
      trust: trustSigmaKatexMacro,
    });
    const sanitized = sanitizeMathMarkup(markup);
    html = sanitized.safe ? sanitized.html : `<span data-math-unrendered="true">${escapeHtml(tex)}</span>`;
  } catch {
    html = `<span data-math-unrendered="true">${escapeHtml(tex)}</span>`;
  }

  if (graphTexMarkupCache.size >= GRAPH_TEX_MARKUP_CACHE_LIMIT) {
    const oldest = graphTexMarkupCache.keys().next().value;
    if (oldest !== undefined) {
      graphTexMarkupCache.delete(oldest);
    }
  }
  graphTexMarkupCache.set(cacheKey, html);
  return html;
}

const TEX_SYMBOL_MAP: Record<string, string> = {
  "\\pi": "π",
  "\\theta": "θ",
  "\\alpha": "α",
  "\\beta": "β",
  "\\gamma": "γ",
  "\\delta": "δ",
  "\\epsilon": "ε",
  "\\varepsilon": "ε",
  "\\lambda": "λ",
  "\\mu": "μ",
  "\\sigma": "σ",
  "\\phi": "φ",
  "\\varphi": "φ",
  "\\omega": "ω",
  "\\sin": "sin",
  "\\cos": "cos",
  "\\tan": "tan",
  "\\log": "log",
  "\\ln": "ln",
  "\\exp": "exp",
  "\\sqrt": "√",
  "\\cdot": "·",
  "\\times": "×",
  "\\div": "÷",
  "\\pm": "±",
  "\\mp": "∓",
  "\\infty": "∞",
  "\\leq": "≤",
  "\\leqq": "≤",
  "\\geq": "≥",
  "\\geqq": "≥",
  "\\neq": "≠",
  "\\approx": "≈",
  "\\to": "→",
};

function texToPlain(tex: string): string {
  if (!tex) return "";
  let out = tex;
  for (let i = 0; i < 4; i += 1) {
    const next = out.replace(/\\d?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, "$1/$2");
    if (next === out) break;
    out = next;
  }
  for (const [token, replacement] of Object.entries(TEX_SYMBOL_MAP)) {
    if (out.includes(token)) {
      out = out.split(token).join(replacement);
    }
  }
  out = out.replace(/\\([a-zA-Z]+)/g, "$1");
  out = out.replace(/[{}]/g, "");
  // Replace standard hyphens with proper Unicode mathematical minus signs for display
  out = out.replace(/-/g, "\u2212");
  return out;
}

function offsetForAlign(size: number, align: TexAlign): number {
  if (align === "start") return 0;
  if (align === "end") return size;
  return size / 2;
}

function flexJustify(align: TexAlign): "flex-start" | "center" | "flex-end" {
  if (align === "start") return "flex-start";
  if (align === "end") return "flex-end";
  return "center";
}

function svgTextAnchor(align: TexAlign): "start" | "middle" | "end" {
  if (align === "start") return "start";
  if (align === "end") return "end";
  return "middle";
}

function svgDominantBaseline(align: TexAlign): "hanging" | "alphabetic" | "middle" {
  if (align === "start") return "hanging";
  if (align === "end") return "alphabetic";
  return "middle";
}

// Ticks used to render into a fixed 64x26 (x-axis) / 46x26 (y-axis) foreignObject box regardless
// of the actual font size, so raising `axes.tickFontSize` (up to 48pt via graph settings) clipped
// the label -- the exact bug this feature exists to fix. We size the box from the real KaTeX/
// MathLive box metrics instead, so it grows only as much as the rendered glyphs need.
const TICK_LABEL_MIN_WIDTH_PX = 12;
const TICK_LABEL_MIN_HEIGHT_PX = 12;

/** `isGraph2DSpec` does not check these numeric fields, and they are interpolated into CSS. */
function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function measureTickLabelBoxPx(
  tex: string,
  fontSizePt: number,
  environment: MathRenderEnvironment,
): { width: number; height: number } {
  const metrics = measureTexBoxEm(tex || "\\square", environment);
  const fontSizePx = ptToPx(fontSizePt);
  return {
    width: Math.max(TICK_LABEL_MIN_WIDTH_PX, Math.ceil(metrics.widthEm * fontSizePx)),
    height: Math.max(TICK_LABEL_MIN_HEIGHT_PX, Math.ceil((metrics.ascentEm + metrics.descentEm) * fontSizePx)),
  };
}

function TexLabel({
  cx,
  cy,
  width,
  height,
  align,
  vAlign,
  tex,
  className,
  fontSize,
  staticMode,
}: TexLabelProps) {
  const mathEnvironment = useMathEnvironment();
  if (staticMode) {
    return (
      <text
        x={cx}
        y={cy}
        textAnchor={svgTextAnchor(align)}
        dominantBaseline={svgDominantBaseline(vAlign)}
        className={className}
        style={fontSize !== undefined ? { fontSize: `${fontSize}pt` } : undefined}
      >
        {texToPlain(tex)}
      </text>
    );
  }

  const x = cx - offsetForAlign(width, align);
  const y = cy - offsetForAlign(height, vAlign);
  return (
    <foreignObject x={x} y={y} width={width} height={height} className={className}>
      <div
        {...({ xmlns: "http://www.w3.org/1999/xhtml" } as React.HTMLAttributes<HTMLDivElement>)}
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          justifyContent: flexJustify(align),
          alignItems: flexJustify(vAlign),
          fontSize: fontSize !== undefined ? `${fontSize}pt` : undefined,
          lineHeight: 1,
          pointerEvents: "none",
          overflow: "visible",
        }}
        dangerouslySetInnerHTML={{ __html: renderTex(tex, mathEnvironment) }}
      />
    </foreignObject>
  );
}

function Graph2DPreviewComponent({
  spec: propSpec,
  className = "",
  idSeed,
  shapeId,
  staticMode,
  onSpecChange,
  autoStartCrop,
  disableCropInteraction,
  onCropEnd,
  cropTouchRadius,
  cropFrameScale = 1,
  originLabeled = false,
}: Graph2DPreviewProps) {
  const cropByTouch = cropTouchRadius !== undefined;
  countPerformanceEvent("Graph2DPreview.render");
  const mathEnvironment = useMathEnvironment();
  // State for interactive cropping
  const [isCropping, setIsCropping] = useState(false);
  const [cropBox, setCropBox] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
  // Snapshot of the spec when crop mode begins. While cropping, rendering uses this
  // snapshot so the crop box stays meaningful even as we live-update the parent spec.
  const [originalSpec, setOriginalSpec] = useState<Graph2DSpec | null>(null);
  const dragStartRef = useRef<{
    pointerId: number;
    x: number;
    y: number;
    box: GraphSvgCropBox;
    handle: string;
    /** 指で始めたドラッグの遊び。ペンとマウスには無い。 */
    finger?: FingerPull;
  } | null>(null);
  const cropBoxRef = useRef<GraphSvgCropBox | null>(null);
  const originalSpecRef = useRef<Graph2DSpec | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const cropCommittedRef = useRef(false);
  const generatedGraphInstanceId = safeId(useId());
  const graphInstanceId = idSeed ? safeId(idSeed) : generatedGraphInstanceId;

  const animatedSpec = useGraphParameterPreview(propSpec, shapeId, Boolean(staticMode || isCropping));
  const spec = useMemo(() => resolveGraph2DParameters(isCropping && originalSpec ? originalSpec : animatedSpec), [isCropping, originalSpec, animatedSpec]);
  // 下の memo は `spec` そのものではなく、読んでいるフィールドを deps にしている。
  // 元々は `getGraphDisplaySpec` が毎回新しい spec を返していたため、`spec` を deps に
  // すると memo が一切効かなかったから。今は shape をキーに spec の identity を保つので
  // (`graph-layout.ts`)、`spec` を deps にしても成立する — フィールド単位のままなのは、
  // クロップ中だけ差し替わる `originalSpec` を含めて「中身が変わった時だけ」を保つため。
  // 元の回避策と違い、ここを `spec` に戻しても壊れはしない。
  /* eslint-disable react-hooks/exhaustive-deps */
  const plotBox = useMemo(() => getGraphPlotBox(spec), [spec.kind]);
  // Hooks must run before the !range/!graphRange early return below.
  const graphSvgId = useMemo(() => safeId([
    graphInstanceId,
    spec.title,
    spec.kind,
    spec.width,
    spec.height,
    spec.viewBox.xMin,
    spec.viewBox.xMax,
    spec.viewBox.yMin,
    spec.viewBox.yMax,
    spec.graphViewBox?.xMin ?? "",
    spec.graphViewBox?.xMax ?? "",
    spec.graphViewBox?.yMin ?? "",
    spec.graphViewBox?.yMax ?? "",
  ].join("-")), [
    graphInstanceId,
    spec.title,
    spec.kind,
    spec.width,
    spec.height,
    spec.viewBox,
    spec.graphViewBox,
  ]);
  const curvePaths = useMemo(() => measurePerformance("Graph2DPreview.curvePaths", () => spec.curves.map((curve) => ({
    curve,
    path: getCachedGraphCurvePath(curve, spec, plotBox),
  }))), [spec.curves, spec.viewBox, spec.graphViewBox, spec.width, spec.height, plotBox]);
  const fillPaths = useMemo(() => measurePerformance("Graph2DPreview.fillPaths", () => (spec.fills ?? []).map((fill) => ({
    fill,
    path: getCachedGraphFillPath(spec, fill, plotBox),
    color: normalizeGraphColor(fill.color, DEFAULT_GRAPH_FILL_COLOR),
    opacity: normalizeGraphFillOpacity(fill.opacity),
    pattern: normalizeGraphFillPattern(fill.pattern),
    patternId: `graph2d-fill-pattern-${graphSvgId}-${safeId(fill.id)}`,
  })).filter((fillPath) => fillPath.path)), [
    spec.fills,
    spec.curves,
    spec.viewBox,
    spec.graphViewBox,
    spec.width,
    spec.height,
    spec.kind,
    plotBox,
    graphSvgId,
  ]);
  /* eslint-enable react-hooks/exhaustive-deps */
  const tShape = useT("shape");
  const visibilityWarnings = useMemo(() => getGraphVisibilityWarnings(spec), [spec]);
  // 切り取り枠が動ける基準になる、原本のプロット領域 (SVG 座標)。
  const cropPlotRect = useMemo(() => ({
    left: plotBox.left,
    top: plotBox.top,
    right: spec.width - plotBox.right,
    bottom: spec.height - plotBox.bottom,
  }), [plotBox, spec.width, spec.height]);
  // 枠がプロットの外へ広がっている間だけ、確定後の姿を計算して足される部分の下見にする。
  const expansionPreview = useMemo(() => {
    if (!isCropping || !cropBox || !originalSpec || !graphCropBoxExtendsBeyondPlot(cropBox, cropPlotRect)) {
      return null;
    }
    return buildGraphCropExpansionPreview(originalSpec, cropBox);
  }, [isCropping, cropBox, originalSpec, cropPlotRect]);
  const range = safeRange(spec);
  const graphRange = safeDisplayRange(spec);
  const description = describeGraphSpec(propSpec) || tShape("graphPreview.defaultAria");

  const getCropBoxForSpec = (source: Graph2DSpec) => {
    const sourcePlotBox = getGraphPlotBox(source);
    try {
      const clipBox = getGraphDisplayClipBox(source, sourcePlotBox);
      if (clipBox.width > 0 && clipBox.height > 0) {
        return {
          left: clipBox.x,
          top: clipBox.y,
          width: clipBox.width,
          height: clipBox.height,
        };
      }
    } catch {
      // Fall back to the whole plot when the saved graph range is malformed.
    }

    return {
      left: sourcePlotBox.left,
      top: sourcePlotBox.top,
      width: source.width - sourcePlotBox.left - sourcePlotBox.right,
      height: source.height - sourcePlotBox.top - sourcePlotBox.bottom,
    };
  };

  const enterCropMode = (source: Graph2DSpec) => {
    const nextCropBox = getCropBoxForSpec(source);
    cropCommittedRef.current = cropByTouch;
    cropBoxRef.current = nextCropBox;
    originalSpecRef.current = source;
    setCropBox(nextCropBox);
    setOriginalSpec(source);
    setIsCropping(true);
  };

  const exitCropMode = () => {
    const finalCropBox = cropBoxRef.current ?? cropBox;
    if (finalCropBox) {
      commitFinalCropBox(finalCropBox);
    }
    cropBoxRef.current = null;
    originalSpecRef.current = null;
    setIsCropping(false);
    setCropBox(null);
    setOriginalSpec(null);
    onCropEnd?.();
  };

  const handleDoubleClick = (e: React.MouseEvent) => {
    if (staticMode || disableCropInteraction || !onSpecChange) return;
    e.preventDefault();
    e.stopPropagation();

    if (!isCropping) {
      enterCropMode(propSpec);
    } else {
      exitCropMode();
    }
  };

  // 切り取りの結果 (範囲・幅・高さ・位置) は、モードを抜けるこの 1 回だけで書く。
  //
  // ドラッグ中の途中経過を `onSpecChange` で書いてはいけない: 途中のスペックは範囲 (viewBox) だけが
  // 切り取り後で幅は元のままという、どこにも存在しない状態で、自動保存で文書に残る。
  // 確定と「選択へ戻る」が同じ更新に重なると、文書側の同期は残っていたその途中の保存を
  // 「外から来た変更」として採用し、確定結果を巻き戻した (切り取った図が元の横幅まで引き伸ばされた)。
  // 途中経過の見た目は、原本 (`originalSpec`) に枠と影を重ねるこの面の中だけで足りる。
  const commitFinalCropBox = (box: GraphSvgCropBox) => {
    if (cropCommittedRef.current) return;
    cropCommittedRef.current = true;
    const sourceSpec = originalSpecRef.current ?? originalSpec;
    if (!onSpecChange || !sourceSpec) return;
    const nextSpec = cropGraphSpecToSvgBox(sourceSpec, box, { resizeToCrop: true });
    if (!nextSpec) return;

    onSpecChange(nextSpec, {
      source: "crop",
      cropBox: box,
      resizeToCrop: true,
    });
  };

  // Auto-start crop mode when triggered externally (e.g. overlay editing state).
  // Syncing an external trigger into local state is one of the cases where setState
  // in an effect is the simplest correct pattern.
  /* eslint-disable react-hooks/set-state-in-effect, react-hooks/exhaustive-deps */
  useEffect(() => {
    if (autoStartCrop && !isCropping && onSpecChange && !staticMode) {
      const nextCropBox = getCropBoxForSpec(propSpec);
      cropCommittedRef.current = cropByTouch;
      cropBoxRef.current = nextCropBox;
      originalSpecRef.current = propSpec;
      setCropBox(nextCropBox);
      setOriginalSpec(propSpec);
      setIsCropping(true);
    } else if (!autoStartCrop && isCropping) {
      const finalCropBox = cropBoxRef.current ?? cropBox;
      if (finalCropBox) {
        commitFinalCropBox(finalCropBox);
      }
      cropBoxRef.current = null;
      originalSpecRef.current = null;
      setIsCropping(false);
      setCropBox(null);
      setOriginalSpec(null);
    }
  }, [autoStartCrop]);
  /* eslint-enable react-hooks/set-state-in-effect, react-hooks/exhaustive-deps */

  /** 画面の操作 (拡大縮小、アプリの切り替えなど) に取られたドラッグは、始める前へ戻す。 */
  const callOffDrag = useCallback(() => {
    const start = dragStartRef.current;
    if (!start) return;
    dragStartRef.current = null;
    cropBoxRef.current = start.box;
    setCropBox(start.box);
  }, []);
  // 2本目の指が触れたら、紙面の拡大縮小になる。
  useEffect(() => {
    if (!cropByTouch || !isCropping) return;
    const joined = (event: TouchEvent) => { if (event.touches.length > 1) callOffDrag(); };
    window.addEventListener("touchstart", joined, { capture: true, passive: true });
    return () => window.removeEventListener("touchstart", joined, true);
  }, [cropByTouch, isCropping, callOffDrag]);

  const handlePointerDown = (e: React.PointerEvent, handle: string) => {
    if (!isCropping || !cropBox) return;
    e.preventDefault();
    e.stopPropagation();
    // 枠を掴んでいる間に触れた、もう1本の指。
    if (dragStartRef.current && cropByTouch) return;

    (e.target as HTMLElement).setPointerCapture(e.pointerId);

    dragStartRef.current = {
      pointerId: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      box: { ...cropBox },
      handle,
      ...(e.pointerType === "touch" && { finger: new FingerPull({ x: e.clientX, y: e.clientY }, e.timeStamp) }),
    };
  };

  /** つかんだ枠を、画面のその位置まで引く。`leaves` は指を離すとき。 */
  const pullCrop = (e: React.PointerEvent, leaves = false) => {
    const start = dragStartRef.current;
    const svg = svgRef.current;
    if (!start || !svg) return;
    const at = { x: e.clientX, y: e.clientY };
    const to = start.finger ? start.finger.to(at, leaves ? undefined : e.timeStamp) : at;
    if (!to) return;
    // 画面の移動量を図の座標へ。回転・拡大縮小は変換行列で受ける (要素の大きさで割るだけでは、
    // 回転した図形で向きも縮尺も狂う)。行列が取れない環境では、要素の大きさの比へ戻る。
    const delta = getSvgPointerDelta(svg, spec, to.x - start.x, to.y - start.y);
    if (!delta) return;
    const { x: dx, y: dy } = delta;

    // Alt (⌥) を押している間だけ、プロットの外へ広げられる = 描画範囲の拡大。縮尺は変えず、
    // 広げた分だけ範囲と図形の大きさが増える (確定は `commitFinalCropBox`)。
    const dragged = dragGraphCropBox({
      start: start.box,
      handle: start.handle,
      dx,
      dy,
      plot: cropPlotRect,
      expand: e.altKey || cropByTouch,
    });
    const newBox = cropByTouch
      ? restGraphCropBoxAtPlot(dragged, start.handle, cropPlotRect, getSvgReach(svg, spec, CROP_REST_PX))
      : dragged;

    cropBoxRef.current = newBox;
    setCropBox(newBox);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!isCropping || !cropBox || dragStartRef.current?.pointerId !== e.pointerId) return;
    e.preventDefault();
    e.stopPropagation();
    pullCrop(e);
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    const start = dragStartRef.current;
    if (!isCropping || start?.pointerId !== e.pointerId) return;
    e.preventDefault();
    e.stopPropagation();

    if (start.finger) pullCrop(e, true);
    (e.target as HTMLElement).releasePointerCapture(e.pointerId);
    dragStartRef.current = null;
    if (cropByTouch && cropBoxRef.current && !sameCropBox(cropBoxRef.current, start.box)) {
      cropCommittedRef.current = false;
      commitFinalCropBox(cropBoxRef.current);
    }
  };

  const handlePointerCancel = (e: React.PointerEvent) => {
    if (dragStartRef.current?.pointerId === e.pointerId) callOffDrag();
  };

  if (!range || !graphRange) {
    return (
      <div className={`graph2d-container ${className}`} style={{ position: "relative" }}>
        <svg
          className="graph2d-svg"
          data-testid="graph2d-svg"
          role="img"
          aria-label={tShape("graphPreview.rangeErrorAria", { description })}
          viewBox={`0 0 ${spec.width} ${spec.height}`}
          preserveAspectRatio="none"
        >
          <rect width={spec.width} height={spec.height} rx="6" className="graph2d-error-bg" />
          <text x={spec.width / 2} y={spec.height / 2} textAnchor="middle" className="graph2d-error-text">
            {tShape("graphPreview.cannotDraw")}
          </text>
        </svg>
      </div>
    );
  }

  const visibleRange = intersectGraphRanges(range, graphRange);
  const xTicks = visibleRange
    ? getCachedGraphTicks(visibleRange.xMin, visibleRange.xMax, spec.axes.xTickStep, spec.kind === "numberLine" ? 8 : 12)
    : [];
  const yTicks = visibleRange && spec.kind !== "numberLine"
    ? getCachedGraphTicks(visibleRange.yMin, visibleRange.yMax, spec.axes.yTickStep, 9)
    : [];
  const showX = spec.axes.showX !== false;
  const showY = spec.kind === "cartesian" && spec.axes.showY !== false;
  const showTicks = spec.axes.showTicks !== false;
  const xAxisWithinRange = visibleRange !== null && visibleRange.yMin <= 0 && visibleRange.yMax >= 0;
  const yAxisWithinRange = visibleRange !== null && visibleRange.xMin <= 0 && visibleRange.xMax >= 0;
  const showXAxis = showX && xAxisWithinRange;
  const showYAxis = showY && yAxisWithinRange;
  const xAxisY = axisY(range, spec, plotBox);
  const yAxisX = showY ? axisX(range, spec, plotBox) : null;
  const xAxisArrowId = `axis-arrow-${graphSvgId}-x`;
  const yAxisArrowId = `axis-arrow-${graphSvgId}-y`;
  // The axis is the one part of a graph whose style reaches a React style object rather than an SVG
  // attribute, and `isGraph2DSpec` checks the type of none of these three fields — so a `;` inside
  // any of them becomes a real extra declaration once this component is serialized with
  // `renderToStaticMarkup` for the SVG export. Each stored value is checked *before* the preset
  // default is applied, so rejecting one falls back to the preset instead of losing the axis style.
  const storedAxisColor = isSafeCssColor(spec.axes.axisColor) ? spec.axes.axisColor : undefined;
  const axisColor = storedAxisColor;
  const storedAxisStrokeWidth = isFiniteNumber(spec.axes.axisStrokeWidth) ? spec.axes.axisStrokeWidth : undefined;
  const axisStrokeWidth = storedAxisStrokeWidth;
  const axisStrokeDasharray = axisDasharray(spec.axes.axisDash);
  const axisStyle = axisColor || axisStrokeWidth !== undefined || axisStrokeDasharray
    ? {
        ...(axisColor ? { stroke: axisColor } : {}),
        ...(axisStrokeWidth !== undefined ? { strokeWidth: axisStrokeWidth } : {}),
        ...(axisStrokeDasharray ? { strokeDasharray: axisStrokeDasharray } : {}),
      }
    : undefined;
  const plotClipId = `graph2d-plot-clip-${graphSvgId}`;
  const graphClipId = `graph2d-graph-clip-${graphSvgId}`;
  const cropExpansionClipId = `graph2d-crop-expansion-clip-${graphSvgId}`;
  const cropExpansionGraphClipId = `graph2d-crop-expansion-graph-clip-${graphSvgId}`;
  const plotWidth = Math.max(0, spec.width - plotBox.left - plotBox.right);
  const plotHeight = Math.max(0, spec.height - plotBox.top - plotBox.bottom);
  const graphClipBox = getGraphDisplayClipBox(spec, plotBox);
  // Each axis has its own end, so each gets its own marker and its own plan.
  const xAxisEnd = planGraphAxisEnd(
    spec.axes.xAxisEndStyle,
    axisStrokeWidth ?? DEFAULT_GRAPH_AXIS_STROKE_WIDTH,
    showXAxis ? graphClipBox.width : Infinity,
  );
  const yAxisEnd = planGraphAxisEnd(
    spec.axes.yAxisEndStyle,
    axisStrokeWidth ?? DEFAULT_GRAPH_AXIS_STROKE_WIDTH,
    showYAxis && yAxisX !== null ? graphClipBox.height : Infinity,
  );
  const hasDrawableCurve = curvePaths.some((curvePath) => curvePath.path);

  const handleDefs = cropBox ? [
    { name: "tl", x: cropBox.left, y: cropBox.top, cursor: "nwse-resize" },
    { name: "tr", x: cropBox.left + cropBox.width, y: cropBox.top, cursor: "nesw-resize" },
    { name: "bl", x: cropBox.left, y: cropBox.top + cropBox.height, cursor: "nesw-resize" },
    { name: "br", x: cropBox.left + cropBox.width, y: cropBox.top + cropBox.height, cursor: "nwse-resize" },
    { name: "t", x: cropBox.left + cropBox.width / 2, y: cropBox.top, cursor: "ns-resize" },
    { name: "b", x: cropBox.left + cropBox.width / 2, y: cropBox.top + cropBox.height, cursor: "ns-resize" },
    { name: "l", x: cropBox.left, y: cropBox.top + cropBox.height / 2, cursor: "ew-resize" },
    { name: "r", x: cropBox.left + cropBox.width, y: cropBox.top + cropBox.height / 2, cursor: "ew-resize" },
  ] : [];

  return (
    <div
      ref={containerRef}
      className={`graph2d-container ${className} ${isCropping ? "cropping" : ""}`}
      style={{ position: "relative", width: "100%", height: "100%" }}
      onDoubleClick={handleDoubleClick}
      onPointerDown={(e) => {
        if (isCropping) {
          // Crop box and handles call stopPropagation in their own onPointerDown,
          // so reaching here means the user tapped outside the crop region — exit.
          e.stopPropagation();
          exitCropMode();
        }
      }}
    >
      <svg
        ref={svgRef}
        className="graph2d-svg"
        data-testid="graph2d-svg"
        role="img"
        aria-label={description}
        viewBox={`0 0 ${spec.width} ${spec.height}`}
        preserveAspectRatio="none"
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={cropByTouch ? handlePointerCancel : undefined}
        style={{ touchAction: isCropping ? "none" : "auto" }}
      >
        <title>{description}</title>
        <defs>
          {xAxisEnd.spec && (
            <GraphAxisEndMarker id={xAxisArrowId} axis="x" placement={xAxisEnd} spec={xAxisEnd.spec} color={axisColor} />
          )}
          {yAxisEnd.spec && (
            <GraphAxisEndMarker id={yAxisArrowId} axis="y" placement={yAxisEnd} spec={yAxisEnd.spec} color={axisColor} />
          )}
          <clipPath id={plotClipId}>
            <rect
              x={plotBox.left}
              y={plotBox.top}
              width={plotWidth}
              height={plotHeight}
            />
          </clipPath>
          <clipPath id={graphClipId}>
            <rect
              x={graphClipBox.x}
              y={graphClipBox.y}
              width={graphClipBox.width}
              height={graphClipBox.height}
            />
          </clipPath>
          {fillPaths.map(({ pattern, patternId, color, opacity }) =>
            pattern === "solid" ? null : (
              <GraphFillPatternDef
                key={patternId}
                id={patternId}
                pattern={pattern}
                color={color}
                opacity={opacity}
              />
            ),
          )}
        </defs>

        <rect
          x={plotBox.left}
          y={plotBox.top}
          width={plotWidth}
          height={plotHeight}
          rx="4"
          className="graph2d-plot-bg"
        />

        {fillPaths.length > 0 && (
          <g className="graph2d-fills" clipPath={`url(#${graphClipId})`}>
            {fillPaths.map(({ fill, path, color, opacity, pattern, patternId }) => (
              <path
                key={fill.id}
                className="graph2d-fill-region"
                data-testid="graph2d-fill-region"
                d={path}
                fill={pattern === "solid" ? color : `url(#${patternId})`}
                fillOpacity={pattern === "solid" ? opacity : undefined}
                fillRule="evenodd"
              />
            ))}
          </g>
        )}

        {spec.axes.grid && spec.kind === "cartesian" && (
          <g className="graph2d-grid">
            {xTicks.map((tick) => {
              const point = mapGraphPoint(tick, 0, range, spec, plotBox);
              return (
                <line
                  key={`x-grid-${tick}`}
                  x1={point.x}
                  x2={point.x}
                  y1={graphClipBox.y}
                  y2={graphClipBox.y + graphClipBox.height}
                />
              );
            })}
            {yTicks.map((tick) => {
              const point = mapGraphPoint(0, tick, range, spec, plotBox);
              return (
                <line
                  key={`y-grid-${tick}`}
                  x1={graphClipBox.x}
                  x2={graphClipBox.x + graphClipBox.width}
                  y1={point.y}
                  y2={point.y}
                />
              );
            })}
          </g>
        )}

        <g className="graph2d-axes">
          {/*
            * Each axis stops short of the display range by what its end gave up, so the end's point —
            * not the line's square edge — lands on the edge of the range.
            */}
          {showXAxis && (
            <line
              x1={graphClipBox.x}
              x2={graphClipBox.x + graphClipBox.width - xAxisEnd.trimPx}
              y1={xAxisY}
              y2={xAxisY}
              markerEnd={xAxisEnd.spec ? `url(#${xAxisArrowId})` : undefined}
              style={axisStyle}
            />
          )}
          {showYAxis && yAxisX !== null && (
            <line
              x1={yAxisX}
              x2={yAxisX}
              y1={graphClipBox.y + graphClipBox.height}
              y2={graphClipBox.y + yAxisEnd.trimPx}
              markerEnd={yAxisEnd.spec ? `url(#${yAxisArrowId})` : undefined}
              style={axisStyle}
            />
          )}
        </g>

        {showTicks && (
          <g className="graph2d-ticks">
            {showXAxis &&
              xTicks.filter((tick) => !(originLabeled && showYAxis && Math.abs(tick) < 1e-9)).map((tick) => {
                const point = mapGraphPoint(tick, 0, range, spec, plotBox);
                const tickTex = formatTickLabelTex(tick, spec.axes.xTickMode, spec.axes.xTickStep);
                const tickFontSize = isFiniteNumber(spec.axes.tickFontSize)
                  ? spec.axes.tickFontSize
                  : DEFAULT_GRAPH_TICK_FONT_SIZE_PT;
                const tickBox = measureTickLabelBoxPx(tickTex, tickFontSize, mathEnvironment);
                return (
                  <TexLabel
                    key={`x-tick-${tick}`}
                    cx={point.x}
                    cy={xAxisY + 18}
                    width={tickBox.width}
                    height={tickBox.height}
                    align="middle"
                    vAlign="middle"
                    tex={tickTex}
                    className="graph2d-tex-label"
                    fontSize={tickFontSize}
                    staticMode={staticMode}
                  />
                );
              })}
            {showYAxis &&
              yTicks.map((tick) => {
                const point = mapGraphPoint(0, tick, range, spec, plotBox);
                const tickTex = formatTickLabelTex(tick, spec.axes.yTickMode, spec.axes.yTickStep);
                const tickFontSize = isFiniteNumber(spec.axes.tickFontSize)
                  ? spec.axes.tickFontSize
                  : DEFAULT_GRAPH_TICK_FONT_SIZE_PT;
                const tickBox = measureTickLabelBoxPx(tickTex, tickFontSize, mathEnvironment);
                return (
                  <TexLabel
                    key={`y-tick-${tick}`}
                    cx={plotBox.left - 8}
                    cy={point.y}
                    width={tickBox.width}
                    height={tickBox.height}
                    align="end"
                    vAlign="middle"
                    tex={tickTex}
                    className="graph2d-tex-label"
                    fontSize={tickFontSize}
                    staticMode={staticMode}
                  />
                );
              })}
          </g>
        )}

        <g className="graph2d-curves" clipPath={`url(#${graphClipId})`}>
          {curvePaths.map(({ curve, path }) =>
            path ? (
              <path
                key={curve.id}
                data-testid="graph2d-curve"
                d={path}
                fill="none"
                stroke={normalizeGraphColor(curve.color)}
                strokeWidth={normalizeGraphCurveStrokeWidth(curve.strokeWidth)}
                strokeDasharray={graphCurveStrokeDasharray(curve)}
                strokeLinecap="butt"
                vectorEffect="non-scaling-stroke"
              />
            ) : null,
          )}
        </g>

        <g className="graph2d-point-guides" clipPath={`url(#${graphClipId})`}>
          {(spec.points ?? []).map((point) => {
            const parsed = parseGraphPoint(point);
            if (!parsed) {
              return null;
            }

            const mapped = mapGraphPoint(parsed.x, parsed.y, range, spec, plotBox);
            const color = normalizeGraphColor(point.color, "#dc2626");
            return (
              <g key={`point-guides-${point.id}`}>
                {point.showXProjection && showXAxis && (
                  <line
                    data-testid="graph2d-point-guide-x"
                    x1={mapped.x}
                    x2={mapped.x}
                    y1={mapped.y}
                    y2={xAxisY}
                    stroke={color}
                    strokeOpacity={0.65}
                    strokeDasharray="4 3"
                    vectorEffect="non-scaling-stroke"
                  />
                )}
                {point.showYProjection && showYAxis && yAxisX !== null && (
                  <line
                    data-testid="graph2d-point-guide-y"
                    x1={mapped.x}
                    x2={yAxisX}
                    y1={mapped.y}
                    y2={mapped.y}
                    stroke={color}
                    strokeOpacity={0.65}
                    strokeDasharray="4 3"
                    vectorEffect="non-scaling-stroke"
                  />
                )}
              </g>
            );
          })}
        </g>

        <g className="graph2d-points" clipPath={`url(#${graphClipId})`}>
          {(spec.points ?? []).map((point) => {
            const parsed = parseGraphPoint(point);
            if (!parsed) {
              return null;
            }
            const mapped = mapGraphPoint(parsed.x, parsed.y, range, spec, plotBox);
            const color = normalizeGraphColor(point.color, "#dc2626");
            const radius = normalizeGraphPointRadius(point.radius);
            const open = point.fill === "none";
            return (
              <g key={point.id}>
                {open && (
                  <circle
                    className="graph2d-point-open-halo"
                    cx={mapped.x}
                    cy={mapped.y}
                    r={radius + 1.4}
                    fill="#ffffff"
                    stroke="none"
                  />
                )}
                <circle
                  className="graph2d-point"
                  cx={mapped.x}
                  cy={mapped.y}
                  r={radius}
                  fill={open ? "#ffffff" : color}
                  stroke={color}
                  strokeWidth={open ? 2.4 : 0}
                  vectorEffect="non-scaling-stroke"
                />
              </g>
            );
          })}
        </g>

        {visibilityWarnings.length > 0 && (
          <text x={spec.width / 2} y={spec.height / 2} textAnchor="middle" className="graph2d-error-text graph2d-visibility-warning">
            {formatGraphWarning(visibilityWarnings[0], tShape)}
          </text>
        )}

        {!hasDrawableCurve && visibilityWarnings.length === 0 && spec.curves.length > 0 && (
          <text x={spec.width / 2} y={spec.height / 2} textAnchor="middle" className="graph2d-error-text">
            {tShape("graphPreview.cannotEvaluate")}
          </text>
        )}

        {/* Cropping UI inside SVG */}
        {isCropping && cropBox && (
          <>
            {/* Part of the plot the crop box cuts away */}
            {getGraphCropShadowRects(cropBox, cropPlotRect).map((rect, index) => (
              <rect
                key={`crop-shadow-${index}`}
                x={rect.x}
                y={rect.y}
                width={rect.width}
                height={rect.height}
                fill="#0f172a80"
                style={{ pointerEvents: "none" }}
              />
            ))}

            {/* Drawing range added by dragging the box past the plot (Alt held) */}
            {expansionPreview && (
              <g
                className="graph2d-crop-expansion"
                data-testid="graph2d-crop-expansion"
                clipPath={`url(#${cropExpansionClipId})`}
                style={{ pointerEvents: "none" }}
              >
                <clipPath id={cropExpansionClipId}>
                  <path d={getGraphCropExpansionClipPath(cropBox, cropPlotRect)} clipRule="evenodd" />
                </clipPath>
                <g transform={`translate(${expansionPreview.offsetX} ${expansionPreview.offsetY})`}>
                  <clipPath id={cropExpansionGraphClipId}>
                    <rect
                      x={expansionPreview.clipBox.x}
                      y={expansionPreview.clipBox.y}
                      width={expansionPreview.clipBox.width}
                      height={expansionPreview.clipBox.height}
                    />
                  </clipPath>
                  <rect
                    x={expansionPreview.plotRect.x}
                    y={expansionPreview.plotRect.y}
                    width={expansionPreview.plotRect.width}
                    height={expansionPreview.plotRect.height}
                    fill="#f1f1f1"
                  />
                  <g className="graph2d-axes">
                    {expansionPreview.xAxis && (
                      <line
                        x1={expansionPreview.xAxis.x1}
                        x2={expansionPreview.xAxis.x2}
                        y1={expansionPreview.xAxis.y}
                        y2={expansionPreview.xAxis.y}
                        style={axisStyle}
                      />
                    )}
                    {expansionPreview.yAxis && (
                      <line
                        x1={expansionPreview.yAxis.x}
                        x2={expansionPreview.yAxis.x}
                        y1={expansionPreview.yAxis.y1}
                        y2={expansionPreview.yAxis.y2}
                        style={axisStyle}
                      />
                    )}
                  </g>
                  <g clipPath={`url(#${cropExpansionGraphClipId})`}>
                    {expansionPreview.curves.map(({ curve, path }) => (
                      <path
                        key={curve.id}
                        d={path}
                        fill="none"
                        stroke={normalizeGraphColor(curve.color)}
                        strokeWidth={normalizeGraphCurveStrokeWidth(curve.strokeWidth)}
                        strokeDasharray={graphCurveStrokeDasharray(curve)}
                        strokeLinecap="butt"
                        vectorEffect="non-scaling-stroke"
                      />
                    ))}
                  </g>
                </g>
              </g>
            )}

            {/* Crop box border */}
            <rect
              x={cropBox.left}
              y={cropBox.top}
              width={cropBox.width}
              height={cropBox.height}
              fill="none"
              stroke="#2563eb"
              strokeWidth={2 * cropFrameScale}
              strokeDasharray={`${4 * cropFrameScale} ${3 * cropFrameScale}`}
              style={{ cursor: "move", pointerEvents: "all" }}
              onPointerDown={(e) => handlePointerDown(e, "center")}
            />

            {/* Drag Handles */}
            {handleDefs.map((h) => (
              <g key={h.name}>
                <circle
                  cx={h.x}
                  cy={h.y}
                  r={5 * cropFrameScale}
                  fill="#2563eb"
                  stroke="#ffffff"
                  strokeWidth={1.5 * cropFrameScale}
                  style={{ pointerEvents: "none" }}
                />
                <circle
                  cx={h.x}
                  cy={h.y}
                  r={cropTouchRadius ?? 14}
                  fill="transparent"
                  style={{ cursor: h.cursor, pointerEvents: "all" }}
                  onPointerDown={(e) => handlePointerDown(e, h.name)}
                />
              </g>
            ))}
          </>
        )}
      </svg>
      {isCropping && !cropByTouch && (
        <div className="graph2d-crop-hint" role="note">
          {tShape("graphPreview.cropExpandHint")}
        </div>
      )}
    </div>
  );
}

function sameCropBox(a: GraphSvgCropBox, b: GraphSvgCropBox): boolean {
  return a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height;
}

/** 指やペンで掴んだ辺が、元の端に留まる幅 (画面の px)。 */
const CROP_REST_PX = 8;

function getSvgPointerDelta(
  svg: SVGSVGElement,
  spec: Graph2DSpec,
  clientDx: number,
  clientDy: number,
): { x: number; y: number } | null {
  const matrix = typeof svg.getScreenCTM === "function" ? svg.getScreenCTM() : null;
  const byMatrix = matrix ? clientDeltaToSvgDelta(matrix, clientDx, clientDy) : null;
  if (byMatrix) {
    return byMatrix;
  }
  const rect = svg.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) {
    return null;
  }
  return { x: (clientDx * spec.width) / rect.width, y: (clientDy * spec.height) / rect.height };
}

/** 画面の `px` が、図の横と縦でどれだけに当たるか。 */
function getSvgReach(svg: SVGSVGElement, spec: Graph2DSpec, px: number): { x: number; y: number } {
  const across = getSvgPointerDelta(svg, spec, px, 0);
  const down = getSvgPointerDelta(svg, spec, 0, px);
  return across && down
    ? { x: Math.hypot(across.x, down.x), y: Math.hypot(across.y, down.y) }
    : { x: 0, y: 0 };
}

/** 切り取り枠をプロットの外へ広げたとき、確定後に足される部分の下見 (原本の座標系へ置くための平行移動つき)。 */
interface GraphCropExpansionPreview {
  offsetX: number;
  offsetY: number;
  plotRect: { x: number; y: number; width: number; height: number };
  clipBox: { x: number; y: number; width: number; height: number };
  curves: { curve: Graph2DSpec["curves"][number]; path: string }[];
  xAxis: { x1: number; x2: number; y: number } | null;
  yAxis: { x: number; y1: number; y2: number } | null;
}

/**
 * 確定したときと同じ `cropGraphSpecToSvgBox` の結果から、曲線と軸だけを組む。
 * 縮尺は原本と同じなので、結果のプロット左上を枠の左上に合わせて平行移動すれば、
 * 原本と重なる部分は原本の描画とぴったり一致する。
 */
function buildGraphCropExpansionPreview(source: Graph2DSpec, box: GraphSvgCropBox): GraphCropExpansionPreview | null {
  const cropped = cropGraphSpecToSvgBox(source, box, { resizeToCrop: true });
  if (!cropped) {
    return null;
  }
  try {
    const expanded = resolveGraph2DParameters(cropped);
    const expandedPlotBox = getGraphPlotBox(expanded);
    const expandedRange = getGraphNumericRange(expanded);
    const visibleRange = intersectGraphRanges(expandedRange, getGraphDisplayRange(expanded));
    const clipBox = getGraphDisplayClipBox(expanded, expandedPlotBox);
    const showXAxis = expanded.axes.showX !== false
      && visibleRange !== null && visibleRange.yMin <= 0 && visibleRange.yMax >= 0;
    const showYAxis = expanded.kind === "cartesian" && expanded.axes.showY !== false
      && visibleRange !== null && visibleRange.xMin <= 0 && visibleRange.xMax >= 0;
    const xAxisY = axisY(expandedRange, expanded, expandedPlotBox);
    const yAxisX = axisX(expandedRange, expanded, expandedPlotBox);
    return {
      offsetX: box.left - expandedPlotBox.left,
      offsetY: box.top - expandedPlotBox.top,
      plotRect: {
        x: expandedPlotBox.left,
        y: expandedPlotBox.top,
        width: Math.max(0, expanded.width - expandedPlotBox.left - expandedPlotBox.right),
        height: Math.max(0, expanded.height - expandedPlotBox.top - expandedPlotBox.bottom),
      },
      clipBox,
      curves: expanded.curves
        .map((curve) => ({ curve, path: getCachedGraphCurvePath(curve, expanded, expandedPlotBox) }))
        .filter((entry) => entry.path),
      xAxis: showXAxis ? { x1: clipBox.x, x2: clipBox.x + clipBox.width, y: xAxisY } : null,
      yAxis: showYAxis ? { x: yAxisX, y1: clipBox.y + clipBox.height, y2: clipBox.y } : null,
    };
  } catch {
    // 範囲が壊れたスペックでは下見を出さない (確定時は `cropGraphSpecToSvgBox` が null を返し何も書かない)。
    return null;
  }
}

function safeRange(spec: Graph2DSpec) {
  try {
    return getGraphNumericRange(spec);
  } catch {
    return null;
  }
}

function getCachedGraphCurvePath(
  curve: Graph2DSpec["curves"][number],
  spec: Graph2DSpec,
  plotBox: GraphPlotBox,
): string {
  const key = stableGraphCacheKey({
    curve,
    graphViewBox: spec.graphViewBox,
    height: spec.height,
    kind: spec.kind,
    plotBox,
    viewBox: spec.viewBox,
    width: spec.width,
  });
  return getCachedValue(graphCurvePathCache, key, () => buildFunctionPath(curve, spec, plotBox));
}

function getCachedGraphFillPath(
  spec: Graph2DSpec,
  fill: NonNullable<Graph2DSpec["fills"]>[number],
  plotBox: GraphPlotBox,
): string {
  const key = stableGraphCacheKey({
    // 軸は塗りつぶし領域の境界そのもの (resolveGraphFillRegion が showX / showY で分岐する)。
    // キーに含めないと軸の表示を切り替えたときに古い塗りが残る。
    axes: spec.axes,
    curves: spec.curves,
    fill,
    graphViewBox: spec.graphViewBox,
    height: spec.height,
    kind: spec.kind,
    plotBox,
    viewBox: spec.viewBox,
    width: spec.width,
  });
  return getCachedValue(graphFillPathCache, key, () => getGraphFillPath(spec, fill, plotBox) ?? "");
}

function getCachedGraphTicks(min: number, max: number, requestedStep: string | undefined, maxTicks: number): number[] {
  const key = `${min}:${max}:${requestedStep ?? ""}:${maxTicks}`;
  return getCachedValue(graphTicksCache, key, () => generateTicks(min, max, requestedStep, maxTicks));
}

/**
 * The axis line width when the document does not set one.
 *
 * Mirrors `.graph2d-axes line` in `document-surface.css`, which is what actually draws the axis: the
 * end is measured in stroke widths, so the trim in pixels needs the width the stylesheet applies.
 */
const DEFAULT_GRAPH_AXIS_STROKE_WIDTH = 1.2;

/**
 * Where the axis end sits and how much of the axis it costs.
 *
 * `none` draws no end at all. A name the outline table does not know draws the default end rather
 * than nothing, so an axis never silently loses its direction.
 */
function planGraphAxisEnd(
  style: GraphAxisEndStyle | undefined,
  strokeWidth: number,
  axisLength: number,
): ArrowheadPlacement {
  if (style === "none" || !Number.isFinite(axisLength)) {
    return NO_ARROWHEAD_PLACEMENT;
  }
  const kind = getArrowheadMarkerSpec(style)?.kind ?? DEFAULT_GRAPH_AXIS_END_STYLE;
  return planArrowheadEndpoints("none", kind, strokeWidth, axisLength, { start: 0, end: axisLength }).end;
}

/**
 * The axis end, drawn from the same outline table as a line's endpoint heads.
 *
 * The colour stays on the stylesheet (`.graph2d-axis-arrow`) unless the document sets one, the same
 * way the axis line itself does.
 */
function GraphAxisEndMarker({
  id,
  axis,
  placement,
  spec,
  color,
}: {
  id: string;
  axis: "x" | "y";
  placement: ArrowheadPlacement;
  spec: ArrowheadMarkerSpec;
  color: string | undefined;
}) {
  const { geometry } = spec;
  const open = geometry.kind === "polyline" && !geometry.filled;
  return (
    <marker
      id={id}
      data-axis={axis}
      data-axis-end={spec.kind}
      markerWidth={spec.markerWidth}
      markerHeight={spec.markerHeight}
      refX={placement.refX}
      refY={spec.refY}
      orient="auto"
      markerUnits="strokeWidth"
    >
      {geometry.kind === "circle" ? (
        <circle
          cx={geometry.cx}
          cy={geometry.cy}
          r={geometry.r}
          className="graph2d-axis-arrow"
          style={color ? { fill: color } : undefined}
        />
      ) : open ? (
        <path
          d={arrowheadPathData(geometry)}
          className="graph2d-axis-arrow graph2d-axis-arrow-open"
          strokeWidth={geometry.strokeWidth}
          strokeLinecap="butt"
          strokeLinejoin="miter"
          style={color ? { stroke: color } : undefined}
        />
      ) : (
        <path
          d={arrowheadPathData(geometry)}
          className="graph2d-axis-arrow"
          style={color ? { fill: color } : undefined}
        />
      )}
    </marker>
  );
}

function axisDasharray(dash: Graph2DSpec["axes"]["axisDash"]): string | undefined {
  if (dash === "dashed") {
    return "3 3";
  }
  if (dash === "dotted") {
    return "1.2 3";
  }
  return undefined;
}

function getCachedValue<T>(cache: Map<string, T>, key: string, createValue: () => T): T {
  const cached = cache.get(key);
  if (cached !== undefined) {
    cache.delete(key);
    cache.set(key, cached);
    return cached;
  }
  const value = createValue();
  cache.set(key, value);
  if (cache.size > GRAPH_CACHE_LIMIT) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) {
      cache.delete(oldestKey);
    }
  }
  return value;
}

function stableGraphCacheKey(value: unknown): string {
  return JSON.stringify(value);
}

function safeDisplayRange(spec: Graph2DSpec) {
  try {
    return getGraphDisplayRange(spec);
  } catch {
    return null;
  }
}


function normalizeGraphPointRadius(radius: number | undefined): number {
  return Number.isFinite(radius) && radius !== undefined
    ? Math.min(12, Math.max(1.5, radius))
    : 4.3;
}

function safeId(value: string): string {
  const normalized = value.replace(/[^a-zA-Z0-9_-]/g, "");
  return normalized || "graph";
}

function GraphFillPatternDef({
  id,
  pattern,
  color,
  opacity,
}: {
  id: string;
  pattern: Exclude<GraphFillPattern, "solid">;
  color: string;
  opacity: number;
}) {
  const backgroundOpacity = Math.min(0.22, opacity * 0.45);
  const markOpacity = Math.min(0.95, Math.max(0.36, opacity + 0.28));
  const lineProps = {
    stroke: color,
    strokeWidth: pattern === "cross" ? 1 : 1.25,
    strokeOpacity: markOpacity,
    strokeLinecap: "butt" as const,
  };

  if (pattern === "dots") {
    return (
      <pattern id={id} width="12" height="12" patternUnits="userSpaceOnUse">
        <rect width="12" height="12" fill={color} opacity={backgroundOpacity} />
        <circle cx="3" cy="3" r="1.15" fill={color} opacity={markOpacity} />
        <circle cx="9" cy="9" r="1.15" fill={color} opacity={markOpacity} />
      </pattern>
    );
  }

  const path = graphFillPatternPath(pattern);
  return (
    <pattern id={id} width="10" height="10" patternUnits="userSpaceOnUse">
      <rect width="10" height="10" fill={color} opacity={backgroundOpacity} />
      <path d={path} {...lineProps} />
    </pattern>
  );
}

function graphFillPatternPath(pattern: Exclude<GraphFillPattern, "solid">): string {
  switch (pattern) {
    case "diagonal":
      return "M -5 10 L 10 -5 M 0 10 L 10 0 M 5 10 L 10 5";
    case "diagonalBack":
      return "M 0 5 L 5 10 M 0 0 L 10 10 M 5 0 L 10 5";
    case "cross":
      return [
        "M -5 10 L 10 -5",
        "M 0 10 L 10 0",
        "M 5 10 L 10 5",
        "M 0 5 L 5 10",
        "M 0 0 L 10 10",
        "M 5 0 L 10 5",
      ].join(" ");
    case "horizontal":
      return "M 0 3.2 H 10 M 0 8.2 H 10";
    case "vertical":
      return "M 3.2 0 V 10 M 8.2 0 V 10";
    case "dots":
      return "";
  }
}

/**
 * グラフは本文の打鍵では変わらないので memo を掛ける。`getGraphDisplaySpec` が shape ごとに
 * spec の identity を保つようになったのが前提 (`graph-layout.ts`) — spec を毎回作り直して
 * いた状態では memo を掛けても素通りする。
 *
 * ただし編集面の呼び出し元 (`overlay-canvas/shape-renderer.tsx` の `onSpecChange`) は
 * レンダーごとに新しいクロージャを渡すので、**その経路では今のところ memo は効かない**
 * (親の `OverlayShapeView` 自体が memo 済みなので実害は出ていない)。効かせるには
 * ハンドラを shape.id で安定化させる必要がある。静的描画・印刷側の呼び出しには効く。
 */
export const Graph2DPreview = memo(Graph2DPreviewComponent);

Graph2DPreview.displayName = "Graph2DPreview";
