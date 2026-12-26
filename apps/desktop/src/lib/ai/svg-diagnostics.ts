import { estimateTextWidthEm, multiplySvgMatrices, parseSvgTransform, SVG_IDENTITY, svgNumbers, type SvgMatrix } from "@/features/drawing";
import { childrenOf, parseStaticSvg, resolvedAttrs, svgViewport, tagOf, type XmlNode } from "../svg-image-source";
import { svgFontSizePx } from "../svg-text-to-overlay";
import { tv } from "./validation-locale";

export type SvgDiagnosticCode =
  | "svg_raw_tex"
  | "svg_open_path_default_fill"
  | "svg_text_outside_viewbox"
  | "svg_geometry_outside_viewbox"
  | "svg_tiny_text"
  | "svg_oversized_text"
  | "svg_text_overlap"
  | "svg_text_stroke_inherited"
  | "svg_text_baseline_unsupported"
  | "svg_white_background_rect";

export interface SvgDiagnosticIssue {
  severity: "warning";
  code: SvgDiagnosticCode;
  message: string;
  detail?: string;
}

export interface InspectAiSvgOptions {
  /** Rendered display width in px (used to check effective text legibility). */
  displayWidth?: number;
  /** Rendered display height in px. */
  displayHeight?: number;
}

interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

interface TextEntry {
  text: string;
  box: Box;
  fontSizePx: number;
}

const INHERITED = new Set([
  "fill",
  "stroke",
  "stroke-width",
  "font-size",
  "text-anchor",
  "dominant-baseline",
  "alignment-baseline",
  "visibility",
]);

const SKIP_CONTAINERS = new Set([
  "defs",
  "clipPath",
  "mask",
  "marker",
  "title",
  "desc",
  "linearGradient",
  "radialGradient",
]);

const RAW_TEX_REGEX = /\$(?:[^$\n]|\\\$)+\$|\\(?:frac|dfrac|tfrac|sqrt|theta|alpha|beta|gamma|delta|pi|sin|cos|tan|log|ln|vec|overrightarrow|angle|triangle|circ|cdot|times|div|pm|leq|leqq|geq|geqq|neq|ne|infty|to|rightarrow|leftrightarrow|mathrm|text|left|right)\b/;

const WHITE_COLORS = new Set(["#fff", "#ffffff", "white", "rgb(255,255,255)"]);
const VIEWBOX_OVERFLOW_TOLERANCE = 2;
const MIN_EFFECTIVE_TEXT_PX = 9;
const MAX_EFFECTIVE_TEXT_PX = 48;
const MAX_DIAGNOSTICS = 12;

function isWhiteColor(value: string | undefined): boolean {
  if (!value) return false;
  return WHITE_COLORS.has(value.trim().toLowerCase().replace(/\s+/g, ""));
}

function applyMatrix(m: SvgMatrix, x: number, y: number): { x: number; y: number } {
  return {
    x: m[0] * x + m[2] * y + m[4],
    y: m[1] * x + m[3] * y + m[5],
  };
}

function boxFromPoints(points: ReadonlyArray<{ x: number; y: number }>): Box | null {
  if (points.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const pt of points) {
    if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y)) continue;
    if (pt.x < minX) minX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y > maxY) maxY = pt.y;
  }
  return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null;
}

function parseSingleNumber(value: string | undefined, fallback = 0): number {
  if (value === undefined) return fallback;
  const nums = svgNumbers(value);
  return nums.length >= 1 && Number.isFinite(nums[0]) ? nums[0] : fallback;
}

function collectTextContent(node: XmlNode): string {
  const parts: string[] = [];
  const walk = (current: XmlNode) => {
    const tag = tagOf(current);
    if (tag === "#text") {
      parts.push(String(current["#text"] ?? ""));
      return;
    }
    for (const child of childrenOf(current)) walk(child);
  };
  walk(node);
  return parts.join("").replace(/\s+/g, " ").trim();
}

/**
 * Extracts anchor/control points from an SVG path `d` attribute for lightweight
 * bounds and closedness checks without a full rasterizer.
 */
