/**
 * Cuts a settled page canvas into paper-sized windows.
 *
 * The PDF is a clone of the editor canvas (docs/pdf-parity-architecture.md), so
 * nothing here may re-measure or re-position content. Each window clips one page
 * band out of the settled canvas clone. Off-page absolute overlay shapes, off-page
 * backdrop sheets, and completely off-page flow units are omitted (with contiguous
 * preceding off-page flow units replaced by a measured flow-root spacer that
 * preserves exact vertical origin and collapsed margins). Remaining in-flow text
 * keeps every frozen box; only ink outside the paper band is omitted from those boxes.
 */

import { stripWrappingMarkdownCodeFence } from "@/features/rendering/core";
import { FLOW_DX_ATTRIBUTE, FLOW_DY_ATTRIBUTE } from "@/components/editor/page-canvas/flow-probe";
import { visibleBlockClientRect } from "@/components/editor/page-canvas/visible-block-rect";
import { getEffectiveZoom } from "@/features/rendering/adapters";

/**
 * Preserve the settled text boxes in the derived output DOM. Chromium's PDF
 * paint pass can round intrinsic font metrics differently from screen layout;
 * letting each paragraph grow again accumulates displacement through the full
 * canvas, even though the page windows and pagination have already settled.
 * These are copies of the canonical measured boxes, not a second layout pass.
 */
export function preserveSettledTextBlockHeights(source: HTMLElement, clone: HTMLElement): void {
  const selector = ".text-flow-editor :is(p, h1, h2, h3, h4, h5, h6)";
  const originals = source.querySelectorAll<HTMLElement>(selector);
  const copies = clone.querySelectorAll<HTMLElement>(selector);
  if (originals.length !== copies.length) throw new Error("Output text clone differs from settled canvas");
  originals.forEach((element, index) => {
    const height = element.getBoundingClientRect().height / getEffectiveZoom(element, "y");
    if (!Number.isFinite(height) || height <= 0) return;
    copies[index].style.boxSizing = "border-box";
    // CSSOM serializes ordinary dimensions with limited decimal precision.
    // The hidden PDF renderer reparses that HTML; rounding down many heights
    // would accumulate another offset. Custom-property tokens retain the exact
    // settled value across that serialization boundary.
    copies[index].style.setProperty("--paged-settled-text-height", `${height}px`);
    copies[index].style.height = "var(--paged-settled-text-height)";
  });
}

export interface PagedCanvasMetrics {
  pageCount: number;
  pageHeightPx: number;
  pageWidthPx: number;
  pageStridePx: number;
}

/**
 * Reads the layout result the canvas published after its own measurement pass.
 * Returns `null` while the canvas has not produced a layout yet.
 */
export function readPagedCanvasMetrics(canvas: HTMLElement | null): PagedCanvasMetrics | null {
  if (!canvas) {
    return null;
  }
  const pageCount = readPositiveNumber(canvas.dataset.pageCount);
  const pageHeightPx = readPositiveNumber(canvas.dataset.pageHeight);
  const pageStridePx = readPositiveNumber(canvas.dataset.pageStride);
  const pageWidthPx = canvas.getBoundingClientRect().width;
  if (pageCount === null || pageHeightPx === null || pageStridePx === null || pageWidthPx <= 0) {
    return null;
  }
  return {
    pageCount: Math.round(pageCount),
    pageHeightPx,
    pageWidthPx,
    pageStridePx,
  };
}

/**
 * Strips editing affordances from a clone. Only attributes that cannot affect
 * layout are touched — no stylesheet keys off any of them, so the clone lays out
 * byte-identically to the staged canvas.
 */
export function sanitizePagedClone(root: HTMLElement): void {
  root.removeAttribute("id");
  root.querySelectorAll("[contenteditable]").forEach((element) => {
    // Chromium changes the intrinsic box metrics of some nested editor nodes
    // when this attribute disappears. Keep its layout-affecting presence while
    // making every cloned editor explicitly non-editable.
    element.setAttribute("contenteditable", "false");
  });
  root.querySelectorAll("[tabindex]").forEach((element) => {
    element.removeAttribute("tabindex");
  });
  root.querySelectorAll("[autofocus]").forEach((element) => {
    element.removeAttribute("autofocus");
  });
}

/**
 * Attributes that identify a piece of content. Page windows duplicate in-flow
 * content, so these have to be scoped to the page the element actually
 * lands on — otherwise `[data-sigma-doc-id="…"]` would resolve to page 1's copy of
 * a block that prints on page 5.
 */
