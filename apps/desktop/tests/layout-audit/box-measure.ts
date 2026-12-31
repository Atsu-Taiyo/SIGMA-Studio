/**
 * Reads the laid-out material from the editor DOM, in page-local CSS px at 100% zoom: every visible
 * piece of every frame (box, framed problem area) per page, every line of text, formula and picture
 * in the body. Runs inside the page (`page.evaluate(measureBoxes, input)`), so it
 * uses nothing from outside its body. The checks on these numbers are in `box-checks.ts`.
 */
export interface Side { width: number; style: string; color: string }
export interface FramePiece {
  key: string;
  label: string;
  page: number;
  /** Visible band of the frame on this page. */
  visTop: number;
  visBottom: number;
  /** The whole frame as laid out (it can reach past the band when it is cut). */
  top: number;
  bottom: number;
  left: number;
  right: number;
  sides: { top: Side; right: Side; bottom: Side; left: Side };
  radius: number;
}
export interface ContentItem {
  kind: "text" | "math" | "picture";
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Frames (by key) that hold this item, innermost last. */
  frames: string[];
  blockId: string;
  text: string;
  /**
   * The part of the width that is drawn, when an ancestor cuts the item at a side (width 0: none of it).
   * `x` and `width` stay as laid out, so a line that does not fit is still seen as too wide.
   */
  shown?: { x: number; width: number };
  /** For a formula: the width of the line it sits on (its paragraph's content box). */
  room?: number;
}
export interface PageGeometry { width: number; height: number; content: { left: number; right: number; top: number; bottom: number }; columns: { left: number; right: number }[] }
export interface BoxMeasurement { pageCount: number; zoom: number; page: PageGeometry; frames: FramePiece[]; items: ContentItem[] }

export interface BoxMeasureInput {
  excluded: string;
  fragmentRoots: string;
  marginsMm: { top: number; right: number; bottom: number; left: number };
  columns: number;
  columnGapMm: number;
}