function inspectPathData(d: string): { points: Array<{ x: number; y: number }>; closed: boolean; segmentCount: number } {
  const tokens = d.match(/[MmLlHhVvCcSsQqTtAaZz]|[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g) ?? [];
  const points: Array<{ x: number; y: number }> = [];
  let x = 0;
  let y = 0;
  let startX = 0;
  let startY = 0;
  let cmd: string | null = null;
  let i = 0;
  let closed = false;
  let segmentCount = 0;
  const need: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };

  while (i < tokens.length) {
    if (/^[A-Za-z]$/.test(tokens[i])) {
      cmd = tokens[i++];
    } else if (!cmd) {
      break;
    } else if (cmd === "M") {
      cmd = "L";
    } else if (cmd === "m") {
      cmd = "l";
    }
    const upper = cmd.toUpperCase();
    const rel = cmd !== upper;
    if (upper === "Z") {
      closed = true;
      x = startX;
      y = startY;
      cmd = null;
      continue;
    }
    const k = need[upper];
    if (k === undefined || i + k > tokens.length) break;
    const args = tokens.slice(i, i + k).map(Number);
    i += k;
    if (args.some((n) => !Number.isFinite(n))) break;
    const ox = rel ? x : 0;
    const oy = rel ? y : 0;

    if (upper === "M") {
      x = args[0] + ox;
      y = args[1] + oy;
      startX = x;
      startY = y;
      points.push({ x, y });
    } else if (upper === "L" || upper === "T") {
      x = args[0] + ox;
      y = args[1] + oy;
      points.push({ x, y });
      segmentCount += 1;
    } else if (upper === "H") {
      x = args[0] + ox;
      points.push({ x, y });
      segmentCount += 1;
    } else if (upper === "V") {
      y = args[0] + oy;
      points.push({ x, y });
      segmentCount += 1;
    } else if (upper === "Q") {
      const cx = args[0] + ox;
      const cy = args[1] + oy;
      const ex = args[2] + ox;
      const ey = args[3] + oy;
      // Midpoint of quadratic Bézier lies on the curve; avoids false overflow from far control points.
      points.push({ x: 0.25 * x + 0.5 * cx + 0.25 * ex, y: 0.25 * y + 0.5 * cy + 0.25 * ey });
      x = ex;
      y = ey;
      points.push({ x, y });
      segmentCount += 1;
    } else if (upper === "C") {
      const c1x = args[0] + ox;
      const c1y = args[1] + oy;
      const c2x = args[2] + ox;
      const c2y = args[3] + oy;
      const ex = args[4] + ox;
      const ey = args[5] + oy;
      points.push({
        x: 0.125 * x + 0.375 * c1x + 0.375 * c2x + 0.125 * ex,
        y: 0.125 * y + 0.375 * c1y + 0.375 * c2y + 0.125 * ey,
      });
      x = ex;
      y = ey;
      points.push({ x, y });
      segmentCount += 1;
    } else if (upper === "S") {
      const ex = args[2] + ox;
      const ey = args[3] + oy;
      x = ex;
      y = ey;
      points.push({ x, y });
      segmentCount += 1;
    } else if (upper === "A") {
      x = args[5] + ox;
      y = args[6] + oy;
      points.push({ x, y });
      segmentCount += 1;
    }
  }
  return { points, closed, segmentCount };
}