const OWNED_ATTRIBUTES = [
  "data-sigma-doc-id",
  "data-overlay-shape-id",
  "data-flow-unit-id",
] as const;

const OWNED_SELECTOR = OWNED_ATTRIBUTES.map((name) => `[${name}]`).join(",");

/**
 * Assigns each identified element to its visible fragment's page. Measured once
 * against the settled canvas; the clones are structurally identical, so the result
 * applies to them by document order.
 */
export function measurePageOwnership(canvas: HTMLElement, metrics: PagedCanvasMetrics): number[] {
  const canvasTop = canvas.getBoundingClientRect().top;
  const lastPageIndex = Math.max(0, metrics.pageCount - 1);
  return Array.from(canvas.querySelectorAll<HTMLElement>(OWNED_SELECTOR)).map((element) => {
    // A paragraph's natural top may be on the previous page while its remaining
    // lines are visible in this continuation. Use the same clip as hit testing.
    const visible = visibleBlockClientRect(element);
    if (!visible) return -1;
    const top = visible.top - canvasTop;
    const index = Math.floor(top / metrics.pageStridePx);
    return Math.min(lastPageIndex, Math.max(0, index));
  });
}

/**
 * Ownership is measured in source document order and then bound to the matching
 * template elements before shape subtrees are omitted from a page clone.
 */
/**
 * Overlay shapes are absolutely positioned inside the settled canvas. Keeping
 * a shape in every page clone multiplies large imported diagrams by the page
 * count, even though the paper window clips all but its visible pages. Clone
 * the settled DOM, omitting only shape subtrees that cannot intersect this page.
 */
interface FlowUnitPruneInfo {
  templateElement: Element;
  eligible: boolean;
  firstPage: number;
  lastPage: number;
  naturalTop: number;
  naturalBottom: number;
  marginTop: number;
  marginBottom: number;
  textRunGroup: string | null;
}

interface FlowPrunePlan {
  templateFlow: Element;
  flowContentTop: number;
  canCollapseSpacers: boolean;
  units: FlowUnitPruneInfo[];
}

/** The paragraph whose first line carries the item's marker. */
function listItemText(element: Element): Element | null {
  return element.matches("li") ? element.firstElementChild : null;
}

function cloneVisiblePage(
  source: HTMLElement,
  pageIndex: number,
  visibleShapePages: ReadonlyMap<Element, readonly [number, number]>,
  visibleSheetPages: ReadonlyMap<Element, readonly [number, number]>,
  ownership: ReadonlyMap<Element, number>,
  textPages: ReadonlyMap<Element, readonly [number, number]>,
  flowPrune: FlowPrunePlan | null,
): { clone: HTMLElement; ownedElements: Map<Element, number> } {
  const ownedElements = new Map<Element, number>();
  const cloneNode = (node: Node): Node | null => {
    if (node instanceof Element) {
      const visiblePages = visibleShapePages.get(node);
      if (visiblePages && (pageIndex < visiblePages[0] || pageIndex > visiblePages[1])) return null;
      const sheetPages = visibleSheetPages.get(node);
      if (sheetPages && (pageIndex < sheetPages[0] || pageIndex > sheetPages[1])) return null;
    }
    const clone = node.cloneNode(false);
    if (node instanceof Element && clone instanceof Element && ownership.has(node)) {
      ownedElements.set(clone, ownership.get(node)!);
    }
    if (flowPrune && node === flowPrune.templateFlow) {
      appendPrunedFlowChildren(clone as HTMLElement, pageIndex, flowPrune, cloneNode);
      return clone;
    }
    const textRange = node instanceof Element ? textPages.get(node) : undefined;
    if (textRange && (pageIndex < textRange[0] || pageIndex > textRange[1])) {
      // Keep the measured paragraph box and its sibling position/margins. Only
      // clipped ink is omitted; an empty text line avoids :empty CSS changing it.
      clone.appendChild(node.ownerDocument!.createTextNode("\u200b"));
      return clone;
    }
    const itemText = node instanceof Element ? listItemText(node) : null;
    const itemRange = itemText ? textPages.get(itemText) : undefined;
    if (itemRange && (pageIndex < itemRange[0] || pageIndex > itemRange[1])) {
      // The marker hangs on the first line. A marker larger than the empty line left below would push the
      // paragraph down, and every following item with it. Its ink is off this page together with the text.
      (clone as HTMLElement).style.listStyleType = "none";
    }
    for (const child of Array.from(node.childNodes)) {
      const copied = cloneNode(child);
      if (copied) clone.appendChild(copied);
    }
    return clone;
  };
  return { clone: cloneNode(source) as HTMLElement, ownedElements };
}

