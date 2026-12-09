import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import type { InlineNode, OverlayShape, ParagraphNode, SigmaDocument } from "@/features/document";
import { a4MixedMaterial, b4TwoColumnMaterial } from "../electron/pdf-output-regression.fixture";
import { ORDERED_LIST_PARITY_THRESHOLDS, PAGE_PARITY_THRESHOLDS, type EditorTextRun, type PageImage, type PageParityThresholds, type PageRegion, type RectBox } from "../electron/pdf-parity-metrics";

/**
 * What the CLI's PDF is compared with: the desktop app's editor screen for the same material,
 * captured by #594's parity harness (`captureEditorPages`: page image, each character's position,
 * and the lines, formulas, formula parts and figures on the page). The app's own saved PDF is held
 * to the same reference in `tests/electron/cli-pdf-reference.spec.ts`, which also rewrites it on a
 * Mac with `SIGMA_UPDATE_CLI_PDF_REFERENCE=1` when the app's pages change on purpose.
 */
export const REFERENCE_DIR = path.join(__dirname, "pdf-reference");

export interface CliParityMaterial {
  name: string;
  material: () => SigmaDocument;
  /** A block the editor shows once the material is open. */
  readyBlockId: string;
  pages: number;
  paperMm: { width: number; height: number };
  fonts: RegExp[];
  thresholds: PageParityThresholds;
}

const outputProfiles: SigmaDocument["outputProfiles"] = {
  student: { showSolutions: false }, teacher: { showSolutions: true }, answerBook: { showSolutions: true, onlySolutions: true },
};
const text = (value: string, extra: Partial<Extract<InlineNode, { type: "text" }>> = {}): InlineNode => ({ type: "text", text: value, ...extra });
const math = (id: string, tex: string): InlineNode => ({ type: "mathInline", id, tex, display: "inline" });
const paragraph = (id: string, children: InlineNode[]): ParagraphNode => ({ type: "paragraph", id, children });

/**
 * An SVG as drawing apps save it: an XML declaration and a license comment come first, so `<svg`
 * starts after the first 4 KiB (at byte 5,4xx, as in the review that found the CLI refusing one).
 */
