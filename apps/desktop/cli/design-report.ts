import type { SurfaceInspection } from "@/components/print/paged-render/inspect-surface";
import { getPageMetrics, isWhiteboardPageLayout, type BoxBlockNode, type SigmaBlock, type SigmaDocument } from "@/features/document";
import { resolveBoxFrame } from "@/lib/box-blocks";
import { walkDocumentBlocks } from "@/lib/document-tree";

/**
 * The numbers the design guide (`src/lib/i18n/dictionaries/ja/material-design.ts`) gives. The
 * report only counts: a page may break one on purpose, so nothing here fails a check.
 */
export const DESIGN_LIMITS = {
  families: 2,
  sizes: 4,
  colors: 2,
  boxesPerPage: 2,
  spacings: 3,
  /** Share of the text area left empty below the last line of a page that another page follows. */
  emptyBottom: 0.35,
  /** Clear space below a line with a tall formula. */
  tallFormulaGapPx: 6,
} as const;

/** What a settled page is drawn with. Distances are CSS px from the sheet's top left corner. */
export interface PageInk {
  runs: Array<{ family: string; sizePt: number; color: string; characters: number }>;
  lines: Array<{ id: string; left: number; right: number; top: number; bottom: number; formula: number }>;
}

/** Runs inside the print page through `evaluate`: keep it self-contained. */
export function measurePageInk(surface: Element): PageInk[] {
  const hidden = "[data-sigma-math-source],.ML__sr-only,.ML__mathml,.katex-mathml,annotation,script,style,[aria-hidden='true']";
  const formulas = ".ML__latex,.katex,math-field";
  return Array.from(surface.querySelectorAll(".paged-surface-pages > .paged-surface-page-slot > .paged-surface-page"), page => {
    const sheet = page.getBoundingClientRect();
    const runs = new Map<string, PageInk["runs"][number]>();
    const lines = new Map<string, PageInk["lines"][number]>();
    const include = (element: Element, rects: Iterable<DOMRect>, formula: boolean) => {
      if (element.closest("[data-overlay-shape-id]")) return;
      const id = element.closest<HTMLElement>("[data-sigma-doc-id]")?.dataset.sigmaDocId;
      if (!id) return;
      for (const r of rects) {
        if (!r.width || !r.height || r.bottom <= sheet.top || r.top >= sheet.bottom) continue;
        const line = { left: r.left - sheet.left, right: r.right - sheet.left, top: r.top - sheet.top, bottom: r.bottom - sheet.top };
        const known = lines.get(id);
        const height = formula ? r.height : 0;
        if (!known) lines.set(id, { id, ...line, formula: height });
        else {
          known.left = Math.min(known.left, line.left);
          known.right = Math.max(known.right, line.right);
          known.top = Math.min(known.top, line.top);
          // Only a formula on the last line decides how much space has to follow the block.
          if (line.bottom > known.bottom + 1) known.formula = height;
          else if (line.bottom > known.bottom - 2) known.formula = Math.max(known.formula, height);
          known.bottom = Math.max(known.bottom, line.bottom);
        }
      }
    };
    const walker = document.createTreeWalker(page, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    while (walker.nextNode()) {
      const text = (walker.currentNode.textContent ?? "").replace(/[\s\u200B\uFEFF]/gu, "");
      const parent = walker.currentNode.parentElement;
      if (!text || !parent || parent.closest(hidden) || parent.closest(formulas) || parent.closest("svg")) continue;
      const style = getComputedStyle(parent);
      if (style.visibility !== "visible") continue;
      range.selectNodeContents(walker.currentNode);
      const rects = range.getClientRects();
      if (!Array.from(rects).some(r => r.width && r.bottom > sheet.top && r.top < sheet.bottom)) continue;
      const run = { family: style.fontFamily, sizePt: Math.round(parseFloat(style.fontSize) * 1.5) / 2, color: style.color };
      const key = JSON.stringify(run);
      const known = runs.get(key);
      if (known) known.characters += text.length;
      else runs.set(key, { ...run, characters: text.length });
      include(parent, rects, false);
    }
    for (const math of page.querySelectorAll(formulas)) {
      if (!math.parentElement?.closest(formulas)) include(math, [math.getBoundingClientRect()], true);
    }
    return { runs: [...runs.values()], lines: [...lines.values()] };
  });
}

export interface DesignNote {
  code: "fonts" | "sizes" | "colors" | "boxes" | "nested-box" | "spacing" | "tight-formula" | "empty-page" | "orphan-heading";
  message: string;
  page?: number;
  ids?: string[];
}

export interface DesignReport {
  fonts: Array<{ family: string; characters: number }>;
  sizesPt: number[];
  colors: string[];
  spacingsPx: number[];
  pages: Array<{ page: number; boxes: number; problemFrames: number; emptyBottomPercent: number }>;
  notes: DesignNote[];
}

/** TeX's Latin face and Mincho draw one text face: the family a reader sees is the Japanese one. */
function faceName(family: string): string {
  const names = family.split(",").map(name => name.trim().replace(/^["']|["']$/gu, ""));
  return names.find(name => !/^(KaTeX_|Noto Sans Symbols|STIX Two Math|Times|Century)/iu.test(name)) ?? names[0] ?? family;
}

function isColored(color: string): boolean {
  const channels = color.match(/[\d.]+/gu)?.slice(0, 3).map(Number) ?? [];
  return channels.length === 3 && Math.max(...channels) - Math.min(...channels) > 24;
}

function hexColored(color: string | undefined): string | undefined {
  const match = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})/iu.exec(color ?? "");
  if (!match) return undefined;
  const rgb = `rgb(${match.slice(1, 4).map(value => parseInt(value, 16)).join(", ")})`;
  return isColored(rgb) ? rgb : undefined;
}

function isDrawnBox(block: BoxBlockNode): boolean {
  const frame = resolveBoxFrame(block);
  return (frame.borderStyle !== "none" && (frame.borderWidthPx ?? 0) > 0) || !!frame.custom || (frame.decorations?.length ?? 0) > 0;
}

function nestedBoxes(blocks: readonly SigmaBlock[], inside = false, found: string[] = []): string[] {
  for (const block of blocks) {
    if (block.type === "boxBlock") {
      const drawn = isDrawnBox(block);
      if (drawn && inside) found.push(block.id);
      nestedBoxes(block.blocks as SigmaBlock[], inside || drawn, found);
    } else if (block.type === "problem") {
      nestedBoxes(block.prompt as SigmaBlock[], inside || !!block.frame?.enabled, found);
      nestedBoxes(block.solution as SigmaBlock[], inside, found);
      nestedBoxes(block.hints as SigmaBlock[], inside, found);
    } else if (block.type === "layoutSection") nestedBoxes(block.children as SigmaBlock[], inside, found);
  }
  return found;
}

function containsBlock(value: unknown, id: string): boolean {
  if (Array.isArray(value)) return value.some(item => containsBlock(item, id));
  return !!value && typeof value === "object" && ((value as { id?: unknown }).id === id || Object.values(value).some(item => containsBlock(item, id)));
}

export function designReport(document: SigmaDocument, inspection: SurfaceInspection, ink: PageInk[]): DesignReport | undefined {
  if (!document.pageLayout || isWhiteboardPageLayout(document.pageLayout)) return undefined;
  const metrics = getPageMetrics(document.pageLayout);
  const areaBottom = metrics.page.heightPx - metrics.margins.bottomPx;
  const notes: DesignNote[] = [];
  const blocks = [...walkDocumentBlocks(document)];
  const pagesOf = new Map<string, Set<number>>();
  for (const { id, page } of inspection.blocks) pagesOf.set(id, (pagesOf.get(id) ?? new Set()).add(page));
  const shapes = document.pageLayout.overlay?.overlaySnapshot?.shapes ?? [];
  const captions = new Set(shapes.flatMap(shape => shape.anchor?.type === "block" ? [shape.anchor.blockId] : []));

  const families = new Map<string, number>();
  const sizes = new Map<number, number>();
  const colors = new Set<string>();
  for (const run of ink.flatMap(page => page.runs)) {
    families.set(faceName(run.family), (families.get(faceName(run.family)) ?? 0) + run.characters);
    sizes.set(run.sizePt, (sizes.get(run.sizePt) ?? 0) + run.characters);
    if (isColored(run.color)) colors.add(run.color);
  }
  const boxes = blocks.filter((block): block is BoxBlockNode => block.type === "boxBlock" && isDrawnBox(block));
  for (const box of boxes) {
    const frame = resolveBoxFrame(box);
    for (const color of [frame.borderColor, frame.backgroundColor, frame.titleBackgroundColor]) {
      const colored = hexColored(color);
      if (colored) colors.add(colored);
    }
  }
  const fonts = [...families].map(([family, characters]) => ({ family, characters })).sort((a, b) => b.characters - a.characters);
  const sizesPt = [...sizes.keys()].sort((a, b) => a - b);
  // A page number's own face is not a voice of the text.
  const total = fonts.reduce((sum, font) => sum + font.characters, 0);
  const voices = fonts.filter(font => font.characters >= total * 0.01);
  if (voices.length > DESIGN_LIMITS.families) {
    notes.push({ code: "fonts", message: `書体が${voices.length}種類あります（${voices.map(font => font.family).join("、")}）。本文と見出しの${DESIGN_LIMITS.families}種類までにします。` });
  }
  if (sizesPt.length > DESIGN_LIMITS.sizes) {
    notes.push({ code: "sizes", message: `文字の大きさが${sizesPt.length}段階あります（${sizesPt.join("・")}pt）。${DESIGN_LIMITS.sizes}段階までにします。` });
  }
  if (colors.size > DESIGN_LIMITS.colors) {
    notes.push({ code: "colors", message: `黒と灰色のほかに${colors.size}色あります。使っても${DESIGN_LIMITS.colors}色までにします。` });
  }

  const pages = ink.map(({ lines }, index) => {
    const page = index + 1;
    const onPage = (id: string) => pagesOf.get(id)?.has(page) ?? false;
    const body = lines.filter(line => onPage(line.id) && line.top < areaBottom);
    const bottom = Math.max(metrics.margins.topPx, ...body.map(line => line.bottom),
      ...inspection.shapes.filter(shape => shape.page === page && shape.top < areaBottom).map(shape => shape.bottom ?? shape.top));
    const pageBoxes = boxes.filter(box => onPage(box.id));
    if (pageBoxes.length > DESIGN_LIMITS.boxesPerPage) {
      notes.push({ code: "boxes", page, ids: pageBoxes.map(box => box.id),
        message: `囲み枠が${pageBoxes.length}個あります。定理・要点だけに絞り、1ページ${DESIGN_LIMITS.boxesPerPage}個までにします。` });
    }
    const empty = Math.min(1, Math.max(0, (areaBottom - bottom) / metrics.content.heightPx));
    if (empty > DESIGN_LIMITS.emptyBottom && index < ink.length - 1) {
      notes.push({ code: "empty-page", page, message: `下の${Math.round(empty * 100)}%が空いています。書き込み欄でなければ、改ページを外して続けて流します。` });
    }
    return { page, boxes: pageBoxes.length, emptyBottomPercent: Math.round(empty * 100),
      problemFrames: blocks.filter(block => block.type === "problem" && block.frame?.enabled && block.prompt.some(child => onPage(child.id))).length };
  });

  const nested = nestedBoxes(document.content);
  if (nested.length) notes.push({ code: "nested-box", ids: nested, message: "囲み枠が別の囲み枠や問題枠の中にあります。外側か内側の一方だけにします。" });

  const spacings = new Set<number>();
  for (const block of blocks) {
    if ("spaceAfterPx" in block && block.spaceAfterPx && !captions.has(block.id)) spacings.add(block.spaceAfterPx);
  }
  const spacingsPx = [...spacings].sort((a, b) => a - b);
  if (spacingsPx.length > DESIGN_LIMITS.spacings) {
    notes.push({ code: "spacing", message: `段落の下の空きが${spacingsPx.length}種類あります（${spacingsPx.join("・")}px）。${DESIGN_LIMITS.spacings}種類までにそろえます。` });
  }

  const tight: string[] = [];
  for (const { lines } of ink) {
    const ordered = [...lines].sort((a, b) => a.top - b.top);
    for (const line of ordered) {
      if (line.formula < 34) continue;
      const below = ordered.find(other => other !== line && other.top >= line.bottom - 4 && other.left < line.right && other.right > line.left);
      if (below && below.top - line.bottom < DESIGN_LIMITS.tallFormulaGapPx) tight.push(line.id);
    }
  }
  if (tight.length) notes.push({ code: "tight-formula", ids: [...new Set(tight)], message: "高い分数などの行のすぐ下に次の行があります。その段落に spaceAfterPx を足します。" });

  for (const box of boxes) {
    const parts = [...(pagesOf.get(box.id) ?? [])].sort((a, b) => a - b);
    const first = parts[0];
    if (first && parts.length > 1 && !ink[first - 1]?.lines.some(line => line.id !== box.id && box.blocks.some(block => containsBlock(block, line.id)))) {
      notes.push({ code: "orphan-heading", page: first, ids: [box.id], message: "囲み枠の題だけがページの終わりに残っています。囲み枠の前で改ページします。" });
    }
  }
  for (const issue of inspection.issues) {
    if (issue.code !== "orphan-heading") continue;
    notes.push({ code: "orphan-heading", ...(issue.page ? { page: issue.page } : {}), ...(issue.id ? { ids: [issue.id] } : {}),
      message: "見出しだけがページか段の終わりに残っています。見出しの前で改ページします。" });
  }
  return { fonts, sizesPt, colors: [...colors], spacingsPx, pages, notes };
}