function primitiveBox(tag: string, attrs: Record<string, string>, matrix: SvgMatrix): Box | null {
  if (tag === "rect") {
    const x = parseSingleNumber(attrs.x, 0);
    const y = parseSingleNumber(attrs.y, 0);
    const w = parseSingleNumber(attrs.width, 0);
    const h = parseSingleNumber(attrs.height, 0);
    if (w <= 0 || h <= 0) return null;
    return boxFromPoints([
      applyMatrix(matrix, x, y),
      applyMatrix(matrix, x + w, y),
      applyMatrix(matrix, x + w, y + h),
      applyMatrix(matrix, x, y + h),
    ]);
  }
  if (tag === "circle") {
    const cx = parseSingleNumber(attrs.cx, 0);
    const cy = parseSingleNumber(attrs.cy, 0);
    const r = parseSingleNumber(attrs.r, 0);
    if (r <= 0) return null;
    return boxFromPoints([
      applyMatrix(matrix, cx - r, cy - r),
      applyMatrix(matrix, cx + r, cy - r),
      applyMatrix(matrix, cx + r, cy + r),
      applyMatrix(matrix, cx - r, cy + r),
    ]);
  }
  if (tag === "ellipse") {
    const cx = parseSingleNumber(attrs.cx, 0);
    const cy = parseSingleNumber(attrs.cy, 0);
    const rx = parseSingleNumber(attrs.rx, 0);
    const ry = parseSingleNumber(attrs.ry, 0);
    if (rx <= 0 || ry <= 0) return null;
    return boxFromPoints([
      applyMatrix(matrix, cx - rx, cy - ry),
      applyMatrix(matrix, cx + rx, cy - ry),
      applyMatrix(matrix, cx + rx, cy + ry),
      applyMatrix(matrix, cx - rx, cy + ry),
    ]);
  }
  if (tag === "line") {
    const x1 = parseSingleNumber(attrs.x1, 0);
    const y1 = parseSingleNumber(attrs.y1, 0);
    const x2 = parseSingleNumber(attrs.x2, 0);
    const y2 = parseSingleNumber(attrs.y2, 0);
    return boxFromPoints([applyMatrix(matrix, x1, y1), applyMatrix(matrix, x2, y2)]);
  }
  if (tag === "polyline" || tag === "polygon") {
    const nums = svgNumbers(attrs.points ?? "");
    const pts: Array<{ x: number; y: number }> = [];
    for (let i = 0; i + 1 < nums.length; i += 2) {
      pts.push(applyMatrix(matrix, nums[i], nums[i + 1]));
    }
    return boxFromPoints(pts);
  }
  if (tag === "path" && attrs.d) {
    const { points } = inspectPathData(attrs.d);
    return boxFromPoints(points.map((pt) => applyMatrix(matrix, pt.x, pt.y)));
  }
  return null;
}

function isBoxOutsideViewBox(box: Box, vb: [number, number, number, number]): boolean {
  const [vx, vy, vw, vh] = vb;
  return (
    box.minX < vx - VIEWBOX_OVERFLOW_TOLERANCE ||
    box.minY < vy - VIEWBOX_OVERFLOW_TOLERANCE ||
    box.maxX > vx + vw + VIEWBOX_OVERFLOW_TOLERANCE ||
    box.maxY > vy + vh + VIEWBOX_OVERFLOW_TOLERANCE
  );
}

function formatBox(box: Box): string {
  return `[${Math.round(box.minX)},${Math.round(box.minY)}..${Math.round(box.maxX)},${Math.round(box.maxY)}]`;
}

function boxOverlapRatio(a: Box, b: Box): { intersectionArea: number; ratio: number } {
  const ox = Math.max(0, Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX));
  const oy = Math.max(0, Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY));
  const intersectionArea = ox * oy;
  if (intersectionArea <= 0) return { intersectionArea: 0, ratio: 0 };
  const areaA = Math.max(1, (a.maxX - a.minX) * (a.maxY - a.minY));
  const areaB = Math.max(1, (b.maxX - b.minX) * (b.maxY - b.minY));
  return { intersectionArea, ratio: intersectionArea / Math.min(areaA, areaB) };
}

/**
 * Lightweight, renderer-free self-check diagnostics for AI-authored static SVGs.
 * Returns actionable warnings (never throws) so the AI can fix viewBox clipping,
 * raw TeX strings, tiny text, text collisions, missing fill="none", or conversion
 * hazards in a single turn.
 */
