import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { SurfaceInspection } from "@/components/print/paged-render/inspect-surface";
import type { SigmaDocument } from "@/features/document";
import { inlineNodesToPlainText, type InlineNode } from "@/features/document/model/rich-text";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { AgentCliError } from "./agent-client";
import type { PageInk } from "./design-report";
import type { ComparisonBase, Difference, PageTargets } from "./preview-diff";

/** A number drawn beside a block on `page-N.png`, and the ID the editing tools take for it. */
export interface ReviewMark { mark: number; page: number; id: string; type: string; text?: string }
export interface PageMark extends ReviewMark { left: number; top: number; width: number; height: number; outline: boolean }

export interface ReviewPage {
  page: number | null;
  previousPage?: number | null;
  kind: Difference["kind"] | "first";
  /** The whole page at full size with the marks; absent on a page that did not change. */
  image?: string;
  /** The page before and after the edit, with the changes outlined. */
  diff?: string;
  changedIds?: string[];
}

export interface ReviewResult { sheet: string; pages: ReviewPage[]; marks: ReviewMark[] }

const ROUND = /^round-([1-9]\d*)$/u;
const MATERIAL = "material.json";

export interface ReviewRound { round: number; directory: string; previous?: { round: number; document: SigmaDocument; revision: number; recreated?: boolean } }

/**
 * Each run of the same command is the next round, compared with the last one that finished. A script that
 * makes the material afresh gives it new IDs: with the same title it is still the next round, and its pages
 * are then paired by position.
 */
export async function nextReviewRound(directory: string, docId: string, title?: string): Promise<ReviewRound> {
  const root = path.resolve(directory);
  const entries = await readdir(root, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw new AgentCliError("INVALID_OUTPUT", `--review のフォルダを読めません: ${root}（${error.code ?? "UNKNOWN"}）`);
  });
  const rounds = entries.flatMap(entry => entry.isDirectory() ? ROUND.exec(entry.name)?.[1] ?? [] : []).map(Number).sort((a, b) => b - a);
  if (!rounds.length && entries.some(entry => !entry.name.startsWith("."))) {
    throw new AgentCliError("INVALID_OUTPUT", `--review のフォルダに別のファイルがあります: ${root}`, "空のフォルダか、まだ無いフォルダ名を --review に指定してください。");
  }
  const round = (rounds[0] ?? 0) + 1;
  for (const number of rounds) {
    const raw = await readFile(path.join(root, `round-${number}`, MATERIAL), "utf8").catch(() => undefined);
    if (raw === undefined) continue;
    let saved: { revision: number; document: SigmaDocument };
    let savedTitle: unknown;
    try {
      const parsed = JSON.parse(raw) as { revision: number; title?: unknown; document: unknown };
      savedTitle = parsed.title;
      saved = { revision: Number(parsed.revision), document: parseSigmaDocument(parsed.document) };
    } catch {
      throw new AgentCliError("INVALID_INPUT", `前の回の教材を読めません: round-${number}/${MATERIAL}`, "新しいフォルダ名を --review に指定してください。");
    }
    const recreated = saved.document.docId !== docId;
    if (recreated && (title === undefined || savedTitle !== title)) {
      throw new AgentCliError("INVALID_INPUT", "--review のフォルダは別の教材のものです。", "教材ごとに別のフォルダを --review に指定してください。");
    }
    return { round, directory: path.join(root, `round-${round}`), previous: { round: number, ...saved, ...(recreated ? { recreated } : {}) } };
  }
  return { round, directory: path.join(root, `round-${round}`) };
}

/** Written last, so a round that failed is never what the next one is compared with. */
export async function saveReviewRound(round: ReviewRound, document: SigmaDocument, revision: number, title?: string): Promise<void> {
  await mkdir(round.directory, { recursive: true });
  await writeFile(path.join(round.directory, MATERIAL), JSON.stringify({ revision, title, document }) + "\n", { flag: "wx", mode: 0o600 });
}

export function reviewBaseline(round: ReviewRound, revision: number): ComparisonBase | undefined {
  return round.previous && { document: round.previous.document, revision: round.previous.revision, afterRevision: revision };
}

function blockTexts(document: SigmaDocument): Map<string, { type: string; text: string }> {
  const found = new Map<string, { type: string; text: string }>();
  const visit = (value: unknown) => {
    if (Array.isArray(value)) return value.forEach(visit);
    if (!value || typeof value !== "object") return;
    const node = value as { id?: unknown; type?: unknown; children?: unknown };
    if (typeof node.id === "string" && typeof node.type === "string" && node.type !== "mathInline") {
      const inline = ["paragraph", "heading", "listItem"].includes(node.type) && Array.isArray(node.children) ? node.children as InlineNode[] : [];
      found.set(node.id, { type: node.type, text: inlineNodesToPlainText(inline).trim().slice(0, 24) });
    }
    Object.values(value).forEach(visit);
  };
  visit(document.content);
  return found;
}

