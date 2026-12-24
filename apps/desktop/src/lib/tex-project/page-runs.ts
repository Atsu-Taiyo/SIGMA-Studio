/** Coordinates in CSS pixels from the top left of the settled, unscaled paper. */
export interface TexPageRun {
  kind: "text" | "math";
  source: string;
  x: number;
  baseline: number;
  width: number;
  fontSize: number;
  family: string;
  weight: number;
  italic: boolean;
  color: string;
  top: number;
  bottom: number;
}

/**
 * Runs where one page is shown alone: in the inert PDF window, which gets this function as text (it may use nothing
 * outside itself), or over the preview of the iPad app, there drawn at `scale`. Measure everything before removing
 * ink from the artwork copy.
 */
export function extractTexPageRuns(page = document.querySelector<HTMLElement>("#sigma-pdf-export-root > .paged-surface-page")!, scale = 1): TexPageRun[] {
  const paper = page.getBoundingClientRect();
  const canvas = document.createElement("canvas").getContext("2d")!;
  // Hit-testing passes over what lets the pointer through. (A style sheet which comes and goes makes WebKit load every font again,
  // so there is none where the page needs none.)
  const hitTesting = document.createElement("style");
  hitTesting.textContent = `#${page.parentElement!.id} * { pointer-events: auto !important }`;
  if (Array.from(page.querySelectorAll("*")).some(el => getComputedStyle(el).pointerEvents === "none")) document.head.append(hitTesting);
  const runs: TexPageRun[] = [];
  const textToHide: Text[] = [];
  const mathToHide: HTMLElement[] = [];
  const range = document.createRange();
  const ignore = "svg, math, script, style, button, .overlay-canvas, [data-overlay-shape-id], [data-shape-id]";
  // Hit-testing includes ancestor overflow and the clip-path of a continued column/box.
  const onPage = (rect: DOMRect, owner: Element) => {
    const left = Math.max(rect.left, paper.left);
    const right = Math.min(rect.right, paper.right);
    const top = Math.max(rect.top, paper.top);
    const bottom = Math.min(rect.bottom, paper.bottom);
    if (right <= left || bottom <= top) return false;
    const x = (left + right) / 2, y = (top + bottom) / 2;
    if (x >= 0 && x < innerWidth && y >= 0 && y < innerHeight) return document.elementsFromPoint(x, y).includes(owner);
    // Windows keeps the window within the screen, which may be shorter than the paper. The rects stay those
    // measured before scrolling the point into view.
    scrollTo({ left: Math.max(0, x - innerWidth / 2), top: Math.max(0, y - innerHeight / 2), behavior: "instant" });
    const hit = document.elementsFromPoint(x - scrollX, y - scrollY).includes(owner);
    scrollTo({ left: 0, top: 0, behavior: "instant" });
    return hit;
  };
  function record(kind: TexPageRun["kind"], source: string, rect: DOMRect, baseline: number, owner: Element) {
    const style = getComputedStyle(owner);
    runs.push({ kind, source, x: (rect.left - paper.left) / scale, baseline: (baseline - paper.top) / scale,
      width: rect.width / scale, fontSize: parseFloat(style.fontSize), family: style.fontFamily,
      weight: Number(style.fontWeight), italic: style.fontStyle !== "normal", color: style.color, top: (rect.top - paper.top) / scale, bottom: (rect.bottom - paper.top) / scale });
  }
  const walker = document.createTreeWalker(page, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
    acceptNode(node) {
      if (node instanceof Element && node.matches(ignore)) return NodeFilter.FILTER_REJECT;
      if (node.parentElement?.closest("[data-sigma-doc-math-inline]")) return NodeFilter.FILTER_REJECT;
      return node instanceof Text || (node instanceof Element && node.hasAttribute("data-sigma-doc-math-inline"))
        ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
    },
  });
  let node: Node | null;
  while ((node = walker.nextNode())) {
    if (node instanceof HTMLElement) {
      const source = node.dataset.tex;
      const body = node.querySelector<HTMLElement>(".ML__latex, .katex-html") ?? node;
      const rect = body.getBoundingClientRect();
      if (!source || !onPage(rect, node)) continue;
      const marker = document.createElement("span");
      marker.style.cssText = "display:inline-block;width:0;height:0;padding:0;margin:0;vertical-align:baseline";
      body.append(marker);
      const baseline = marker.getBoundingClientRect().top;
      marker.remove();
      record("math", source, rect, baseline, node);
      mathToHide.push(node);
      continue;
    }
    if (!(node instanceof Text) || !node.data.trim()) continue;
    const owner = node.parentElement!;
    const style = getComputedStyle(owner);
    canvas.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const ascent = canvas.measureText(node.data.slice(0, 16)).fontBoundingBoxAscent;
    const before = runs.length;
    let start = 0;
    while (start < node.length) {
      // A text node may wrap across lines. Find the longest prefix on the current line.
      range.setStart(node, start);
      range.setEnd(node, node.length);
      let end = node.length;
      if (range.getClientRects().length > 1) {
        let low = start + 1, high = end;
        while (low < high) {
          const mid = Math.ceil((low + high) / 2);
          range.setEnd(node, mid);
          if (range.getClientRects().length <= 1) low = mid;
          else high = mid - 1;
        }
        end = low;
        range.setEnd(node, end);
      }
      const rect = range.getBoundingClientRect();
      const source = node.data.slice(start, end);
      if (source.trim() && onPage(rect, owner)) record("text", source, rect, rect.top + ascent * scale, owner);
      start = end;
    }
    if (runs.length > before) textToHide.push(node);
  }
  hitTesting.remove();
  for (const node of mathToHide) node.style.visibility = "hidden";
  for (const text of textToHide) {
    const span = document.createElement("span");
    span.style.visibility = "hidden";
    text.replaceWith(span);
    span.append(text);
  }
  return runs;
}
