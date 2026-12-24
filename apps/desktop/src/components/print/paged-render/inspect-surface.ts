export interface SurfaceIssue {
  code: "math" | "blank" | "blank-page" | "orphan-heading" | "clip" | "overflow" | "overlap" | "image" | "reference" | "schema";
  additionalSpacePx?: number;
  /** Zero-based logical cell coordinates, as in update_table.cellPatches. */
  row?: number;
  col?: number;
  directions?: Array<"left" | "right" | "top" | "bottom">;
  page: number | null;
  column?: number | null;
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
  blocks: Array<{
    id: string;
    page: number;
    left: number;
    width: number;
    top?: number;
    bottom?: number;
    height?: number;
    column?: number | null;
    columnWidth?: number | null;
    availableHeight?: number | null;
    remainingHeight?: number | null;
    textBottom?: number;
  }>;
  shapes: Array<{
    id: string;
    page: number;
    x: number;
    y: number;
    left: number;
    right: number;
    top: number;
    bottom?: number;
    width?: number;
    height?: number;
    column?: number | null;
    columnWidth?: number | null;
    availableHeight?: number | null;
    remainingHeight?: number | null;
    tableText?: TableTextMetrics;
  }>;
}

/** Read the actual page windows after settlement. This function also runs in an isolated print
 * page via CDP, so keep helpers local and do not depend on the caller's JS environment. */
