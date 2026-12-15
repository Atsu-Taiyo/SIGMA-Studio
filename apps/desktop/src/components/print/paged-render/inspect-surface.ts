export interface SurfaceIssue {
  code: "math" | "blank" | "clip" | "overflow" | "overlap" | "image" | "reference" | "schema";
  additionalSpacePx?: number;
  page: number | null;
  id: string | null;
  otherId?: string;
  message?: string;
  /** A table cell whose content is cut off, counted from 0 in the table's rows and cells as drawn. */
  cell?: { row: number; column: number };
  /** The edges of the cell or frame the content crosses. */
  directions?: Array<"top" | "right" | "bottom" | "left">;
}

export interface SurfaceInspection {
  issues: SurfaceIssue[];
  blocks: Array<{ id: string; page: number; left: number; width: number; textBottom?: number }>;
  shapes: Array<{ id: string; page: number; x: number; y: number; left: number; right: number; top: number }>;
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
    function issue(code: SurfaceIssue["code"], id: string | null, otherId?: string, additionalSpacePx?: number,
      where?: Pick<SurfaceIssue, "cell" | "directions">) {
      const key = JSON.stringify([number, code, id, otherId, where?.cell]);
      if (reported.has(key)) return;
      reported.add(key);
      result.issues.push({ code, id, page: number, ...(otherId ? { otherId } : {}), ...(additionalSpacePx ? { additionalSpacePx } : {}), ...where });
    }
    // Which edges of `box` the rectangle `r` crosses, if any.
    const crossed = (r: DOMRect, box: DOMRect) => {
      const edges: NonNullable<SurfaceIssue["directions"]> = [];
      if (r.top < box.top - 1) edges.push("top");
      if (r.right > box.right + 1) edges.push("right");
      if (r.bottom > box.bottom + 1) edges.push("bottom");
      if (r.left < box.left - 1) edges.push("left");
      return edges;
    };
    type Box = { id: string; r: DOMRect; drawing?: boolean };
    const boxes: Box[] = [];
    const idOf = (node: Element) => node.closest<HTMLElement>(shape)?.dataset.overlayShapeId ?? node.closest<HTMLElement>(block)?.dataset.sigmaDocId ?? null;
    for (const node of page.querySelectorAll<HTMLElement>(block)) {
      const r = node.getBoundingClientRect();
      if (!visible(r)) continue;
      const id = node.dataset.sigmaDocId!;
      const measured: SurfaceInspection["blocks"][number] = { id, page: number, left: r.left - sheet.left, width: r.width };
      result.blocks.push(measured);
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
        measured.textBottom = Math.max(measured.textBottom ?? 0, line.bottom - sheet.top);
        if (!inside(line, r)) issue("overflow", id);
        if (!inside(line, sheet) || line.top < sheet.top - 1 || line.bottom > sheet.bottom + 1) issue("clip", id);
        boxes.push({ id, r: line });
      }
    }
    for (const node of page.querySelectorAll<HTMLElement>(flow ? ".sigma-doc-flow-figure" : shape)) {
      const r = node.getBoundingClientRect();
      if (!visible(r)) continue;
      const id = node.dataset.overlayShapeId ?? node.dataset.sigmaDocFlowFigure ?? idOf(node) ?? node.id;
      if (!flow) result.shapes.push({
        id, page: number, x: parseFloat(node.style.left), y: parseFloat(node.style.top),
        top: r.top - sheet.top, left: r.left - sheet.left, right: r.right - sheet.left,
      });
      if (!inside(r, sheet) || r.top < sheet.top - 1 || r.bottom > sheet.bottom + 1) issue("clip", id);
      // The table has two overflow:hidden layers. Its own bounds can be fully
      // on the sheet while a wide formula or a wrapped row heading in a cell is cut off.
      for (const cell of node.querySelectorAll("td")) {
        const bounds = cell.getBoundingClientRect();
        const ink: DOMRect[] = [];
        for (const formula of cell.querySelectorAll(".ML__latex,.katex,math-field")) {
          if (!formula.parentElement?.closest(".ML__latex,.katex,math-field")) ink.push(formula.getBoundingClientRect());
        }
        const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
        const range = document.createRange();
        while (walker.nextNode()) {
          const text = walker.currentNode;
          if (!text.textContent?.trim() || text.parentElement?.closest(ignored + ",svg,.ML__latex,.katex,math-field")) continue;
          range.selectNodeContents(text);
          ink.push(...range.getClientRects());
        }
        const directions = [...new Set(ink.filter(visible).flatMap(r => crossed(r, bounds)))];
        if (directions.length) {
          const row = cell.parentElement as HTMLTableRowElement | null;
          issue("clip", id, undefined, undefined, { cell: { row: row?.rowIndex ?? 0, column: cell.cellIndex }, directions });
        }
      }
      if (flow && node.parentElement && !inside(r, node.parentElement.getBoundingClientRect())) issue("overflow", id);
      if (flow || node.matches(".overlay-shape-image,.overlay-shape-graph2dShape,.overlay-shape-graph3dShape,.overlay-shape-tableShape,.overlay-shape-text")) {
        boxes.push({ id, r, drawing: true });
      }
    }
    for (const title of page.querySelectorAll(".sigma-doc-box-title[data-placeholder]")) {
      if (!title.textContent?.trim() && visible(title.getBoundingClientRect()) &&
          getComputedStyle(title, "::before").content.includes(title.getAttribute("data-placeholder")!)) {
        issue("blank", idOf(title));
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
        issue("overlap", a.id, b.id, a.drawing && !b.drawing ? Math.ceil(a.r.bottom - b.r.top) : undefined);
      }
    }
  }
  return result;
}