export function measureBoxes({ excluded, fragmentRoots, marginsMm, columns, columnGapMm }: BoxMeasureInput): BoxMeasurement {
  const mm = 96 / 25.4;
  const canvas = document.querySelector<HTMLElement>(".editor-canvas .page-canvas");
  if (!canvas) throw new Error("page canvas missing");
  const zoom = Number(getComputedStyle(canvas).getPropertyValue("--editor-zoom")) || 1;
  const pageCount = Number(canvas.dataset.pageCount);
  const pageHeight = Number(canvas.dataset.pageHeight);
  const stride = Number(canvas.dataset.pageStride);
  const canvasRect = canvas.getBoundingClientRect();
  const pageWidth = canvasRect.width / zoom;
  const toX = (clientX: number) => (clientX - canvasRect.left) / zoom;
  const toY = (clientY: number) => (clientY - canvasRect.top) / zoom;
  const pageOf = (y: number) => Math.max(0, Math.min(pageCount - 1, Math.floor(y / stride)));
  const contentWidth = pageWidth - (marginsMm.left + marginsMm.right) * mm;
  const columnWidth = (contentWidth - (columns - 1) * columnGapMm * mm) / columns;
  const geometry: PageGeometry = {
    width: pageWidth,
    height: pageHeight,
    content: { left: marginsMm.left * mm, right: pageWidth - marginsMm.right * mm, top: marginsMm.top * mm, bottom: pageHeight - marginsMm.bottom * mm },
    columns: Array.from({ length: columns }, (_, index) => ({ left: marginsMm.left * mm + index * (columnWidth + columnGapMm * mm), right: marginsMm.left * mm + index * (columnWidth + columnGapMm * mm) + columnWidth })),
  };

  type Clip = { top: number; bottom: number; left: number; right: number };
  // The four sides of a `clip-path: inset(...)` in CSS px. The values can hold calc()/max() with %,
  // which only the browser resolves: each one goes into `top` or `left` of a probe inside a box of the
  // element's size (they take the containing block's height or width for %, and negative values).
  const insetOf = (clipPath: string, widthPx: number, heightPx: number): Clip | null => {
    const body = clipPath.slice(clipPath.indexOf("(") + 1, clipPath.lastIndexOf(")"));
    const values: string[] = [];
    let depth = 0;
    let current = "";
    for (const char of body) {
      depth += char === "(" ? 1 : char === ")" ? -1 : 0;
      if (depth === 0 && /\s/.test(char)) {
        if (current) values.push(current);
        current = "";
      } else current += char;
    }
    if (current) values.push(current);
    const round = values.indexOf("round");
    const edges = round >= 0 ? values.slice(0, round) : values;
    if (!edges.length) return null;
    const [top, right = top, bottom = top, left = right] = edges as [string, ...string[]];
    const box = document.createElement("div");
    box.style.cssText = `position:absolute;left:0;top:0;width:${widthPx}px;height:${heightPx}px;visibility:hidden;pointer-events:none`;
    const probe = document.createElement("div");
    probe.style.cssText = "position:absolute;left:0;top:0;width:0;height:0";
    box.append(probe);
    document.body.append(box);
    const resolve = (value: string, axis: "top" | "left") => {
      probe.style[axis] = "";
      probe.style[axis] = value;
      const resolved = probe.style[axis] ? probe.getBoundingClientRect()[axis] - box.getBoundingClientRect()[axis] : Number.NaN;
      probe.style[axis] = "0";
      return resolved;
    };
    const inset = { top: resolve(top, "top"), bottom: resolve(bottom, "top"), left: resolve(left, "left"), right: resolve(right, "left") };
    box.remove();
    return Object.values(inset).every(Number.isFinite) ? inset : null;
  };

  // The visible area of an element in client px, on the paper: ancestors that cut their content
  // (overflow hidden/clip, each axis on its own), a cut piece's clip-path inset (which also cuts a
  // formula wider than its column at the right), and the visible height a split block's source keeps in
  // a CSS variable. `captureEditorPages` (tests/electron/pdf-parity-metrics.ts) has the same rules. The editor's scroll area (overflow auto/scroll) and the
  // window's panes around it only decide what is on screen, not what is on the page, so the chain
  // stops there: lines scrolled out of view still count.
  const uncut: Clip = { top: -Infinity, bottom: Infinity, left: -Infinity, right: Infinity };
  const clipCache = new Map<Element, Clip>();
  const clipOf = (element: Element | null): Clip => {
    if (!element || element === document.body) return uncut;
    const cached = clipCache.get(element);
    if (cached) return cached;
    const style = getComputedStyle(element);
    if (/(auto|scroll)/.test(`${style.overflowY} ${style.overflow}`)) return uncut;
    const parent = clipOf(element.parentElement);
    let { top, bottom, left, right } = parent;
    const rect = element.getBoundingClientRect();
    if (/(hidden|clip)/.test(`${style.overflowY} ${style.overflow}`) && element !== document.documentElement) {
      top = Math.max(top, rect.top);
      bottom = Math.min(bottom, rect.bottom);
    }
    if (/(hidden|clip)/.test(style.overflowX) && element !== document.documentElement) {
      left = Math.max(left, rect.left);
      right = Math.min(right, rect.right);
    }
    const band = element instanceof HTMLElement
      ? element.classList.contains("text-flow-box-fragment-source") ? "--text-flow-box-fragment-visible-height" : element.hasAttribute("data-flow-extension-fragment-source") ? "--flow-extension-visible-height" : null
      : null;
    const visible = band ? Number.parseFloat((element as HTMLElement).style.getPropertyValue(band)) : Number.NaN;
    if (Number.isFinite(visible)) bottom = Math.min(bottom, rect.top + visible * zoom);
    const inset = style.clipPath.startsWith("inset(") ? insetOf(style.clipPath, rect.width / zoom, rect.height / zoom) : null;
    if (inset) {
      if (!Number.isFinite(visible)) {
        top = Math.max(top, rect.top + inset.top * zoom);
        bottom = Math.min(bottom, rect.bottom - inset.bottom * zoom);
      }
      left = Math.max(left, rect.left + inset.left * zoom);
      right = Math.min(right, rect.right - inset.right * zoom);
    }
    if (style.display === "none" || style.visibility === "hidden") {
      top = Infinity;
      bottom = -Infinity;
    }
    const clip = { top, bottom, left, right };
    clipCache.set(element, clip);
    return clip;
  };

  const MATH_SELECTOR = ".inline-math-node, .ML__latex, .katex-html";
  const roots = Array.from(canvas.querySelectorAll<HTMLElement>(`.page-flow, ${fragmentRoots}`));
  const frameSelector = "section.sigma-doc-box-block, [data-problem-area]";
  const keyOf = (frame: HTMLElement) => frame.matches("[data-problem-area]")
    ? `${frame.closest<HTMLElement>("[data-problem-id]")?.dataset.problemId ?? frame.dataset.problemId ?? "?"}:${frame.dataset.problemArea}`
    : frame.dataset.sigmaDocId ?? "?";
  const side = (style: CSSStyleDeclaration, name: string): Side => ({
    width: Number.parseFloat(style.getPropertyValue(`border-${name}-width`)) || 0,
    style: style.getPropertyValue(`border-${name}-style`),
    color: style.getPropertyValue(`border-${name}-color`),
  });

  const frames: FramePiece[] = [];
  const items: ContentItem[] = [];
  for (const root of roots) {
    for (const frame of Array.from(root.querySelectorAll<HTMLElement>(frameSelector))) {
      if (frame.closest(excluded)) continue;
      const nearestRoot = frame.closest(`.page-flow, ${fragmentRoots}`);
      if (nearestRoot !== root) continue;
      const frameRect = frame.getBoundingClientRect();
      // A framed problem area cut by a break keeps its box with a transparent border (`.frame-split`) and
      // draws each visible piece as an `aria-hidden` child with the layout engine's rect
      // (`ProblemAreaFrameFragmentPieces`), open where `first-frame-area` / `last-frame-area` is missing.
      // Those children are the frame's pieces; the section itself draws no line.
      const drawers = frame.matches("[data-problem-area].frame-split")
        ? Array.from(frame.querySelectorAll<HTMLElement>(":scope > [aria-hidden='true'].with-frame"))
        : [frame];
      for (const drawer of drawers) {
        const style = getComputedStyle(drawer);
        const sides = { top: side(style, "top"), right: side(style, "right"), bottom: side(style, "bottom"), left: side(style, "left") };
        const drawn = Object.values(sides).filter((value) => value.width > 0 && value.style !== "none" && value.style !== "hidden").length;
        if (drawn === 0) continue;
        const rect = drawer.getBoundingClientRect();
        // An open edge of a piece reaches past its band: the frame goes on in another piece.
        const laidTop = drawer === frame || drawer.classList.contains("first-frame-area") ? rect.top : Math.min(frameRect.top, rect.top - zoom);
        const laidBottom = drawer === frame || drawer.classList.contains("last-frame-area") ? rect.bottom : Math.max(frameRect.bottom, rect.bottom + zoom);
        const clip = clipOf(drawer);
        const visTop = Math.max(rect.top, clip.top);
        const visBottom = Math.min(rect.bottom, clip.bottom);
        if (visBottom - visTop < 1) continue;
        const page = pageOf(toY(visTop) + 0.5);
        const offset = page * stride;
        // A piece is only what is in its page's text area (a cut piece ends at the body's edge, not the paper's).
        const pieceTop = Math.max(toY(visTop) - offset, geometry.content.top);
        const pieceBottom = Math.min(toY(visBottom) - offset, geometry.content.bottom);
        if (pieceBottom - pieceTop < 1) continue;
        frames.push({
          key: keyOf(frame),
          label: (frame.querySelector(".sigma-doc-box-title")?.textContent ?? frame.dataset.problemArea ?? "").trim().slice(0, 20),
          page,
          visTop: pieceTop,
          visBottom: pieceBottom,
          top: toY(laidTop) - offset,
          bottom: toY(laidBottom) - offset,
          left: toX(rect.left),
          right: toX(rect.right),
          sides,
          radius: Number.parseFloat(style.borderTopLeftRadius) || 0,
        });
      }
    }

    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const element = node instanceof Element ? node : node.parentElement;
      if (!element || element.closest(excluded) || element.closest(".katex-mathml")) continue;
      if (element.closest(`.page-flow, ${fragmentRoots}`) !== root) continue;
      let kind: ContentItem["kind"] | null = null;
      let rects: DOMRect[] = [];
      if (node.nodeType === Node.TEXT_NODE) {
        if (!node.textContent?.trim() || element.closest(`.katex, ${MATH_SELECTOR}`)) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        rects = Array.from(range.getClientRects());
        kind = "text";
      } else if (element.matches(MATH_SELECTOR) && !element.parentElement?.closest(MATH_SELECTOR)) {
        // A formula is one item (its outermost box): its own glyphs are not lines of text.
        rects = [element.getBoundingClientRect()];
        kind = "math";
      } else if (element.matches("img, svg") && !element.closest(`svg svg, .katex, button, ${MATH_SELECTOR}`)) {
        rects = [element.getBoundingClientRect()];
        kind = "picture";
      }
      if (!kind) continue;
      const clip = clipOf(element);
      const frameKeys: string[] = [];
      for (let current = element.closest<HTMLElement>(frameSelector); current; current = current.parentElement?.closest<HTMLElement>(frameSelector) ?? null) {
        if (!root.contains(current)) break;
        frameKeys.unshift(keyOf(current));
      }
      const block = element.closest<HTMLElement>("[data-sigma-doc-id]");
      const line = kind === "math" ? element.closest<HTMLElement>("p, [data-sigma-doc-id]") : null;
      const lineStyle = line ? getComputedStyle(line) : null;
      const room = line && lineStyle ? (line.getBoundingClientRect().width / zoom) - (Number.parseFloat(lineStyle.paddingLeft) || 0) - (Number.parseFloat(lineStyle.paddingRight) || 0) - (Number.parseFloat(lineStyle.borderLeftWidth) || 0) - (Number.parseFloat(lineStyle.borderRightWidth) || 0) : undefined;
      for (const rect of rects) {
        if (rect.width < 0.5 || rect.height < 0.5) continue;
        const top = Math.max(rect.top, clip.top);
        const bottom = Math.min(rect.bottom, clip.bottom);
        // Only what is drawn: a cut piece's hidden part is not on the page.
        if (bottom - top < 1) continue;
        const y = toY(top);
        const page = pageOf(y + 0.5);
        const left = Math.max(rect.left, clip.left);
        const right = Math.min(rect.right, clip.right);
        const cutAtSide = left > rect.left || right < rect.right;
        items.push({
          kind, page, x: toX(rect.left), y: y - page * stride, width: rect.width / zoom, height: (bottom - top) / zoom,
          frames: frameKeys, blockId: block?.dataset.sigmaDocId ?? "", text: kind === "text" ? (node.textContent ?? "").trim().slice(0, 24) : kind,
          ...(cutAtSide ? { shown: { x: toX(left), width: Math.max(0, right - left) / zoom } } : {}),
          ...(room !== undefined ? { room } : {}),
        });
      }
    }
  }

  return { pageCount, zoom, page: geometry, frames, items };
}