export function inspectSurface(surface: Element, reserved: string[], graphs: SurfaceGraph[] = []): SurfaceInspection {
  const graphById = new Map(graphs.map(graph => [graph.id, graph]));
  const result: SurfaceInspection = { issues: [], blocks: [], shapes: [] };
  const slots = new Set(reserved);
  const reported = new Set<string>();
  const flow = surface.matches(".sigma-viewer--flow");
  const pages = flow ? [surface] : Array.from(surface.querySelectorAll(".paged-surface-pages > .paged-surface-page-slot > .paged-surface-page"));
  const block = "[data-sigma-doc-id]";
  const shape = ".overlay-shape[data-overlay-shape-id]:not(.overlay-shape-hit-target)";
  const ignored = "[data-sigma-math-source],.ML__sr-only,.ML__mathml,.katex-mathml,annotation,script,style";
  const decorative = "[data-paged-flow-spacer],.page-flow-page-break-marker,.paged-surface-page-number,.page-column-guides,.page-column-rule-control,.print-box-corner,[aria-hidden='true']";
  const headings = "h1,h2,h3,h4,h5,h6,[role='heading'],.print-section";
  const media = "img,svg,canvas,video,math-field,.ML__latex,.katex,table";
  const columnSelector = ".print-layout-section-column,[data-layout-column-index],.page-column";
  const singleColumnSelector = ".print-box-body,.box-block-content";
  const overflowSelector = `${columnSelector},${singleColumnSelector},[data-flow-unit-id]`;
  type ContentItem = {
    element: Element;
    id: string | null;
    page: number;
    // Within a page: an explicit holder, a page lane index, or uncolumned content.
    groupKey: Element | number | null;
    column: number | null;
    columnRect: DOMRect | null;
    left: number;
    right: number;
    top: number;
    bottom: number;
    heading: boolean;
  };
  const content: ContentItem[] = [];
  function recordIssue(page: number, code: SurfaceIssue["code"], id: string | null, otherId?: string, additionalSpacePx?: number, column?: number | null) {
    const key = JSON.stringify([page, code, id, otherId]);
    if (reported.has(key)) return;
    reported.add(key);
    result.issues.push({
      code,
      id,
      page,
      ...(column != null ? { column } : {}),
      ...(otherId ? { otherId } : {}),
      ...(additionalSpacePx ? { additionalSpacePx } : {}),
    });
  }
  // A page-wide column layout translates units or individual paragraphs inside one
  // flow, unlike a layoutSection with an element per column. Measure the settled
  // boxes against the renderer's own lanes (including zoom), not DOM sibling order.
  function pageColumnRects(page: Element, sheet: DOMRect): DOMRect[] {
    const columns = !flow && page.querySelector(".page-flow.page-columns");
    if (!columns) return [];
    const style = getComputedStyle(columns);
    const metric = (name: string) => parseFloat(style.getPropertyValue(`--page-${name}`));
    const count = metric("column-count");
    const scaleX = sheet.width / metric("width");
    const scaleY = sheet.height / metric("height");
    const left = sheet.left + metric("margin-left") * scaleX;
    const top = sheet.top + metric("margin-top") * scaleY;
    const height = sheet.bottom - metric("margin-bottom") * scaleY - top;
    const width = metric("column-width") * scaleX;
    const gap = metric("column-gap") * scaleX;
    if (!Number.isInteger(count) || count < 2 || count > 4 ||
        ![left, top, width, height, gap].every(Number.isFinite) || width <= 0 || height <= 0 || gap < 0) return [];
    return Array.from({ length: count }, (_, i) => new DOMRect(left + i * (width + gap), top, width, height));
  }
  function explicitColumn(node: Element) {
    let holder = node.parentElement?.closest<HTMLElement>(columnSelector) ?? null;
    let number: number | null = null;
    if (holder) {
      const attr = holder.getAttribute("data-layout-column-index");
      if (attr !== null) {
        const parsed = Number(attr);
        if (Number.isInteger(parsed) && parsed >= 0) number = parsed + 1;
      } else if (holder.parentElement) {
        const siblings = Array.from(holder.parentElement.children).filter(child => child.matches(columnSelector));
        const index = siblings.indexOf(holder);
        if (index >= 0) number = index + 1;
      } else {
        number = 1;
      }
    } else {
      holder = node.parentElement?.closest<HTMLElement>(singleColumnSelector) ?? null;
      if (holder) number = 1;
    }
    if (!holder) return null;
    const rect = holder.getBoundingClientRect();
    return {
      number,
      rect: rect.width > 0 && rect.height > 0 ? rect : null,
      key: holder,
    };
  }
  // A block that goes on in the next column or page is drawn whole in both places, and a clip leaves only the
  // lines that belong there (`visibleBlockClientRect`). The others are not on the paper, wherever they lie.
  function shownLines(node: Element) {
    const next = ".editor-box-fragment-viewport";
    const clip = node.closest<HTMLElement>(`.text-flow-box-fragment-source,${next}`);
    if (!clip) return () => true;
    const r = clip.getBoundingClientRect();
    const height = parseFloat(clip.style.getPropertyValue("--text-flow-box-fragment-visible-height")) * r.height / clip.offsetHeight;
    const bottom = Number.isFinite(height) ? r.top + height : r.bottom;
    // The first part is open at the top: a box's title may stand above its frame.
    const top = clip.matches(next) ? r.top : -Infinity;
    // Ink can reach a little past its own line, so a line belongs where most of it is.
    return (line: DOMRect) => Math.min(line.bottom, bottom) - Math.max(line.top, top) >= Math.min(line.height, bottom - top) / 2;
  }
  for (const [index, page] of pages.entries()) {
    const sheet = page.getBoundingClientRect();
    const number = index + 1;
    const visible = (r: DOMRect) => r.width > 0 && r.height > 0 && r.bottom > sheet.top && r.top < sheet.bottom;
    const inside = (r: DOMRect, box: DOMRect, movedBy = 0) => r.left - movedBy >= box.left - 1 && r.right - movedBy <= box.right + 1;
    const pageColumns = pageColumnRects(page, sheet);
    // An automatic break moves a block, with all it holds, to another lane of the page, but not the run or section
    // column it came from. How far it went: less that, the block still has to fit the place it came from.
    function movedOutOf(container: Element, node: Element) {
      if (!container.contains(node.closest("[data-flow-dx]"))) return 0;
      const [to, from] = [node, container].map(part => pageColumns.find(lane => inside(part.getBoundingClientRect(), lane)));
      return to && from ? to.left - from.left : 0;
    }
    function readColumn(node: Element, r = node.getBoundingClientRect()) {
      const explicit = explicitColumn(node);
      if (explicit) return explicit;
      if (pageColumns.length && !node.closest('[data-flow-span="full"]') &&
          (node.closest(".page-flow.page-columns") || node.closest(shape))) {
        const i = pageColumns.findIndex(rect => inside(r, rect) && r.bottom > rect.top && r.top < rect.bottom);
        if (i >= 0) return { number: i + 1, rect: pageColumns[i], key: i };
      }
      return { number: null, rect: null, key: null };
    }
    const isExcluded = (node: Element) => !!node.closest(`${decorative},${ignored}`);
    function hasText(node: Element) {
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const text = walker.currentNode;
        if (!(text.textContent ?? "").replace(/[\s\u200B\uFEFF]/gu, "")) continue;
        const parent = text.parentElement;
        if (!parent || parent.closest(ignored) || parent.closest(decorative) || parent.closest("svg,.ML__latex,.katex,math-field")) continue;
        if (visible(parent.getBoundingClientRect())) return true;
      }
      return false;
    }
    function hasMedia(node: Element) {
      if (node.matches(media) && !isExcluded(node) && visible(node.getBoundingClientRect())) return true;
      for (const candidate of node.querySelectorAll(media)) {
        if (isExcluded(candidate)) continue;
        if (visible(candidate.getBoundingClientRect())) return true;
      }
      return false;
    }
    function hasContent(node: Element) {
      return !isExcluded(node) && (hasMedia(node) || hasText(node));
    }
    function addContent(node: Element, r: DOMRect, heading: boolean, id: string | null, col = readColumn(node, r)) {
      content.push({
        element: node,
        id,
        page: number,
        groupKey: col.key,
        column: col.number,
        columnRect: col.rect,
        left: r.left - sheet.left,
        right: r.right - sheet.left,
        top: r.top - sheet.top,
        bottom: r.bottom - sheet.top,
        heading,
      });
    }
    function issue(code: SurfaceIssue["code"], id: string | null, otherId?: string, additionalSpacePx?: number, column?: number | null) {
      recordIssue(number, code, id, otherId, additionalSpacePx, column);
    }
    type Box = { id: string; r: DOMRect; drawing?: boolean; column?: number | null };
    const boxes: Box[] = [];
    const idOf = (node: Element) => node.closest<HTMLElement>(shape)?.dataset.overlayShapeId ?? node.closest<HTMLElement>(block)?.dataset.sigmaDocId ?? null;
    const blockNodes = new Map<string, HTMLElement>();
    const shapeNodes = new Map<string, HTMLElement>();
    for (const node of page.querySelectorAll<HTMLElement>(shape)) shapeNodes.set(node.dataset.overlayShapeId!, node);
    // A graph's CSS rectangle is the plot, not its ink. Axis titles are sibling text
    // shapes; tick marks are SVG text or foreignObjects (including signs and fractions).
    // Read both after settlement; never substitute the expanded left/top for style.left/top.
    function paintedBounds(node: HTMLElement): DOMRect {
      const plot = node.getBoundingClientRect();
      if (!node.matches(".overlay-shape-graph2dShape") || !visible(plot)) return plot;
      const id = node.dataset.overlayShapeId!;
      const graph = graphById.get(id);
      let { left, top, right, bottom } = plot;
      const include = (part: Element) => {
        const r = part.getBoundingClientRect();
        if (!r.width || !r.height) return;
        left = Math.min(left, r.left);
        right = Math.max(right, r.right);
        top = Math.min(top, r.top);
        bottom = Math.max(bottom, r.bottom);
      };
      for (const tick of node.querySelectorAll(".graph2d-tex-label,.graph2d-ticks text,.graph2d-ticks .ML__latex,.graph2d-ticks .katex")) include(tick);
      for (const labelId of graph?.labels ?? []) {
        const label = shapeNodes.get(labelId);
        if (!label) continue;
        include(label);
        for (const math of label.querySelectorAll(".ML__latex,.katex,math-field")) include(math);
      }
      const painted = new DOMRect(left, top, right - left, bottom - top);
      // Only a block anchor associates a graph with a frame/column. A page-anchored
      // graph can intentionally straddle columns and is checked against the sheet.
      const caption = graph?.blockId ? blockNodes.get(graph.blockId) : undefined;
      if (caption) {
        const column = caption.closest(".print-layout-section-column,.print-box-body,[data-layout-column-index]");
        const area = caption.closest(".problem-area-flow-unit.with-frame,.print-problem-area.with-frame");
        // A split frame has one open-ended border per segment, not one around
        // the whole section. Use the piece containing this anchor on this page.
        const at = caption.getBoundingClientRect();
        const frame = area?.classList.contains("frame-split")
          ? Array.from(area.querySelectorAll(":scope > .with-frame")).find(piece => {
              const edge = piece.getBoundingClientRect();
              return at.left >= edge.left - 1 && at.left < edge.right && at.top >= edge.top - 1 && at.top < edge.bottom;
            })
          : area;
        if (column && !inside(painted, column.getBoundingClientRect(), movedOutOf(column, caption))) issue("overflow", id, graph?.blockId);
        if (frame) {
          const edge = frame.getBoundingClientRect();
          if (!inside(painted, edge) || (frame.classList.contains("first-frame-area") && top < edge.top - 1) ||
              (frame.classList.contains("last-frame-area") && bottom > edge.bottom + 1)) issue("overflow", id, graph?.blockId);
        }
      }
      return painted;
    }
    for (const node of page.querySelectorAll<HTMLElement>(block)) {
      const r = node.getBoundingClientRect();
      if (!visible(r)) continue;
      const id = node.dataset.sigmaDocId!;
      blockNodes.set(id, node);
      const col = readColumn(node, r);
      const columnRect = col.rect;
      const measured: SurfaceInspection["blocks"][number] = {
        id,
        page: number,
        left: r.left - sheet.left,
        width: r.width,
        top: r.top - sheet.top,
        bottom: r.bottom - sheet.top,
        height: r.height,
        column: col.number,
        columnWidth: columnRect ? columnRect.width : null,
        availableHeight: columnRect ? columnRect.height : null,
        remainingHeight: columnRect ? columnRect.bottom - r.bottom : null,
      };
      result.blocks.push(measured);
      if (node.matches("p") && !slots.has(id) && !(node.textContent ?? "").replace(/[\s\u200B\uFEFF]/gu, "") &&
          !node.querySelector("img,svg,math-field,.ML__latex,figure")) issue("blank", id, undefined, undefined, col.number);
      if (!node.querySelector(block) && !node.querySelector(`${columnSelector},${singleColumnSelector}`) &&
          !node.matches(headings) && hasContent(node)) addContent(node, r, false, id, col);
      if (node.closest(shape) || node.querySelector(block)) continue;
      const container = node.parentElement?.closest(overflowSelector);
      if (container && !inside(r, container.getBoundingClientRect(), movedOutOf(container, node))) issue("overflow", id, undefined, undefined, col.number);
      const shown = shownLines(node);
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
        const formula = math.getBoundingClientRect();
        if (!shown(formula)) continue;
        lineRects.push(formula);
        for (const glyph of math.querySelectorAll("span")) {
          if (glyph.closest(ignored)) continue;
          const g = glyph.getBoundingClientRect();
          if (visible(g) && !inside(g, r)) issue("overflow", id, undefined, undefined, col.number);
        }
      }
      for (const line of lineRects) {
        if (!visible(line) || !shown(line)) continue;
        measured.textBottom = Math.max(measured.textBottom ?? 0, line.bottom - sheet.top);
        if (!inside(line, r)) issue("overflow", id, undefined, undefined, col.number);
        if (!inside(line, sheet) || line.top < sheet.top - 1 || line.bottom > sheet.bottom + 1) issue("clip", id, undefined, undefined, col.number);
        boxes.push({ id, r: line, column: col.number });
      }
    }
    for (const node of page.querySelectorAll<HTMLElement>(flow ? ".sigma-doc-flow-figure" : shape)) {
      const r = paintedBounds(node);
      if (!visible(r)) continue;
      const id = node.dataset.overlayShapeId ?? node.dataset.sigmaDocFlowFigure ?? idOf(node) ?? node.id;
      const col = readColumn(node, r);
      const columnRect = col.rect;
      const measured: SurfaceInspection["shapes"][number] = {
        id,
        page: number,
        x: parseFloat(node.style.left),
        y: parseFloat(node.style.top),
        top: r.top - sheet.top,
        left: r.left - sheet.left,
        right: r.right - sheet.left,
        bottom: r.bottom - sheet.top,
        width: r.width,
        height: r.height,
        column: col.number,
        columnWidth: columnRect ? columnRect.width : null,
        availableHeight: columnRect ? columnRect.height : null,
        remainingHeight: columnRect ? columnRect.bottom - r.bottom : null,
      };
      if (!flow) result.shapes.push(measured);
      if (!isExcluded(node)) addContent(node, r, false, id, col);
      if (!inside(r, sheet) || r.top < sheet.top - 1 || r.bottom > sheet.bottom + 1) issue("clip", id, undefined, undefined, col.number);
      // The table has two overflow:hidden layers. Its own bounds can be fully
      // on the sheet while a wide formula in the row heading is cut off.
      for (const cell of node.querySelectorAll("td")) {
        const bounds = cell.getBoundingClientRect();
        for (const formula of cell.querySelectorAll(".ML__latex,.katex,math-field")) {
          const math = formula.getBoundingClientRect();
          if (visible(math) && (!inside(math, bounds) || math.top < bounds.top - 1 || math.bottom > bounds.bottom + 1)) {
            issue("clip", id, undefined, undefined, col.number);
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
            const cellCol = next;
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
              metrics.widths[cellCol] = Math.max(metrics.widths[cellCol] ?? 0, Math.ceil(width + inset + 1));
              height += lineHeight;
            }
            metrics.heights[row] = Math.max(metrics.heights[row] ?? 0, Math.ceil(height + 2));
            if (directions.size) {
              clipped = true;
              result.issues.push({ code: "clip", id, page: number, row, col: cellCol, directions: [...directions] });
            }
          }
        }
        if (clipped && simple) measured.tableText = metrics;
      }
      if (flow && node.parentElement && !inside(r, node.parentElement.getBoundingClientRect())) issue("overflow", id, undefined, undefined, col.number);
      if (flow || node.matches(".overlay-shape-image,.overlay-shape-graph2dShape,.overlay-shape-graph3dShape,.overlay-shape-tableShape,.overlay-shape-text")) {
        boxes.push({ id, r, drawing: true, column: col.number });
      }
    }
    for (const node of page.querySelectorAll<HTMLElement>(headings)) {
      if (isExcluded(node) || node.closest(shape)) continue;
      const r = node.getBoundingClientRect();
      if (!visible(r) || !hasContent(node)) continue;
      addContent(node, r, true, idOf(node) ?? (node.id || null));
    }
    for (const title of page.querySelectorAll(".sigma-doc-box-title[data-placeholder]")) {
      if (!title.textContent?.trim() && visible(title.getBoundingClientRect()) &&
          getComputedStyle(title, "::before").content.includes(title.getAttribute("data-placeholder")!)) {
        issue("blank", idOf(title), undefined, undefined, readColumn(title).number);
      }
    }
    for (const node of page.querySelectorAll(".ML__error,.katex-error")) {
      if (visible(node.getBoundingClientRect())) issue("math", idOf(node), undefined, undefined, readColumn(node).number);
    }
    for (const node of page.querySelectorAll("img")) {
      if (!node.naturalWidth && visible(node.getBoundingClientRect())) issue("image", idOf(node), undefined, undefined, readColumn(node).number);
    }
    if (!flow && !content.some(item => item.page === number) && !hasContent(page)) issue("blank-page", null);
    boxes.sort((a, b) => a.r.top - b.r.top);
    for (const [i, a] of boxes.entries()) {
      for (let j = i + 1; j < boxes.length; j++) {
        const b = boxes[j];
        if (b.r.top >= a.r.bottom - 2) break;
        if (a.id === b.id || Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left) <= 2) continue;
        const additionalSpacePx = a.drawing && !b.drawing ? Math.ceil(a.r.bottom - b.r.top) : undefined;
        const column = a.column != null && a.column === b.column ? a.column : undefined;
        issue("overlap", a.id, b.id, additionalSpacePx, column);
      }
    }
  }
  if (!flow) {
    for (const heading of content.filter(item => item.heading)) {
      const others = content.filter(other =>
        other !== heading && !other.element.contains(heading.element) && !heading.element.contains(other.element)
      );
      if (others.some(other => {
        if (other.page !== heading.page || other.top < heading.bottom - 1) return false;
        if (other.groupKey === heading.groupKey) return true;
        // A full-width heading can introduce columns; a column can also end in a
        // full-width explanation. Both continue below, not in a different lane.
        const spans = (heading.groupKey === null && typeof other.groupKey === "number") ||
          (other.groupKey === null && typeof heading.groupKey === "number");
        return spans && Math.min(heading.right, other.right) > Math.max(heading.left, other.left) + 1;
      })) continue;
      const later = others.some(other => {
        if (other.page > heading.page) return true;
        if (other.page < heading.page) return false;
        if (heading.groupKey === other.groupKey) return other.top >= heading.bottom - 1;
        if (heading.columnRect && other.columnRect) {
          if (other.columnRect.top >= heading.columnRect.bottom - 1) return true;
          return other.columnRect.left > heading.columnRect.left + 1 &&
            other.columnRect.top < heading.columnRect.bottom - 1 &&
            other.columnRect.bottom > heading.columnRect.top + 1;
        }
        if (other.top >= heading.bottom - 1) return true;
        if (heading.columnRect) return other.left >= heading.columnRect.right - 1 && other.top >= heading.columnRect.top - 1;
        if (other.columnRect) return other.columnRect.left >= heading.right - 1 && other.columnRect.top >= heading.top - 1;
        return other.left >= heading.right + 1 && other.top >= heading.top - 1;
      });
      if (later) recordIssue(heading.page, "orphan-heading", heading.id, undefined, undefined, heading.column);
    }
  }
  return result;
}

/** Only stable ids cross into the isolated print page. */
export interface SurfaceGraph {
  id: string;
  blockId?: string;
  labels: string[];
}