/**
 * Keeps only flow units that can intersect `pageIndex` (plus unprunable units),
 * collapsing contiguous preceding off-page runs into a single flow-root spacer of
 * identical measured span and omitting trailing off-page units completely.
 * This keeps per-page DOM O(page content) instead of O(document length).
 */
function appendPrunedFlowChildren(
  clonedFlow: HTMLElement,
  pageIndex: number,
  plan: FlowPrunePlan,
  cloneNode: (node: Node) => Node | null,
): void {
  const { units, flowContentTop, canCollapseSpacers } = plan;
  const isVisible = (u: FlowUnitPruneInfo): boolean =>
    !u.eligible || (pageIndex >= u.firstPage && pageIndex <= u.lastPage);

  let lastVisible = -1;
  for (let i = units.length - 1; i >= 0; i -= 1) {
    if (isVisible(units[i])) {
      lastVisible = i;
      break;
    }
  }
  if (lastVisible < 0) return;

  const ownerDoc = clonedFlow.ownerDocument;
  let i = 0;
  while (i <= lastVisible) {
    if (isVisible(units[i])) {
      const copied = cloneNode(units[i].templateElement);
      if (copied) clonedFlow.appendChild(copied);
      i += 1;
      continue;
    }
    const runStart = i;
    while (i <= lastVisible && !isVisible(units[i])) i += 1;
    const nextIdx = i; // guaranteed <= lastVisible and visible
    let collapsed = false;
    if (canCollapseSpacers) {
      const topBound = runStart === 0
        ? flowContentTop
        : units[runStart - 1].naturalBottom + units[runStart - 1].marginBottom;
      const span = units[nextIdx].naturalTop - topBound - units[nextIdx].marginTop;
      if (Number.isFinite(span) && span >= -0.01) {
        const spacer = ownerDoc.createElement("div");
        spacer.setAttribute("aria-hidden", "true");
        spacer.setAttribute("data-paged-flow-spacer", "true");
        // Preserve adjacent `[data-text-run-group] + [data-text-run-group]` CSS rules
        // when the pruned unit immediately before `nextIdx` belonged to a text-run group.
        const precedingGroup = units[nextIdx - 1]?.textRunGroup;
        const followingGroup = runStart > 0 ? units[runStart]?.textRunGroup : null;
        if (precedingGroup && units[nextIdx].textRunGroup) {
          spacer.setAttribute("data-text-run-group", precedingGroup);
        } else if (followingGroup && runStart > 0 && units[runStart - 1].textRunGroup) {
          spacer.setAttribute("data-text-run-group", followingGroup);
        }
        spacer.style.cssText = "display:flow-root;box-sizing:border-box;margin:0;padding:0;border:0";
        spacer.style.setProperty("--paged-flow-spacer-height", `${Math.max(0, span)}px`);
        spacer.style.height = "var(--paged-flow-spacer-height)";
        clonedFlow.appendChild(spacer);
        collapsed = true;
      }
    }
    if (!collapsed) {
      for (let j = runStart; j < nextIdx; j += 1) {
        const copied = cloneNode(units[j].templateElement);
        if (copied) clonedFlow.appendChild(copied);
      }
    }
  }
  // Preserve `[data-text-run-group]:has(+ [data-text-run-group])` when trailing run units are omitted.
  const trailingGroup = units[lastVisible + 1]?.textRunGroup;
  if (trailingGroup && units[lastVisible].textRunGroup) {
    const sentinel = ownerDoc.createElement("div");
    sentinel.setAttribute("aria-hidden", "true");
    sentinel.setAttribute("data-paged-flow-spacer", "true");
    sentinel.setAttribute("data-text-run-group", trailingGroup);
    sentinel.style.cssText = "display:flow-root;height:0;margin:0;padding:0;border:0";
    clonedFlow.appendChild(sentinel);
  }
}

