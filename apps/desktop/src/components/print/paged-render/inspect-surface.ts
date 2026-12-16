export interface SurfaceIssue {
  code: "math" | "blank" | "blank-page" | "orphan-heading" | "clip" | "overflow" | "overlap" | "image" | "reference" | "schema";
  additionalSpacePx?: number;
  page: number | null;
  column?: number | null;
  id: string | null;
  otherId?: string;
  message?: string;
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
  }>;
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
  const decorative = "[data-paged-flow-spacer],.page-flow-page-break-marker,.paged-surface-page-number,.page-column-guides,.page-column-rule-control,.print-box-corner,[aria-hidden='true']";
  const headings = "h1,h2,h3,h4,h5,h6,[role='heading'],.print-section";
  const media = "img,svg,canvas,video,math-field,.ML__latex,.katex,table";
  const columnSelector = ".print-page-column,.print-layout-section-column,[data-layout-column-index],.page-column";
  const singleColumnSelector = ".print-box-body,.box-block-content";
  const overflowSelector = `${columnSelector},${singleColumnSelector},[data-flow-unit-id]`;
  const columnIds = new Map<Element, number>();
  let nextColumnId = 0;
  const columnKeyOf = (element: Element) => {
    let key = columnIds.get(element);
    if (key === undefined) {
      key = nextColumnId++;
      columnIds.set(element, key);
    }
    return key;
  };
  type ContentItem = {
    element: Element;
    id: string | null;
    page: number;
    groupKey: string;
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
  function readColumn(node: Element, pageKey: string) {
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
    if (!holder) return { number: null, rect: null, key: `${pageKey}:page` };
    const rect = holder.getBoundingClientRect();
    return {
      number,
      rect: rect.width > 0 && rect.height > 0 ? rect : null,
      key: `${pageKey}:c${columnKeyOf(holder)}`,
    };
  }
  for (const [index, page] of pages.entries()) {
    const sheet = page.getBoundingClientRect();
    const number = index + 1;
    const pageKey = `page:${number}`;
    const visible = (r: DOMRect) => r.width > 0 && r.height > 0 && r.bottom > sheet.top && r.top < sheet.bottom;
    const inside = (r: DOMRect, box: DOMRect) => r.left >= box.left - 1 && r.right <= box.right + 1;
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
    function addContent(node: Element, r: DOMRect, heading: boolean, id: string | null) {
      const col = readColumn(node, pageKey);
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
    for (const node of page.querySelectorAll<HTMLElement>(block)) {
      const r = node.getBoundingClientRect();
      if (!visible(r)) continue;
      const id = node.dataset.sigmaDocId!;
      const col = readColumn(node, pageKey);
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
          !node.matches(headings) && hasContent(node)) addContent(node, r, false, id);
      if (node.closest(shape) || node.querySelector(block)) continue;
      const column = node.parentElement?.closest(overflowSelector)?.getBoundingClientRect();
      if (column && !inside(r, column)) issue("overflow", id, undefined, undefined, col.number);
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
          if (visible(g) && !inside(g, r)) issue("overflow", id, undefined, undefined, col.number);
        }
      }
      for (const line of lineRects) {
        if (!visible(line)) continue;
        measured.textBottom = Math.max(measured.textBottom ?? 0, line.bottom - sheet.top);
        if (!inside(line, r)) issue("overflow", id, undefined, undefined, col.number);
        if (!inside(line, sheet) || line.top < sheet.top - 1 || line.bottom > sheet.bottom + 1) issue("clip", id, undefined, undefined, col.number);
        boxes.push({ id, r: line, column: col.number });
      }
    }
    for (const node of page.querySelectorAll<HTMLElement>(flow ? ".sigma-doc-flow-figure" : shape)) {
      const r = node.getBoundingClientRect();
      if (!visible(r)) continue;
      const id = node.dataset.overlayShapeId ?? node.dataset.sigmaDocFlowFigure ?? idOf(node) ?? node.id;
      const col = readColumn(node, pageKey);
      const columnRect = col.rect;
      if (!flow) result.shapes.push({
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
      });
      if (!isExcluded(node)) addContent(node, r, false, id);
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
        issue("blank", idOf(title), undefined, undefined, readColumn(title, pageKey).number);
      }
    }
    for (const node of page.querySelectorAll(".ML__error,.katex-error")) {
      if (visible(node.getBoundingClientRect())) issue("math", idOf(node), undefined, undefined, readColumn(node, pageKey).number);
    }
    for (const node of page.querySelectorAll("img")) {
      if (!node.naturalWidth && visible(node.getBoundingClientRect())) issue("image", idOf(node), undefined, undefined, readColumn(node, pageKey).number);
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
      if (others.some(other => other.page === heading.page && other.groupKey === heading.groupKey && other.top >= heading.bottom - 1)) continue;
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
