export interface SurfaceIssue {
  code: "math" | "blank" | "clip" | "overflow" | "overlap" | "image" | "reference" | "schema";
  additionalSpacePx?: number;
  /** Zero-based logical cell coordinates, as in update_table.cellPatches. */
  row?: number;
  col?: number;
  directions?: Array<"left" | "right" | "top" | "bottom">;
  page: number | null;
  id: string | null;
  otherId?: string;
  message?: string;
}

export interface TableTextMetrics {
  widths: number[];
  heights: number[];
}

export interface SurfaceInspection {
  issues: SurfaceIssue[];
  blocks: Array<{ id: string; page: number; left: number; width: number; textBottom?: number }>;
  shapes: Array<{ id: string; page: number; x: number; y: number; left: number; right: number; top: number; tableText?: TableTextMetrics }>;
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
    function issue(code: SurfaceIssue["code"], id: string | null, otherId?: string, additionalSpacePx?: number) {
      const key = JSON.stringify([number, code, id, otherId]);
      if (reported.has(key)) return;
      reported.add(key);
      result.issues.push({ code, id, page: number, ...(otherId ? { otherId } : {}), ...(additionalSpacePx ? { additionalSpacePx } : {}) });
    }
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
      const measured: SurfaceInspection["shapes"][number] = {
        id, page: number, x: parseFloat(node.style.left), y: parseFloat(node.style.top),
        top: r.top - sheet.top, left: r.left - sheet.left, right: r.right - sheet.left,
      };
      if (!flow) result.shapes.push(measured);
      if (!inside(r, sheet) || r.top < sheet.top - 1 || r.bottom > sheet.bottom + 1) issue("clip", id);
      // The table has two overflow:hidden layers. Its own bounds can be fully
      // on the sheet while a wide formula in the row heading is cut off.
      for (const cell of node.querySelectorAll("td")) {
        const bounds = cell.getBoundingClientRect();
        for (const formula of cell.querySelectorAll(".ML__latex,.katex,math-field")) {
          const math = formula.getBoundingClientRect();
          if (visible(math) && (!inside(math, bounds) || math.top < bounds.top - 1 || math.bottom > bounds.bottom + 1)) {
            issue("clip", id);
          }
        }
      }
      // A Japanese label can wrap into lines entirely hidden above and below a cell.
      // The paragraph box is constrained by the table, so measure its actual glyph runs.
      for (const table of node.querySelectorAll("table")) {
        const metrics: TableTextMetrics = { widths: [], heights: [] };
        const occupiedUntil: number[] = [];
        let clipped = false;
        let simple = true;
        const range = document.createRange();
        for (const [row, tr] of Array.from(table.rows).entries()) {
          let next = 0;
          for (const cell of tr.cells) {
            while (occupiedUntil[next] > row) next++;
            const col = next;
            for (let i = 0; i < cell.colSpan; i++) occupiedUntil[next++] = row + cell.rowSpan;
            if (cell.colSpan > 1 || cell.rowSpan > 1 || cell.querySelector(".ML__latex,.katex,math-field,svg")) simple = false;
            const bounds = cell.getBoundingClientRect();
            const directions = new Set<"left" | "right" | "top" | "bottom">();
            let height = 0;
            for (const paragraph of cell.querySelectorAll("p")) {
              const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
              let width = 0;
              let lineHeight = 0;
              while (walker.nextNode()) {
                const text = walker.currentNode;
                if (!text.textContent || text.parentElement?.closest(ignored + ",svg,.ML__latex,.katex,math-field")) continue;
                range.selectNodeContents(text);
                for (const rect of range.getClientRects()) {
                  if (rect.width <= 0 || rect.height <= 0) continue;
                  width += rect.width;
                  lineHeight = Math.max(lineHeight, rect.height);
                  if (rect.left < bounds.left - 1) directions.add("left");
                  if (rect.right > bounds.right + 1) directions.add("right");
                  if (rect.top < bounds.top - 1) directions.add("top");
                  if (rect.bottom > bounds.bottom + 1) directions.add("bottom");
                }
              }
              // Include the real inset (border + padding) and one pixel for fractional rounding.
              const inset = Math.max(0, bounds.width - paragraph.getBoundingClientRect().width);
              metrics.widths[col] = Math.max(metrics.widths[col] ?? 0, Math.ceil(width + inset + 1));
              height += lineHeight;
            }
            metrics.heights[row] = Math.max(metrics.heights[row] ?? 0, Math.ceil(height + 2));
            if (directions.size) {
              clipped = true;
              result.issues.push({ code: "clip", id, page: number, row, col, directions: [...directions] });
            }
          }
        }
        if (clipped && simple) measured.tableText = metrics;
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