function measureVisibleSheetPages(
  canvas: HTMLElement,
  clonedCanvas: Element,
  metrics: PagedCanvasMetrics,
): ReadonlyMap<Element, readonly [number, number]> {
  const sourceSheets = canvas.querySelectorAll<HTMLElement>(".page-backdrop > .a4-page-sheet");
  const clonedSheets = clonedCanvas.querySelectorAll(".page-backdrop > .a4-page-sheet");
  const ranges = new Map<Element, readonly [number, number]>();
  if (sourceSheets.length !== clonedSheets.length) return ranges;
  const canvasTop = canvas.getBoundingClientRect().top;
  const lastPage = Math.max(0, metrics.pageCount - 1);
  sourceSheets.forEach((sheet, index) => {
    const rect = sheet.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const inkBleedPx = 16;
    const top = rect.top - canvasTop - inkBleedPx;
    const bottom = rect.bottom - canvasTop + inkBleedPx;
    const first = Math.max(0, Math.min(lastPage, Math.floor((top - metrics.pageHeightPx) / metrics.pageStridePx) + 1));
    const last = Math.max(0, Math.min(lastPage, Math.floor(bottom / metrics.pageStridePx)));
    ranges.set(clonedSheets[index], [first, last]);
  });
  return ranges;
}

function firstInFlowChild(parent: HTMLElement, edge: "top" | "bottom", view: Window): HTMLElement | null {
  let child = (edge === "top" ? parent.firstElementChild : parent.lastElementChild) as HTMLElement | null;
  while (child) {
    const s = view.getComputedStyle(child);
    if (s.display !== "none" && s.position !== "absolute" && s.position !== "fixed" && (!s.float || s.float === "none")) {
      return child;
    }
    child = (edge === "top" ? child.nextElementSibling : child.previousElementSibling) as HTMLElement | null;
  }
  return null;
}

function effectiveCollapsedEdgeMargin(
  element: HTMLElement,
  edge: "top" | "bottom",
  view: Window,
): number {
  const marginProp = edge === "top" ? "marginTop" : "marginBottom";
  const borderProp = edge === "top" ? "borderTopWidth" : "borderBottomWidth";
  const paddingProp = edge === "top" ? "paddingTop" : "paddingBottom";
  // CSS 2.1 §8.3.1 margin collapsing: max(positive margins) + min(negative margins).
  let maxPositive = 0;
  let minNegative = 0;
  const includeMargin = (raw: string) => {
    const value = parseFloat(raw) || 0;
    if (value > maxPositive) maxPositive = value;
    else if (value < minNegative) minNegative = value;
  };
  includeMargin(view.getComputedStyle(element)[marginProp]);
  let current: HTMLElement | null = element;
  while (current) {
    const style = view.getComputedStyle(current);
    if (style.display !== "block" && style.display !== "list-item" && style.display !== "contents") break;
    if (style.display !== "contents") {
      if ((parseFloat(style[borderProp]) || 0) > 0 || (parseFloat(style[paddingProp]) || 0) > 0) break;
      if ((style.overflowY && style.overflowY !== "visible") || style.position === "absolute" || style.position === "fixed") break;
    }
    const child = firstInFlowChild(current, edge, view);
    if (!child) break;
    const childStyle = view.getComputedStyle(child);
    // Any in-flow block-level child (including grid/flex/flow-root/table) collapses its
    // OWN outer edge margin with its display:block parent; only stop descending INTO it
    // when the child itself establishes a new formatting context.
    const isBlockLevel = childStyle.display === "block"
      || childStyle.display === "list-item"
      || childStyle.display === "contents"
      || childStyle.display === "grid"
      || childStyle.display === "flex"
      || childStyle.display === "flow-root"
      || childStyle.display === "table";
    if (!isBlockLevel) break;
    includeMargin(childStyle[marginProp]);
    if (childStyle.display !== "block" && childStyle.display !== "list-item" && childStyle.display !== "contents") break;
    current = child;
  }
  return maxPositive + minNegative;
}