/** Every block with text of its own, the boxes and problems around them, and every figure, in reading order. */
export function reviewMarks(document: SigmaDocument, targets: PageTargets[], ink: PageInk[], inspection: SurfaceInspection): PageMark[] {
  const blocks = blockTexts(document);
  const shapes = new Map((document.pageLayout?.overlay?.overlaySnapshot?.shapes ?? [])
    .filter(shape => shape.anchor?.type !== "shape" && !shape.parentId).map(shape => [shape.id, shape.type]));
  let mark = 0;
  return targets.flatMap((page, index) => {
    const number = index + 1;
    const lines = new Map(ink[index]?.lines.map(line => [line.id, line]));
    const found: Array<Omit<PageMark, "mark">> = [];
    for (const target of page) {
      const block = blocks.get(target.id);
      const line = lines.get(target.id);
      if (!block || (!line && block.type !== "boxBlock" && block.type !== "problem") || found.some(item => item.id === target.id)) continue;
      found.push({ page: number, id: target.id, type: block.type, ...(block.text ? { text: block.text } : {}),
        left: target.left, top: line?.top ?? target.top, width: target.width, height: line ? line.bottom - line.top : target.height,
        outline: false });
    }
    for (const shape of inspection.shapes) {
      const type = shapes.get(shape.id);
      if (shape.page === number && type) {
        found.push({ page: number, id: shape.id, type, left: shape.left, top: shape.top,
          width: shape.right - shape.left, height: (shape.bottom ?? shape.top) - shape.top, outline: true });
      }
    }
    return found.sort((a, b) => a.top - b.top || a.left - b.left).map(item => ({ mark: ++mark, ...item }));
  });
}

/** Runs inside the print page. Draws the marks in the margin beside each block, over a captured page. */
export async function drawMarks(png: string, marks: PageMark[], scale: number): Promise<string> {
  const image = new Image();
  image.src = "data:image/png;base64," + png;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = image.width;
  canvas.height = image.height;
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(image, 0, 0);
  ctx.scale(scale, scale);
  ctx.font = "600 9px sans-serif";
  ctx.textBaseline = "middle";
  const used: Array<{ x: number; y: number; w: number }> = [];
  for (const item of marks) {
    const label = String(item.mark), w = ctx.measureText(label).width + 5, h = 12;
    if (item.outline) {
      ctx.strokeStyle = "#c2185b66";
      ctx.setLineDash([3, 3]);
      ctx.strokeRect(item.left, item.top, item.width, item.height);
      ctx.setLineDash([]);
    }
    let x = item.outline ? item.left : item.left - w - 3;
    const y = Math.max(0, item.outline ? item.top - h : item.top);
    while (x > w && used.some(tag => Math.abs(tag.y - y) < h && x < tag.x + tag.w + 1 && x + w + 1 > tag.x)) x -= w + 1;
    x = Math.max(0, x);
    used.push({ x, y, w });
    ctx.fillStyle = "#c2185b";
    ctx.fillText(label, x + 2.5, y + h / 2 + 0.5);
  }
  return canvas.toDataURL("image/png").split(",")[1]!;
}

export function sheetGrid(pageCount: number): { columns: number; width: number } {
  return pageCount <= 4 ? { columns: pageCount, width: 560 } : pageCount <= 12 ? { columns: 4, width: 480 } : { columns: 6, width: 320 };
}

/** Runs inside the print page. Every page on one image, numbered, without marks. */
export async function drawSheet(pngs: string[], columns: number): Promise<string> {
  const images = await Promise.all(pngs.map(async png => {
    const image = new Image();
    image.src = "data:image/png;base64," + png;
    await image.decode();
    return image;
  }));
  const gap = 16, label = 22;
  const w = Math.max(...images.map(image => image.width)), h = Math.max(...images.map(image => image.height));
  const canvas = document.createElement("canvas");
  canvas.width = columns * (w + gap) + gap;
  canvas.height = Math.ceil(images.length / columns) * (h + label + gap) + gap;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#d9dde3";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#334155";
  ctx.font = "600 14px sans-serif";
  images.forEach((image, index) => {
    const x = gap + (index % columns) * (w + gap), y = gap + Math.floor(index / columns) * (h + label + gap);
    ctx.fillText(String(index + 1), x, y + 14);
    ctx.drawImage(image, x, y + label);
  });
  return canvas.toDataURL("image/png").split(",")[1]!;
}