export function inspectAiSvgDiagnostics(svg: string, options: InspectAiSvgOptions = {}): SvgDiagnosticIssue[] {
  let root: XmlNode;
  try {
    root = parseStaticSvg(svg);
  } catch {
    return [];
  }

  const rootAttrs = resolvedAttrs(root);
  let viewBox: [number, number, number, number];
  try {
    const vp = svgViewport(rootAttrs, { w: options.displayWidth ?? 0, h: options.displayHeight ?? 0 });
    if (vp.viewBox.length < 4) return [];
    viewBox = [vp.viewBox[0], vp.viewBox[1], vp.viewBox[2], vp.viewBox[3]];
  } catch {
    return [];
  }

  const [vx, vy, vw, vh] = viewBox;
  const displayScale = options.displayWidth && vw > 0
    ? options.displayWidth / vw
    : options.displayHeight && vh > 0
      ? options.displayHeight / vh
      : 1;

  const issues: SvgDiagnosticIssue[] = [];
  const pushIssue = (issue: SvgDiagnosticIssue) => {
    if (issues.length < MAX_DIAGNOSTICS) issues.push(issue);
  };
  const texts: TextEntry[] = [];
  let geometryOverflowReported = false;
  let openPathFillReported = false;
  let whiteBgReported = false;
  let baselineReported = false;
  let strokeTextReported = false;

  const rootInherited: Record<string, string> = {};
  for (const key of INHERITED) {
    if (rootAttrs[key] !== undefined) rootInherited[key] = rootAttrs[key];
  }
  if (!rootInherited["font-size"]) rootInherited["font-size"] = "16";

  const walk = (node: XmlNode, inherited: Record<string, string>, matrix: SvgMatrix, inClipOrMask: boolean) => {
    const tag = tagOf(node);
    if (tag === "#text" || SKIP_CONTAINERS.has(tag)) return;
    const own = resolvedAttrs(node);
    if (own.display === "none" || own.visibility === "hidden") return;

    const attrs = { ...inherited, ...own };
    let nextMatrix = matrix;
    try {
      if (own.transform) nextMatrix = multiplySvgMatrices(matrix, parseSvgTransform(own.transform));
    } catch {
      // Keep parent matrix when transform cannot be parsed.
    }
    const parentFontSize = parseSingleNumber(inherited["font-size"], 16);
    let currentFontSize = parentFontSize;
    if (own["font-size"]) {
      try {
        currentFontSize = svgFontSizePx(own["font-size"], parentFontSize);
        attrs["font-size"] = String(currentFontSize);
      } catch {
        // Ignore unparseable font-size here.
      }
    }

    const nextInClip = inClipOrMask || Boolean(own["clip-path"] && own["clip-path"] !== "none");

    if (tag === "g") {
      const nextInherited: Record<string, string> = {};
      for (const key of INHERITED) {
        if (attrs[key] !== undefined) nextInherited[key] = attrs[key];
      }
      for (const child of childrenOf(node)) {
        walk(child, nextInherited, nextMatrix, nextInClip);
      }
      return;
    }

    if (tag === "rect" && !whiteBgReported) {
      const fill = own.fill ?? attrs.fill;
      const fillOpacity = parseSingleNumber(own["fill-opacity"] ?? own.opacity, 1);
      if (isWhiteColor(fill) && fillOpacity >= 0.9) {
        const box = primitiveBox("rect", own, nextMatrix);
        if (box && (box.maxX - box.minX) >= vw * 0.9 && (box.maxY - box.minY) >= vh * 0.9) {
          whiteBgReported = true;
          pushIssue({
            severity: "warning",
            code: "svg_white_background_rect",
            message: tv("svg.diagWhiteBackgroundRect"),
          });
        }
      }
    }

    // Open polyline / path without explicit fill defaults to black fill in SVG.
    if (!openPathFillReported && (tag === "polyline" || tag === "path")) {
      const hasExplicitFill = attrs.fill !== undefined;
      if (!hasExplicitFill) {
        if (tag === "polyline") {
          const pts = svgNumbers(own.points ?? "");
          if (pts.length >= 6) {
            openPathFillReported = true;
            pushIssue({
              severity: "warning",
              code: "svg_open_path_default_fill",
              message: tv("svg.diagOpenPolylineFill"),
            });
          }
        } else if (tag === "path" && own.d) {
          const parsed = inspectPathData(own.d);
          if (!parsed.closed && parsed.segmentCount >= 2) {
            openPathFillReported = true;
            pushIssue({
              severity: "warning",
              code: "svg_open_path_default_fill",
              message: tv("svg.diagOpenPathFill"),
            });
          }
        }
      }
    }

    if (tag === "text") {
      const content = collectTextContent(node);
      if (content) {
        if (RAW_TEX_REGEX.test(content)) {
          pushIssue({
            severity: "warning",
            code: "svg_raw_tex",
            message: tv("svg.diagRawTex", { content }),
            detail: content,
          });
        }
        if (!strokeTextReported && attrs.stroke && attrs.stroke !== "none") {
          strokeTextReported = true;
          pushIssue({
            severity: "warning",
            code: "svg_text_stroke_inherited",
            message: tv("svg.diagTextStrokeInherited", { content, stroke: attrs.stroke }),
            detail: content,
          });
        }
        const domBase = attrs["dominant-baseline"];
        const alignBase = attrs["alignment-baseline"];
        if (
          !baselineReported &&
          ((domBase && !["auto", "alphabetic"].includes(domBase)) ||
            (alignBase && !["auto", "alphabetic"].includes(alignBase)))
        ) {
          baselineReported = true;
          pushIssue({
            severity: "warning",
            code: "svg_text_baseline_unsupported",
            message: tv("svg.diagTextBaselineUnsupported", { content }),
            detail: content,
          });
        }

        const scaleX = Math.hypot(nextMatrix[0], nextMatrix[1]);
        const scaleY = Math.hypot(nextMatrix[2], nextMatrix[3]);
        const matrixScale = Math.min(scaleX, scaleY) || 1;
        const effectivePx = currentFontSize * matrixScale * displayScale;
        if (effectivePx < MIN_EFFECTIVE_TEXT_PX) {
          pushIssue({
            severity: "warning",
            code: "svg_tiny_text",
            message: tv("svg.diagTinyText", { content, px: effectivePx.toFixed(1) }),
            detail: content,
          });
        } else if (effectivePx > MAX_EFFECTIVE_TEXT_PX) {
          pushIssue({
            severity: "warning",
            code: "svg_oversized_text",
            message: tv("svg.diagOversizedText", { content, px: effectivePx.toFixed(1) }),
            detail: content,
          });
        }

        const x = parseSingleNumber(own.x, 0) + parseSingleNumber(own.dx, 0);
        const y = parseSingleNumber(own.y, 0) + parseSingleNumber(own.dy, 0);
        const widthUser = Math.max(currentFontSize * 0.45, estimateTextWidthEm(content) * currentFontSize);
        const ascent = currentFontSize * 0.8;
        const descent = currentFontSize * 0.2;
        const anchor = attrs["text-anchor"] ?? "start";
        const x0 = anchor === "middle" ? x - widthUser / 2 : anchor === "end" ? x - widthUser : x;
        const x1 = x0 + widthUser;
        const y0 = y - ascent;
        const y1 = y + descent;
        const box = boxFromPoints([
          applyMatrix(nextMatrix, x0, y0),
          applyMatrix(nextMatrix, x1, y0),
          applyMatrix(nextMatrix, x1, y1),
          applyMatrix(nextMatrix, x0, y1),
        ]);
        if (box) {
          if (!nextInClip && isBoxOutsideViewBox(box, viewBox)) {
            pushIssue({
              severity: "warning",
              code: "svg_text_outside_viewbox",
              message: tv("svg.diagTextOutsideViewBox", {
                content,
                box: formatBox(box),
                viewBox: `${vx} ${vy} ${vw} ${vh}`,
              }),
              detail: content,
            });
          }
          texts.push({ text: content, box, fontSizePx: effectivePx });
        }
      }
      return;
    }

    if (!nextInClip && !geometryOverflowReported) {
      const box = primitiveBox(tag, own, nextMatrix);
      if (box && isBoxOutsideViewBox(box, viewBox)) {
        geometryOverflowReported = true;
        pushIssue({
          severity: "warning",
          code: "svg_geometry_outside_viewbox",
          message: tv("svg.diagGeometryOutsideViewBox", {
            tag,
            box: formatBox(box),
            viewBox: `${vx} ${vy} ${vw} ${vh}`,
          }),
          detail: tag,
        });
      }
    }
  };

  let rootMatrix = SVG_IDENTITY;
  try {
    if (rootAttrs.transform) rootMatrix = parseSvgTransform(rootAttrs.transform);
  } catch {
    // Keep identity.
  }

  for (const child of childrenOf(root)) {
    walk(child, rootInherited, rootMatrix, false);
  }

  // Pairwise text-text overlap detection (conservative threshold to avoid false positives on adjacent labels).
  for (let i = 0; i < texts.length && issues.length < MAX_DIAGNOSTICS; i++) {
    for (let j = i + 1; j < texts.length && issues.length < MAX_DIAGNOSTICS; j++) {
      const a = texts[i];
      const b = texts[j];
      const { intersectionArea, ratio } = boxOverlapRatio(a.box, b.box);
      if (intersectionArea >= 8 && ratio >= 0.25) {
        pushIssue({
          severity: "warning",
          code: "svg_text_overlap",
          message: tv("svg.diagTextOverlap", {
            first: a.text,
            firstBox: formatBox(a.box),
            second: b.text,
            secondBox: formatBox(b.box),
          }),
          detail: `${a.text} / ${b.text}`,
        });
      }
    }
  }

  return issues;
}