function measureFlowPrunePlan(
  canvas: HTMLElement,
  clonedCanvas: Element,
  metrics: PagedCanvasMetrics,
): FlowPrunePlan | null {
  const sourceFlow = canvas.querySelector<HTMLElement>(".page-flow");
  const templateFlow = clonedCanvas.querySelector(".page-flow");
  if (!sourceFlow || !templateFlow) return null;
  const sourceUnits = Array.from(sourceFlow.children) as HTMLElement[];
  const templateUnits = Array.from(templateFlow.children);
  if (sourceUnits.length === 0 || sourceUnits.length !== templateUnits.length) return null;

  const view = sourceFlow.ownerDocument.defaultView;
  if (!view) return null;
  const flowStyle = view.getComputedStyle(sourceFlow);
  const canCollapseSpacers = (flowStyle.display === "block" || flowStyle.display === "flow-root")
    && (!flowStyle.columnCount || flowStyle.columnCount === "auto" || flowStyle.columnCount === "1");
  if (!canCollapseSpacers) return null;
  const flowRect = sourceFlow.getBoundingClientRect();
  const canvasTop = canvas.getBoundingClientRect().top;
  const flowContentTop = flowRect.top + (parseFloat(flowStyle.borderTopWidth) || 0) + (parseFloat(flowStyle.paddingTop) || 0);
  const lastPage = Math.max(0, metrics.pageCount - 1);
  const inkBleedPx = 64;

  const units: FlowUnitPruneInfo[] = sourceUnits.map((unit, index) => {
    const style = view.getComputedStyle(unit);
    const rect = unit.getBoundingClientRect();
    const dy = style.position === "relative" ? (parseFloat(style.top) || 0) : 0;
    const marginTop = effectiveCollapsedEdgeMargin(unit, "top", view);
    const marginBottom = effectiveCollapsedEdgeMargin(unit, "bottom", view);
    const naturalTop = rect.top - dy;
    const naturalBottom = rect.bottom - dy;
    const inNormalFlow = style.position !== "absolute" && style.position !== "fixed" && (!style.float || style.float === "none");
    // Retain units carrying shared SVG definitions (<defs>/<symbol>/gradients/clips/masks/filters),
    // code continuations, or embedded media; ordinary local inline math <svg> (e.g. \sqrt bars)
    // has no shared definitions and can be safely pruned when completely off-page.
    const hasProtectedContent = Boolean(
      unit.querySelector(
        "svg defs, svg symbol, svg linearGradient, svg radialGradient, svg pattern, svg clipPath, svg mask, svg filter, canvas, video, style, math-field, .print-code, [data-paged-code-fragment]",
      ),
    );
    const eligible = inNormalFlow && !hasProtectedContent && rect.width > 0 && rect.height > 0;
    let firstPage = 0;
    let lastVisiblePage = lastPage;
    if (eligible) {
      let top = rect.top;
      let bottom = rect.bottom;
      for (const desc of unit.querySelectorAll("*")) {
        const b = desc.getBoundingClientRect();
        if (b.width <= 0 || b.height <= 0) continue;
        if (b.top < top) top = b.top;
        if (b.bottom > bottom) bottom = b.bottom;
      }
      firstPage = Math.floor((top - canvasTop - inkBleedPx - metrics.pageHeightPx) / metrics.pageStridePx) + 1;
      lastVisiblePage = Math.floor((bottom - canvasTop + inkBleedPx) / metrics.pageStridePx);
    }
    return {
      templateElement: templateUnits[index],
      eligible,
      firstPage,
      lastPage: lastVisiblePage,
      naturalTop,
      naturalBottom,
      marginTop,
      marginBottom,
      textRunGroup: unit.getAttribute("data-text-run-group"),
    };
  });

  const firstFlowOrigin = units.length > 0 && units[0].eligible
    ? units[0].naturalTop - units[0].marginTop
    : flowContentTop;

  return { templateFlow, flowContentTop: firstFlowOrigin, canCollapseSpacers, units };
}

/** Keep in-flow boxes, but do not multiply off-page formula glyph trees by page count. */
function measureTextPages(
  source: HTMLElement,
  template: HTMLElement,
  canvas: HTMLElement,
  metrics: PagedCanvasMetrics,
): ReadonlyMap<Element, readonly [number, number]> {
  const selector = ".text-flow-editor :is(p, h1, h2, h3, h4, h5, h6)";
  const originals = source.querySelectorAll<HTMLElement>(selector);
  const copies = template.querySelectorAll<HTMLElement>(selector);
  const ranges = new Map<Element, readonly [number, number]>();
  if (originals.length !== copies.length) return ranges;
  const canvasTop = canvas.getBoundingClientRect().top;
  originals.forEach((element, index) => {
    // Only boxes whose height is already frozen by preserveSettledTextBlockHeights
    // qualify. Keep foreign content, shared SVG definitions and title pseudo-ink.
    // ProseMirror uses src-less img separators as caret buffers, not document images.
    if (!copies[index].style.getPropertyValue("--paged-settled-text-height")
      || element.matches(".sigma-doc-box-title, .sigma-doc-box-subtitle")
      || element.querySelector("svg, img:not(.ProseMirror-separator:not([src]):not([srcset])), canvas, video, table, style, math-field")) return;
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    // A marker that already pushes its paragraph down cannot be dropped with the text: keep the item whole.
    const item = element.parentElement;
    if (item && listItemText(item) === element && Math.abs(rect.top - item.getBoundingClientRect().top) > 0.5) return;
    // Include descendant boxes (raised formula parts, decorations, transforms),
    // not just the paragraph border. Retain a conservative ink bleed as for shapes.
    let top = rect.top, bottom = rect.bottom;
    for (const child of element.querySelectorAll("*")) {
      const bounds = child.getBoundingClientRect();
      if (bounds.width <= 0 || bounds.height <= 0) continue;
      top = Math.min(top, bounds.top); bottom = Math.max(bottom, bounds.bottom);
    }
    const first = Math.floor((top - canvasTop - 32 - metrics.pageHeightPx) / metrics.pageStridePx) + 1;
    const last = Math.floor((bottom - canvasTop + 32) / metrics.pageStridePx);
    ranges.set(copies[index], [first, last]);
  });
  return ranges;
}

