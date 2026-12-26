import type { Page } from "@playwright/test";

/** Baseline of each paragraph in page-local px, read like `electron/plugins/document-measurement.ts`. */
export async function measureEditorRows(page: Page, ids: string[]) {
  return page.evaluate((requested) => {
    const canvas = document.querySelector<HTMLElement>(".editor-canvas .page-canvas")!;
    const origin = canvas.getBoundingClientRect();
    const zoom = Number(getComputedStyle(canvas).getPropertyValue("--editor-zoom")) || 1;
    const stride = Number(canvas.dataset.pageStride);
    const sheet = canvas.querySelector(".a4-page-sheet")?.getBoundingClientRect();
    const sheetLeft = sheet ? (sheet.left - origin.left) / zoom : 0;
    const context = document.createElement("canvas").getContext("2d")!;
    const found = new Map<string, HTMLElement>();
    for (const paragraph of canvas.querySelectorAll<HTMLElement>(".page-flow p[data-sigma-doc-id]")) {
      const id = paragraph.getAttribute("data-sigma-doc-id")!;
      if (!found.has(id)) found.set(id, paragraph);
    }
    return requested.map((id) => {
      const paragraph = found.get(id);
      if (!paragraph) return { id, missing: true };
      const rect = paragraph.getBoundingClientRect();
      let baseline: number | undefined;
      let firstChar: string | undefined;
      let x: number | undefined;
      const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.textContent?.trim() || node.parentElement?.closest(".inline-math-node")) continue;
        const font = getComputedStyle(node.parentElement!);
        context.font = `${font.fontStyle} ${font.fontWeight} ${font.fontSize} ${font.fontFamily}`;
        const first = [...node.textContent][0];
        const range = document.createRange();
        range.setStart(node, 0);
        range.setEnd(node, first.length);
        const r = range.getBoundingClientRect();
        baseline = (r.top - origin.top) / zoom + context.measureText(first).fontBoundingBoxAscent;
        firstChar = first;
        x = (r.left - origin.left) / zoom - sheetLeft;
        break;
      }
      if (baseline === undefined) {
        const strut = paragraph.querySelector<HTMLElement>(".inline-math-node .ML__strut, .inline-math-node .katex-html .strut");
        if (strut) baseline = (strut.getBoundingClientRect().bottom - origin.top) / zoom + (parseFloat(getComputedStyle(strut).verticalAlign) || 0);
      }
      let blankOnly = false;
      if (baseline === undefined) {
        // Whitespace-only rows: the whitespace glyph's own content box, like the fixed-line probe.
        const blankWalker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
        for (let node = blankWalker.nextNode(); node; node = blankWalker.nextNode()) {
          if (!node.textContent || node.parentElement?.closest(".inline-math-node")) continue;
          const font = getComputedStyle(node.parentElement!);
          context.font = `${font.fontStyle} ${font.fontWeight} ${font.fontSize} ${font.fontFamily}`;
          const first = [...node.textContent][0];
          const range = document.createRange();
          range.setStart(node, 0);
          range.setEnd(node, first.length);
          const r = range.getBoundingClientRect();
          if (r.height <= 0) continue;
          baseline = (r.top - origin.top) / zoom + context.measureText(first).fontBoundingBoxAscent;
          blankOnly = true;
          break;
        }
      }
      if (baseline === undefined) {
        const lineBreak = paragraph.querySelector("br");
        const r = lineBreak?.getBoundingClientRect();
        if (lineBreak && r && r.height > 0) {
          const font = getComputedStyle(lineBreak);
          context.font = `${font.fontStyle} ${font.fontWeight} ${font.fontSize} ${font.fontFamily}`;
          baseline = (r.top - origin.top) / zoom + context.measureText("x").fontBoundingBoxAscent;
          blankOnly = true;
        }
      }
      if (baseline === undefined) return { id, top: (rect.top - origin.top) / zoom, noBaseline: true };
      const pageIndex = Math.floor((baseline + 1) / stride);
      return {
        id, page: pageIndex, baseline: baseline - pageIndex * stride, firstChar, x, height: rect.height / zoom, blankOnly,
        left: (rect.left - origin.left) / zoom - sheetLeft, width: rect.width / zoom,
      };
    });
  }, ids);
}


