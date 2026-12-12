export interface SurfaceIssue {
  code: "math" | "blank" | "clip" | "overflow" | "overlap" | "image" | "reference" | "schema";
  page: number | null;
  id: string | null;
  otherId?: string;
  message?: string;
}

export interface SurfaceInspection {
  issues: SurfaceIssue[];
  blocks: Array<{ id: string; page: number; width: number }>;
  shapes: Array<{ id: string; page: number; x: number; y: number }>;
}

/** Read the actual page windows after settlement. This function also runs in an isolated print
 * page via CDP, so keep helpers local and do not depend on the caller's JS environment. */
export function inspectSurface(surface: Element, reserved: string[]): SurfaceInspection {
  const result: SurfaceInspection = { issues: [], blocks: [], shapes: [] };
  const slots = new Set(reserved);
  const reported = new Set<string>();
  const flow = surface.matches(".sigma-viewer--flow");
  const pages = flow ? [surface] : Array.from(surface.querySelectorAll(".paged-surface-pages > .paged-surface-page-slot > .paged-surface-page"));
  const block = "[data-sigma-doc-id]";
  const shape = ".overlay-shape[data-overlay-shape-id]:not(.overlay-shape-hit-target)";
  const ignored = "[data-sigma-math-source],.ML__sr-only,.ML__mathml,.katex-mathml,annotation,script,style";
  for (const [index, page] of pages.entries()) {
    const sheet = page.getBoundingClientRect();
    const number = index + 1;
    const visible = (r: DOMRect) => r.width > 0 && r.height > 0 && r.bottom > sheet.top && r.top < sheet.bottom;
    const inside = (r: DOMRect, box: DOMRect) => r.left >= box.left - 1 && r.right <= box.right + 1;
    function issue(code: SurfaceIssue["code"], id: string | null, otherId?: string) {
      const key = JSON.stringify([number, code, id, otherId]);
      if (reported.has(key)) return;
      reported.add(key);
      result.issues.push({ code, id, page: number, ...(otherId ? { otherId } : {}) });
    }
    type Box = { id: string; r: DOMRect };
    const boxes: Box[] = [];
    const idOf = (node: Element) => node.closest<HTMLElement>(shape)?.dataset.overlayShapeId ?? node.closest<HTMLElement>(block)?.dataset.sigmaDocId ?? null;
    for (const node of page.querySelectorAll<HTMLElement>(block)) {
      const r = node.getBoundingClientRect();
      if (!visible(r)) continue;
      const id = node.dataset.sigmaDocId!;
      result.blocks.push({ id, page: number, width: r.width });
      if (node.matches("p") && !slots.has(id) && !(node.textContent ?? "").replace(/[\s\u200B\uFEFF]/gu, "") &&
          !node.querySelector("img,svg,math-field,.ML__latex,figure")) issue("blank", id);
      if (node.closest(shape) || node.querySelector(block)) continue;
      const column = node.parentElement?.closest(".print-layout-section-column,.print-box-body,[data-layout-column-index],.box-block-content,[data-flow-unit-id]")?.getBoundingClientRect();
      if (column && !inside(r, column)) issue("overflow", id);
      const lineRects: DOMRect[] = [];
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      while (walker.nextNode()) {
        const text = walker.currentNode;
        if (!text.textContent?.trim() || text.parentElement?.closest(ignored + ",svg,.ML__latex,.katex,math-field")) continue;
        range.selectNodeContents(text);
        lineRects.push(...range.getClientRects());
      }
      for (const math of node.querySelectorAll(".ML__latex,.katex,math-field")) {
        if (math.parentElement?.closest(".ML__latex,.katex,math-field")) continue;
        lineRects.push(math.getBoundingClientRect());
        for (const glyph of math.querySelectorAll("span")) {
          if (glyph.closest(ignored)) continue;
          const g = glyph.getBoundingClientRect();
          if (visible(g) && !inside(g, r)) issue("overflow", id);
        }
      }
      for (const line of lineRects) {
        if (!visible(line)) continue;
        if (!inside(line, r)) issue("overflow", id);
        if (!inside(line, sheet) || line.top < sheet.top - 1 || line.bottom > sheet.bottom + 1) issue("clip", id);
        boxes.push({ id, r: line });
      }
    }
    for (const node of page.querySelectorAll<HTMLElement>(flow ? ".sigma-doc-flow-figure" : shape)) {
      const r = node.getBoundingClientRect();
      if (!visible(r)) continue;
      const id = node.dataset.overlayShapeId ?? node.dataset.sigmaDocFlowFigure ?? idOf(node) ?? node.id;
      if (!flow) result.shapes.push({ id, page: number, x: parseFloat(node.style.left), y: parseFloat(node.style.top) });
      if (!inside(r, sheet) || r.top < sheet.top - 1 || r.bottom > sheet.bottom + 1) issue("clip", id);
      if (flow && node.parentElement && !inside(r, node.parentElement.getBoundingClientRect())) issue("overflow", id);
      if (flow || node.matches(".overlay-shape-image,.overlay-shape-graph2dShape,.overlay-shape-graph3dShape,.overlay-shape-tableShape,.overlay-shape-text")) {
        boxes.push({ id, r });
      }
    }
    for (const node of page.querySelectorAll(".ML__error,.katex-error")) {
      if (visible(node.getBoundingClientRect())) issue("math", idOf(node));
    }
    for (const node of page.querySelectorAll("img")) {
      if (!node.naturalWidth && visible(node.getBoundingClientRect())) issue("image", idOf(node));
    }
    boxes.sort((a, b) => a.r.top - b.r.top);
    for (const [i, a] of boxes.entries()) {
      for (let j = i + 1; j < boxes.length; j++) {
        const b = boxes[j];
        if (b.r.top >= a.r.bottom - 2) break;
        if (a.id === b.id || Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left) <= 2) continue;
        issue("overlap", a.id, b.id);
      }
    }
  }
  return result;
}