function measureVisibleShapePages(
  canvas: HTMLElement,
  clonedCanvas: Element,
  metrics: PagedCanvasMetrics,
): ReadonlyMap<Element, readonly [number, number]> {
  const sourceShapes = canvas.querySelectorAll<HTMLElement>(".overlay-shape[data-overlay-shape-id]");
  const clonedShapes = clonedCanvas.querySelectorAll(".overlay-shape[data-overlay-shape-id]");
  const ranges = new Map<Element, readonly [number, number]>();
  if (sourceShapes.length !== clonedShapes.length) return ranges;
  const canvasTop = canvas.getBoundingClientRect().top;
  const lastPage = Math.max(0, metrics.pageCount - 1);
  sourceShapes.forEach((shape, index) => {
    const rect = shape.getBoundingClientRect();
    // An unmeasured shape is retained on every page rather than risk omitting ink.
    if (rect.width <= 0 || rect.height <= 0) return;
    // Retain near-edge shadows, strokes, arrowheads and text ink that can
    // extend beyond the positioned shape's own border box.
    const inkBleedPx = 32;
    const top = rect.top - canvasTop - inkBleedPx;
    const bottom = rect.bottom - canvasTop + inkBleedPx;
    const first = Math.max(0, Math.min(lastPage, Math.floor((top - metrics.pageHeightPx) / metrics.pageStridePx) + 1));
    const last = Math.max(0, Math.min(lastPage, Math.floor(bottom / metrics.pageStridePx)));
    ranges.set(clonedShapes[index], [first, last]);
  });
  return ranges;
}

/**
 * Oversized code blocks keep only fixed-size continuation placeholders in the staged canvas.
 * Hydrate the one placeholder owned by this page from the canonical first-fragment `<pre>`.
 * Doing this after cloning keeps the staged DOM O(lines + pages), rather than materializing the
 * whole code string in every continuation before every page clones the complete canvas.
 */
export function hydratePagedCodeFragment(clonedCanvas: Element, pageIndex: number): void {
  const sources = Array.from(
    clonedCanvas.querySelectorAll<HTMLElement>(".print-code[data-sigma-doc-id]"),
  );
  const viewports = clonedCanvas.querySelectorAll<HTMLElement>(
    `[data-paged-code-fragment][data-fragment-page-index="${pageIndex}"]`,
  );

  viewports.forEach((viewport) => {
    const sourceId = viewport.getAttribute("data-box-source-id");
    const target = viewport.querySelector<HTMLElement>(":scope > .editor-box-fragment-editor");
    const source = sources.find((element) => element.getAttribute("data-sigma-doc-id") === sourceId);
    if (!source || !target) {
      return;
    }

    const clone = source.cloneNode(true) as HTMLElement;
    clone.removeAttribute("id");
    clone.removeAttribute("data-sigma-doc-id");
    clone.classList.remove("text-flow-box-fragment-source");
    clone.style.removeProperty("--text-flow-box-fragment-visible-height");
    clone.style.removeProperty("--text-flow-box-fragment-hidden-bottom");
    // 続きの位置は viewport と editor が決める。元のブロックに付いたページ割りのずらしが残ると、二重にずれて帯の外へ出る。
    for (const property of ["position", "top", "left"]) clone.style.removeProperty(property);
    clone.removeAttribute(FLOW_DX_ATTRIBUTE);
    clone.removeAttribute(FLOW_DY_ATTRIBUTE);
    target.replaceChildren(clone);
  });
}