/**
 * Baseline of the first character of each `token` in the editor's body, in page-local px. A row of a
 * paragraph of fixed lines starts with a token of its own, so a row is found wherever edits moved it.
 */
export async function measureEditorTokens(page: Page, tokens: string[]) {
  return page.evaluate((requested) => {
    const canvas = document.querySelector<HTMLElement>(".editor-canvas .page-canvas")!;
    const origin = canvas.getBoundingClientRect();
    const zoom = Number(getComputedStyle(canvas).getPropertyValue("--editor-zoom")) || 1;
    const stride = Number(canvas.dataset.pageStride);
    const context = document.createElement("canvas").getContext("2d")!;
    // Replicas sit in a layer beside the body flow (`.page-box-fragment-layer`).
    const flow = canvas;
    // A block whose lines are placed apart is drawn as its source (clipped below its first band) and
    // replicas in clipping viewports. Only the copy of a line that shows counts.
    const shows = (element: Element, y: number) => {
      for (let current: Element | null = element; current && current !== flow; current = current.parentElement) {
        const box = current.getBoundingClientRect();
        if (current.classList.contains("text-flow-box-fragment-source")) {
          const visible = parseFloat(getComputedStyle(current).getPropertyValue("--text-flow-box-fragment-visible-height"));
          if (Number.isFinite(visible) && y > box.top + visible * zoom) return false;
        }
        const overflow = getComputedStyle(current).overflowY;
        if ((overflow === "clip" || overflow === "hidden") && (y < box.top || y > box.bottom)) return false;
      }
      return true;
    };
    return requested.map((token) => {
      const walker = document.createTreeWalker(flow, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const at = node.textContent?.indexOf(token) ?? -1;
        if (at < 0) continue;
        const font = getComputedStyle(node.parentElement!);
        context.font = `${font.fontStyle} ${font.fontWeight} ${font.fontSize} ${font.fontFamily}`;
        const first = [...token][0];
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + first.length);
        const rect = range.getBoundingClientRect();
        if (!shows(node.parentElement!, (rect.top + rect.bottom) / 2)) continue;
        const baseline = (rect.top - origin.top) / zoom + context.measureText(first).fontBoundingBoxAscent;
        const pageIndex = Math.floor((baseline + 1) / stride);
        return {
          token, page: pageIndex, baseline: baseline - pageIndex * stride,
          click: { x: (rect.left + rect.right) / 2, y: (rect.top + rect.bottom) / 2 },
        };
      }
      return { token, page: undefined, baseline: undefined, click: undefined };
    });
  }, tokens);
}

/** Client centre of the first element matching `selector` that shows (see `measureEditorTokens`). */
export async function visibleCenter(page: Page, selector: string) {
  return page.evaluate((query) => {
    const canvas = document.querySelector<HTMLElement>(".editor-canvas .page-canvas")!;
    const zoom = Number(getComputedStyle(canvas).getPropertyValue("--editor-zoom")) || 1;
    for (const element of canvas.querySelectorAll(query)) {
      const rect = element.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;
      const y = (rect.top + rect.bottom) / 2;
      let shows = true;
      for (let current: Element | null = element; current && current !== canvas; current = current.parentElement) {
        const box = current.getBoundingClientRect();
        if (current.classList.contains("text-flow-box-fragment-source")) {
          const visible = parseFloat(getComputedStyle(current).getPropertyValue("--text-flow-box-fragment-visible-height"));
          if (Number.isFinite(visible) && y > box.top + visible * zoom) shows = false;
        }
        const overflow = getComputedStyle(current).overflowY;
        if ((overflow === "clip" || overflow === "hidden") && (y < box.top || y > box.bottom)) shows = false;
      }
      if (shows) return { x: (rect.left + rect.right) / 2, y };
    }
    return null;
  }, selector);
}