export function licensedSvg(): string {
  const license = Array.from({ length: 52 }, (_, index) =>
    `  ${String(index + 1).padStart(2, "0")} Permission is hereby granted, free of charge, to use and copy this drawing.`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8" standalone="no"?>\n<!--\n${license}\n-->\n`
    + '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="120" viewBox="0 0 240 120">'
    + '<rect width="240" height="120" fill="#fef3c7"/><rect x="16" y="16" width="96" height="88" fill="#0f766e"/>'
    + '<circle cx="176" cy="60" r="40" fill="#be123c"/></svg>';
}

/** Breakages a PDF must not get through: #594's two, and the decimal point the review found. */
export type ProbeDefect = "decimal-point" | "sentence-tail" | "fraction-bar";

/**
 * One A4 page with a decimal, a sentence, a fraction and a shared SVG. With `defect`, the same page
 * with one thing broken and everything else where it was: the decimal point becomes a space (283
 * and 290 thousandths of an em wide in M PLUS 1p, so nothing moves), the end of the sentence drops
 * 8px, or the fraction bar turns white while its numerator and denominator stay black.
 */
export function parityProbeMaterial(defect?: ProbeDefect): SigmaDocument {
  const svg = licensedSvg();
  const shapes: OverlayShape[] = [{
    id: "probe_svg", type: "image", x: 0, y: 0, anchor: { type: "block", blockId: "probe_figure", dx: 0, dy: 4 },
    props: { assetId: "license_svg", w: 240, h: 120 },
  }];
  return {
    version: "2.0", docId: "cli_pdf_probe", metadata: { title: "CLI PDF 比較見本", styleUnits: { fontSize: "pt" } },
    content: [
      { type: "heading", id: "probe_heading", level: 1, children: [text("比較の見本")] },
      paragraph("probe_answer", [text(defect === "decimal-point" ? "答え　x = 0 5" : "答え　x = 0.5")]),
      paragraph("probe_fraction", [
        text("分数　"),
        math("probe_frac", defect === "fraction-bar" ? String.raw`{\color{white}\frac{\color{black}x+1}{\color{black}2}}` : String.raw`\frac{x+1}{2}`),
      ]),
      paragraph("probe_figure", [text("図")]),
      ...Array.from({ length: 6 }, (_, index) => paragraph(`probe_spacer_${index}`, [text("　")])),
      paragraph("probe_tail", [text("Answer: "), text("Yes", defect === "sentence-tail" ? { baselineShiftPx: -8 } : {})]),
    ],
    outputProfiles,
    pageLayout: {
      preset: "A4", orientation: "portrait", pageSize: { widthMm: 210, heightMm: 297 },
      marginsMm: { top: 18, right: 18, bottom: 18, left: 18 }, flow: { type: "columns", columnCount: 1, columnGapMm: 8 },
      overlay: { overlaySnapshot: { version: 1, shapes, assets: {
        license_svg: { id: "license_svg", type: "image", props: {
          src: `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`, w: 240, h: 120,
          mimeType: "image/svg+xml", name: "license.svg", fileSize: Buffer.byteLength(svg), isAnimated: false,
        } },
      } } },
    },
  };
}

const KATEX_FACES = [/^KaTeX_Main-Regular$/, /^KaTeX_Math-Italic$/];

export const CLI_PARITY_MATERIALS: CliParityMaterial[] = [
  {
    name: "a4-mixed", material: a4MixedMaterial, readyBlockId: "a4_heading", pages: 2, paperMm: { width: 210, height: 297 },
    fonts: [/^MPLUS1p-Regular$/, /^MPLUS1p-Bold$/, /^NotoSerifJP/, ...KATEX_FACES],
    // Its ordered list: the app's own PDF is 2.17px off the editor there, as in #594's "short" material.
    thresholds: ORDERED_LIST_PARITY_THRESHOLDS,
  },
  {
    name: "b4-two-column", material: b4TwoColumnMaterial, readyBlockId: "b4_prompt_0", pages: 2, paperMm: { width: 364, height: 257 },
    fonts: [/^MPLUS1p-Regular$/, ...KATEX_FACES], thresholds: PAGE_PARITY_THRESHOLDS,
  },
  {
    name: "probe", material: () => parityProbeMaterial(), readyBlockId: "probe_heading", pages: 1, paperMm: { width: 210, height: 297 },
    fonts: [/^MPLUS1p-Regular$/, ...KATEX_FACES], thresholds: PAGE_PARITY_THRESHOLDS,
  },
];

export interface ParityReference {
  images: Map<number, PageImage>;
  textRuns: Map<number, EditorTextRun[]>;
}

interface ReferencePage {
  width: number;
  height: number;
  editorChromeBoxes: RectBox[];
  regions: PageRegion[];
  runs: EditorTextRun[];
}

/** Positions to a hundredth of a CSS pixel, far below what the comparison can tell apart. */
const rounded = (_key: string, value: unknown) => typeof value === "number" ? Math.round(value * 100) / 100 : value;

export function writeReference(name: string, capture: ParityReference): void {
  const directory = path.join(REFERENCE_DIR, name);
  rmSync(directory, { recursive: true, force: true });
  mkdirSync(directory, { recursive: true });
  for (const [index, image] of [...capture.images.entries()].sort(([left], [right]) => left - right)) {
    writeFileSync(path.join(directory, `page-${index + 1}.png`), image.png);
    const page: ReferencePage = {
      width: image.width, height: image.height, editorChromeBoxes: image.editorChromeBoxes ?? [],
      regions: image.regions ?? [], runs: capture.textRuns.get(index) ?? [],
    };
    writeFileSync(path.join(directory, `page-${index + 1}.json`), `${JSON.stringify(page, rounded)}\n`);
  }
}

export async function readReference(name: string): Promise<ParityReference> {
  const directory = path.join(REFERENCE_DIR, name);
  const pages = readdirSync(directory).filter(file => /^page-\d+\.json$/u.test(file)).length;
  const reference: ParityReference = { images: new Map(), textRuns: new Map() };
  for (let index = 0; index < pages; index += 1) {
    const page = JSON.parse(readFileSync(path.join(directory, `page-${index + 1}.json`), "utf8")) as ReferencePage;
    const png = readFileSync(path.join(directory, `page-${index + 1}.png`));
    const picture = await loadImage(png);
    const canvas = createCanvas(page.width, page.height);
    const context = canvas.getContext("2d");
    context.drawImage(picture, 0, 0);
    reference.images.set(index, {
      pageIndex: index, width: page.width, height: page.height, rgba: context.getImageData(0, 0, page.width, page.height).data, png,
      editorChromeBoxes: page.editorChromeBoxes, regions: page.regions,
    });
    reference.textRuns.set(index, page.runs);
  }
  return reference;
}