/**
 * The editing DOM represents every newline as its own `<br>` node. Collapse plain code in the
 * clone template so a large block does not multiply its nodes across page windows. Preserve
 * styled runs and syntax tokens: flattening those changes both their appearance and line wraps.
 * Editing widgets are removed from every code block before reading its text.
 */
export function compactPagedCodeBlocks(root: Element): void {
  root.querySelectorAll<HTMLElement>(".print-code").forEach((code) => {
    code.querySelectorAll("[data-code-block-action-button='true']").forEach((button) => {
      (button.closest(".editor-control-anchor") ?? button).remove();
    });
    const original = readCodeDomText(code);
    const text = stripWrappingMarkdownCodeFence(original);
    if (hasStyledCodeContent(code)) {
      if (text !== original) {
        retainCodeTextRange(code, original, text);
      }
      return;
    }
    code.replaceChildren(code.ownerDocument.createTextNode(text));
  });
}

function hasStyledCodeContent(code: HTMLElement): boolean {
  return Array.from(code.querySelectorAll("*")).some((element) => element.tagName !== "BR");
}

/** Keep the markup around a stripped fence when the remaining text is one contiguous range. */
function retainCodeTextRange(code: HTMLElement, original: string, text: string): void {
  const start = original.indexOf(text);
  if (start < 0) {
    code.replaceChildren(code.ownerDocument.createTextNode(text));
    return;
  }
  const range = code.ownerDocument.createRange();
  const from = codeTextBoundary(code, start);
  const to = codeTextBoundary(code, start + text.length);
  if (!from || !to) {
    code.replaceChildren(code.ownerDocument.createTextNode(text));
    return;
  }
  range.setStart(from.node, from.offset);
  range.setEnd(to.node, to.offset);
  code.replaceChildren(range.cloneContents());
}

function codeTextBoundary(root: Node, position: number): { node: Node; offset: number } | null {
  let current = 0;
  function visit(parent: Node): { node: Node; offset: number } | null {
    for (const [index, node] of Array.from(parent.childNodes).entries()) {
      const length = node.nodeType === Node.TEXT_NODE
        ? (node.textContent?.length ?? 0)
        : node instanceof HTMLElement && node.tagName === "BR" ? 1 : 0;
      if (length > 0) {
        if (position <= current + length) {
          if (node.nodeType === Node.TEXT_NODE) {
            return { node, offset: position - current };
          }
          return { node: parent, offset: index + (position === current + 1 ? 1 : 0) };
        }
        current += length;
      } else {
        const nested = visit(node);
        if (nested) return nested;
      }
    }
    return null;
  }
  return visit(root) ?? (position === current ? { node: root, offset: root.childNodes.length } : null);
}

function readCodeDomText(root: Node): string {
  let text = "";
  root.childNodes.forEach((node) => {
    if (node.nodeType === 3) {
      text += node.textContent ?? "";
    } else if (node instanceof HTMLElement && node.tagName === "BR") {
      text += "\n";
    } else {
      text += readCodeDomText(node);
    }
  });
  return text;
}

export interface BuildPageWindowsOptions {
  /** The `.page-mode` root rendered by the paged canvas. */
  stageRoot: HTMLElement;
  /** The settled `.page-canvas` inside `stageRoot`. */
  canvas: HTMLElement;
  /** Receives the page windows. Existing children are replaced. */
  container: HTMLElement;
  metrics: PagedCanvasMetrics;
}

/**
 * Materializes one clipped window per page. Returns the number of pages written.
 */
