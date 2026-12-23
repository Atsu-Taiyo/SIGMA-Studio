import { pickShapeAtPoint, type ShapePickOptions } from "@/features/drawing";
import { hasRenderedGraphInk } from "./graph-ink-hit-test";
import type { OverlayPoint, OverlayShape } from "./types";

/** Measure text runs, excluding trailing space and the rest of an editable paragraph's box. */
function hitsText(root: Element, point: OverlayPoint): boolean {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.nodeValue ?? "";
    for (const match of text.matchAll(/\S+/gu)) {
      range.setStart(node, match.index);
      range.setEnd(node, match.index + match[0].length);
      for (const rect of range.getClientRects()) {
        if (point.x >= rect.left && point.x <= rect.right && point.y >= rect.top - rect.height * 0.2 && point.y <= rect.bottom + rect.height * 0.2) return true;
      }
    }
  }
  return false;
}

// The preview has pointer-events: none, so its native target already identifies the body.
// While editing shapes the overlay captures the event and we must look underneath it.
export function overBodyText(point: OverlayPoint, target?: Element | null): boolean {
  for (const element of target ? [target] : document.elementsFromPoint(point.x, point.y)) {
    if (element.closest(".overlay-canvas-bleed-surface, .page-overlay-preview")) continue;
    if (element.matches("input, textarea")) return true;
    if (!element.closest("[contenteditable=true]")) continue;
    if (element.closest(".math-preview-inline, .katex, img")) return true;
    const paragraph = element.closest("p, li, h1, h2, h3, [data-sigma-doc-id]");
    return !!paragraph && hitsText(paragraph, point);
  }
  return false;
}

/** With every tool of a note but the one for text, a press belongs to the tool. The page takes no figure then, and marks none. */
export function toolTakesPress(surface: Element): boolean {
  const tool = surface.closest("[data-notebook-tool]")?.getAttribute("data-notebook-tool");
  return !!tool && tool !== "text";
}

export function pickOnSurface(
  root: Element | null, shapes: readonly OverlayShape[], point: OverlayPoint, client: OverlayPoint,
  options: ShapePickOptions,
) {
  return pickShapeAtPoint(shapes, point, {
    ...options,
    hasContent: shape => {
      if (shape.type === "graph2dShape") return hasRenderedGraphInk(root, shape.id, client);
      const host = root?.querySelector(`[data-overlay-shape-id="${CSS.escape(shape.id)}"]`);
      return !!host && hitsText(host, client);
    },
  });
}

/** Hover is transient. Avoid rerendering the page and its shapes on every pointer move. */
export function createShapeHover() {
  let previous: Element | null = null;
  let cursor: Element | null = null;
  return (root?: Element, shape?: OverlayShape, target?: EventTarget | null) => {
    const next = shape && root
      ? previous?.getAttribute("data-overlay-shape-id") === shape.id && root.contains(previous)
        ? previous : root.querySelector(`[data-overlay-shape-id="${CSS.escape(shape.id)}"]`)
      : null;
    const nextCursor = next && target instanceof Element ? target : null;
    if (cursor !== nextCursor) {
      cursor?.removeAttribute("data-shape-cursor");
      nextCursor?.setAttribute("data-shape-cursor", "");
      cursor = nextCursor;
    }
    if (previous !== next) {
      previous?.removeAttribute("data-shape-hover");
      next?.setAttribute("data-shape-hover", "");
      previous = next;
    }
  };
}