export function buildPageWindows({
  stageRoot,
  canvas,
  container,
  metrics,
}: BuildPageWindowsOptions): number {
  const ownerDocument = container.ownerDocument;
  const fragment = ownerDocument.createDocumentFragment();
  const ownership = measurePageOwnership(canvas, metrics);
  const cloneTemplate = stageRoot.cloneNode(true) as HTMLElement;
  preserveSettledTextBlockHeights(stageRoot, cloneTemplate);
  const textPages = measureTextPages(stageRoot, cloneTemplate, canvas, metrics);
  sanitizePagedClone(cloneTemplate);
  const templateCanvas = cloneTemplate.querySelector(".page-canvas");
  const visibleShapePages = templateCanvas ? measureVisibleShapePages(canvas, templateCanvas, metrics) : new Map();
  const visibleSheetPages = templateCanvas ? measureVisibleSheetPages(canvas, templateCanvas, metrics) : new Map();
  const flowPrunePlan = templateCanvas ? measureFlowPrunePlan(canvas, templateCanvas, metrics) : null;
  const ownershipByElement = new Map<Element, number>();
  templateCanvas?.querySelectorAll(OWNED_SELECTOR).forEach((element, index) => {
    ownershipByElement.set(element, ownership[index] ?? -1);
  });
  compactPagedCodeBlocks(cloneTemplate);

  // Where the canvas sits inside the staged root, after the stack's padding and
  // centring. The clone reproduces that offset, so the window has to cancel it to put
  // the page band at the window origin. Measuring it beats overriding the CSS, which
  // would make the staged layout stop being the editor's layout.
  const rootRect = stageRoot.getBoundingClientRect();
  const canvasRect = canvas.getBoundingClientRect();
  const canvasOffsetTop = canvasRect.top - rootRect.top;
  const canvasOffsetLeft = canvasRect.left - rootRect.left;

  for (let index = 0; index < metrics.pageCount; index += 1) {
    const slot = ownerDocument.createElement("div");
    slot.className = "paged-surface-page-slot";

    const page = ownerDocument.createElement("div");
    page.className = "paged-surface-page";
    page.dataset.pageNumber = String(index + 1);
    page.style.setProperty("--paged-page-width", `${metrics.pageWidthPx}px`);
    page.style.setProperty("--paged-page-height", `${metrics.pageHeightPx}px`);

    const inner = ownerDocument.createElement("div");
    inner.className = "paged-surface-page-inner";
    inner.style.setProperty("--paged-page-offset", `${index * metrics.pageStridePx + canvasOffsetTop}px`);
    inner.style.setProperty("--paged-page-inset", `${canvasOffsetLeft}px`);

    const { clone, ownedElements } = cloneVisiblePage(
      cloneTemplate,
      index,
      visibleShapePages,
      visibleSheetPages,
      ownershipByElement,
      textPages,
      flowPrunePlan,
    );
    const clonedCanvas = clone.querySelector(".page-canvas");
    if (clonedCanvas) {
      hydratePagedCodeFragment(clonedCanvas, index);
      ownedElements.forEach((owner, element) => {
        if (owner === index) return;
        for (const name of OWNED_ATTRIBUTES) element.removeAttribute(name);
      });
    }
    inner.appendChild(clone);
    page.appendChild(inner);

    const pageNumber = ownerDocument.createElement("span");
    pageNumber.className = "paged-surface-page-number";
    pageNumber.textContent = `${index + 1} / ${metrics.pageCount}`;

    slot.append(page, pageNumber);
    fragment.appendChild(slot);
  }

  container.replaceChildren(fragment);
  return metrics.pageCount;
}

/**
 * A layout fingerprint. The canvas is considered settled once this stops changing.
 *
 * It has to include block positions, not just the canvas box: overlay shapes reserve
 * space in the flow, and that resolution can still be nudging content around while the
 * canvas height stays put. Cutting on the coarser signal produced pages that were a few
 * pixels off the editor.
 */
export function readCanvasLayoutSignature(canvas: HTMLElement | null): string {
  if (!canvas) {
    return "";
  }
  const rect = canvas.getBoundingClientRect();
  const parts: (string | number)[] = [
    canvas.dataset.pageCount ?? "",
    canvas.dataset.pageHeight ?? "",
    canvas.dataset.pageStride ?? "",
    Math.round(rect.width * 100),
    Math.round(rect.height * 100),
  ];
  for (const element of Array.from(canvas.querySelectorAll(OWNED_SELECTOR))) {
    const elementRect = element.getBoundingClientRect();
    parts.push(
      Math.round((elementRect.top - rect.top) * 100),
      Math.round((elementRect.left - rect.left) * 100),
      Math.round(elementRect.height * 100),
    );
  }

  // Deferred passes that decorate rather than move things have to be waited for too. A
  // boxed run only learns which of its ends are open after its measuring pass finishes,
  // and a clone taken before that prints a frame that is open at both ends.
  parts.push(canvas.querySelectorAll(".boxed-run-measuring").length);
  for (const element of Array.from(canvas.querySelectorAll("[data-boxed-run-height-target]"))) {
    parts.push(
      element.getAttribute("data-boxed-run-connect-left") ?? "-",
      element.getAttribute("data-boxed-run-connect-right") ?? "-",
    );
  }
  return parts.join(":");
}

function readPositiveNumber(value: string | undefined): number | null {
  if (!value) {
    return null;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}
