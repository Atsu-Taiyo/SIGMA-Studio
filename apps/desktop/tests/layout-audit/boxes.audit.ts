import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "@playwright/test";
import fc from "fast-check";
import { APP_ROOT, close, launch, openDocument, type Session } from "../docs-shots/harness";
import { auditPagination, EXCLUDED_SELECTOR, FRAGMENT_ROOT_SELECTOR } from "../e2e/pagination-audit";
import {
  captureEditorPages, comparePageImages, comparePageTextPositions, evaluatePageParity, inspectPdf,
  ORDERED_LIST_PARITY_THRESHOLDS, PAGE_PARITY_THRESHOLDS, waitForEditorSettled, type PageImage,
} from "../electron/pdf-parity-metrics";
import { openPdfPreview, savePdfFromPreview } from "../electron/pdf-parity-session";
import { boxCaseArbitrary, COLUMN_GAP_MM, hasOrderedList, manualBreakIds, MARGIN_MM, PAGE_WIDTH_MM, shapeOf, toMaterial, type BoxCase } from "./box-case";
import { checkFrameEdges, checkOverflow, checkOverlap, paginationIssues, parityIssues, PDF_EDGE_SCALE, setAsideCrossedText, type BoxIssue, type Picture } from "./box-checks";
import { measureBoxes } from "./box-measure";
import { RULE_SOURCES } from "./design-rules";
import { findingId, mergeFindings, runDir, writePart, type Finding, type Occurrence } from "./findings";

/**
 * The box detector. fast-check generates materials of boxes, problems, page breaks (automatic and
 * manual), fractions, long formulas, long text, lists and figures; each is opened in the real app and
 * checked: frames drawn piece by piece as MISS.md says, nothing past a frame, a column or the page,
 * nothing drawn over anything else, the pagination audit, and the saved PDF against the editor
 * (PAGE_PARITY_THRESHOLDS, the bar `pdf-editor-parity.spec.ts` holds the app's PDF to).
 *
 * First every case is checked once. Then, for every kind of failure seen for the first time, fast-check
 * shrinks the first case that showed it to the smallest material that still shows it, which is saved.
 */
const PREPARED = existsSync(path.join(APP_ROOT, "dist-electron/main.cjs")) && existsSync(path.join(APP_ROOT, "out/index.html"));
const DIR = runDir();
const BOX_DIR = path.join(DIR, "boxes");
const CASES = Number(process.env.SIGMA_LAYOUT_AUDIT_CASES ?? 30);
const SEED = Number(process.env.SIGMA_LAYOUT_AUDIT_SEED ?? 20261221);
const SHRINK_MS = Number(process.env.SIGMA_LAYOUT_AUDIT_SHRINK_MS ?? 240_000);
const WITH_PDF = process.env.SIGMA_LAYOUT_AUDIT_PDF !== "0";
const FAKE = process.env.SIGMA_LAYOUT_AUDIT_FAKE_BREAK;

const keyOf = (issue: BoxIssue) => `${issue.rule}:${issue.kind}${issue.rule === "frame-edge" ? `@${issue.surface}` : ""}`;

interface Evaluation { issues: BoxIssue[]; editor: Map<number, PageImage>; pdf: Map<number, PageImage>; pages: number }

/**
 * The app's idle invitations (the GitHub Star prompt) open over the editor in a long run, and the parity
 * capture stops under them. Escape closes one for the rest of the session; the case is measured again.
 */
async function evaluate(session: Session, model: BoxCase, label: string, pdf: boolean): Promise<Evaluation> {
  try {
    return await evaluateOnce(session, model, label, pdf);
  } catch (error) {
    if (!String(error).includes("A dialog covers the editor")) throw error;
    await session.page.keyboard.press("Escape");
    return evaluateOnce(session, model, label, pdf);
  }
}

async function evaluateOnce(session: Session, model: BoxCase, label: string, pdf: boolean): Promise<Evaluation> {
  const { page, app } = session;
  const material = toMaterial(model, `枠の検査 ${label}`);
  const columnGeometry = {
    marginLeftMm: MARGIN_MM, columnCount: model.columns, columnGapMm: COLUMN_GAP_MM,
    columnWidthMm: (PAGE_WIDTH_MM - MARGIN_MM * 2 - COLUMN_GAP_MM * (model.columns - 1)) / model.columns,
  };
  await openDocument(session, material);
  const pages = await waitForEditorSettled(page);
  if (FAKE) await page.addStyleTag({ content: FAKE });
  const paged = await auditPagination(page, { marginTopMm: MARGIN_MM, marginBottomMm: MARGIN_MM, pageHeightMm: model.pageHeightMm, ...columnGeometry, manualBreakBlockIds: manualBreakIds(material) });
  const issues: BoxIssue[] = paginationIssues(paged.violations);
  const measurement = await page.evaluate(measureBoxes, {
    excluded: EXCLUDED_SELECTOR, fragmentRoots: FRAGMENT_ROOT_SELECTOR, marginsMm: { top: MARGIN_MM, right: MARGIN_MM, bottom: MARGIN_MM, left: MARGIN_MM },
    columns: model.columns, columnGapMm: COLUMN_GAP_MM,
  });
  const overlaps = checkOverlap(measurement);
  issues.push(...checkOverflow(measurement), ...overlaps);
  const indices = Array.from({ length: pages }, (_, index) => index);
  const editor = await captureEditorPages(page, indices, { captureImages: true });
  issues.push(...checkFrameEdges(measurement.frames, editor.images, "editor"));

  const pdfImages = new Map<number, PageImage>();
  const pdfDetails = new Map<number, Picture>();
  if (pdf) {
    const file = path.join(BOX_DIR, "_last.pdf");
    mkdirSync(BOX_DIR, { recursive: true });
    await openPdfPreview(page);
    await savePdfFromPreview(app, page, file);
    const inspection = await inspectPdf(readFileSync(file), { detailScale: PDF_EDGE_SCALE });
    if (inspection.pageCount !== pages) {
      issues.push({ rule: "pdf-page-count", kind: "page-count", severity: "high", page: 0, property: "pages", value: inspection.pageCount, expected: pages, deviation: Math.abs(inspection.pageCount - pages), unit: "count", detail: `the editor has ${pages} pages, the PDF ${inspection.pageCount}`, surface: "pdf" });
    }
    const thresholds = hasOrderedList(model) ? ORDERED_LIST_PARITY_THRESHOLDS : PAGE_PARITY_THRESHOLDS;
    for (const index of indices) {
      const pdfPage = inspection.pages[index];
      const editorImage = editor.images.get(index);
      if (!pdfPage?.image || !editorImage) continue;
      pdfImages.set(index, pdfPage.image);
      if (pdfPage.detail) pdfDetails.set(index, pdfPage.detail);
      const text = setAsideCrossedText(comparePageTextPositions(index, editor.textRuns.get(index) ?? [], pdfPage.textItems), overlaps.filter((issue) => issue.page === index));
      const verdict = evaluatePageParity(comparePageImages(editorImage, pdfPage.image), text.textDiff, thresholds);
      issues.push(...text.issues, ...parityIssues(verdict.failures, index));
    }
    issues.push(...checkFrameEdges(measurement.frames, pdfDetails, "pdf"));
  }
  return { issues, editor: editor.images, pdf: pdfImages, pages };
}

function save(name: string, image: PageImage | undefined): string | undefined {
  if (!image) return undefined;
  mkdirSync(BOX_DIR, { recursive: true });
  writeFileSync(path.join(BOX_DIR, name), image.png);
  return `boxes/${name}`;
}

test.describe.configure({ mode: "serial" });

test("boxes, problems and page breaks lay out without breaking (property-based)", async () => {
  test.skip(!PREPARED, "Build Electron and the static renderer first (pnpm run electron:prepare).");
  test.setTimeout(0);
  mkdirSync(BOX_DIR, { recursive: true });
  const session = await launch(() => undefined, { args: ["--force-device-scale-factor=1", "--force-color-profile=srgb"] });
  const models = fc.sample(boxCaseArbitrary, { seed: SEED, numRuns: CASES });
  const firstSeen = new Map<string, { index: number; issue: BoxIssue }>();
  const seenIn = new Map<string, { index: number; issue: BoxIssue; editor?: string; pdf?: string }[]>();
  const errors: { index: number; error: string }[] = [];
  const caseLog: { index: number; shape: string; pages: number; issues: number; ms: number }[] = [];
  try {
    for (const [index, model] of models.entries()) {
      const started = Date.now();
      try {
        const result = await evaluate(session, model, `#${index}`, WITH_PDF);
        caseLog.push({ index, shape: shapeOf(model), pages: result.pages, issues: result.issues.length, ms: Date.now() - started });
        const counts: Record<string, number> = {};
        for (const issue of result.issues) counts[keyOf(issue)] = (counts[keyOf(issue)] ?? 0) + 1;
        console.log(`[layout-audit] case ${index}: ${JSON.stringify(counts)}`);
        for (const issue of result.issues) {
          const key = keyOf(issue);
          if (!firstSeen.has(key)) firstSeen.set(key, { index, issue });
          const list = seenIn.get(key) ?? [];
          if (list.length < 5 && !list.some((entry) => entry.index === index)) {
            list.push({ index, issue, editor: save(`case-${index}-p${issue.page + 1}-editor.png`, result.editor.get(issue.page)), pdf: save(`case-${index}-p${issue.page + 1}-pdf.png`, result.pdf.get(issue.page)) });
          }
          seenIn.set(key, list);
        }
      } catch (error) {
        // A case the app could not open or save is reported on its own, not hidden.
        errors.push({ index, error: String(error instanceof Error ? error.message : error).replace(/\u001b\[\d+m/g, "").split("\n").slice(0, 3).join(" ").slice(0, 400) });
        caseLog.push({ index, shape: shapeOf(model), pages: 0, issues: -1, ms: Date.now() - started });
        await session.page.keyboard.press("Escape").catch(() => undefined);
      }
      console.log(`[layout-audit] case ${index + 1}/${CASES}: ${caseLog.at(-1)!.issues} issues in ${caseLog.at(-1)!.ms}ms`);
    }

    const findings: Finding[] = [];
    for (const [key, { index }] of firstSeen) {
      const needsPdf = key.startsWith("pdf-") || key.endsWith("@pdf");
      let last: Evaluation | undefined;
      const result = SHRINK_MS <= 0 ? { counterexample: null, numShrinks: 0, interrupted: false } : await fc.check(fc.asyncProperty(boxCaseArbitrary, async (model) => {
        try {
          last = await evaluate(session, model, "shrink", needsPdf);
          return !last.issues.some((issue) => keyOf(issue) === key);
        } catch {
          // A smaller case the app cannot open is not the same failure.
          await session.page.keyboard.press("Escape").catch(() => undefined);
          return true;
        }
      }), { seed: SEED, path: String(index), numRuns: CASES, interruptAfterTimeLimit: SHRINK_MS });
      const minimal = (result.counterexample?.[0] ?? models[index]!) as BoxCase;
      // Look once more at the smallest case, for its pictures and numbers.
      const final = await evaluate(session, minimal, "minimal", needsPdf).catch(() => last);
      const issue = final?.issues.find((candidate) => keyOf(candidate) === key) ?? firstSeen.get(key)!.issue;
      const shape = shapeOf(minimal);
      const id = findingId("box", issue.rule, `${key}|${shape}`);
      const stem = id.replace(/[^A-Za-z0-9-]/g, "_");
      writeFileSync(path.join(BOX_DIR, `${stem}.sigma`), JSON.stringify(toMaterial(minimal, `最小の例 ${id}`), null, 2));
      writeFileSync(path.join(BOX_DIR, `${stem}.model.json`), JSON.stringify(minimal, null, 2));
      const occurrence = (where: string, picked: BoxIssue, picture?: string): Occurrence => ({
        where, title: where, screenshot: picture, rect: picked.rect, text: picked.detail,
        measure: { property: picked.property, value: picked.value, expected: picked.expected, deviation: picked.deviation, unit: picked.unit },
      });
      findings.push({
        id, detector: "box", rule: issue.rule, severity: issue.severity, summary: `${key}: ${issue.detail}`, signature: `${key}|${shape}`,
        source: RULE_SOURCES[issue.rule] ?? "",
        occurrences: [
          occurrence(`最小の例 (${result.numShrinks} 回縮めた${result.interrupted ? "、時間切れ" : ""})`, issue, save(`${stem}-${issue.surface === "pdf" ? "pdf" : "editor"}.png`, (issue.surface === "pdf" ? final?.pdf : final?.editor)?.get(issue.page))),
          ...(seenIn.get(key) ?? []).map((entry) => occurrence(`case #${entry.index}`, entry.issue, entry.issue.surface === "pdf" ? entry.pdf : entry.editor)),
        ],
        minimal: { material: `boxes/${stem}.sigma`, model: `boxes/${stem}.model.json`, seed: SEED, shrinks: result.numShrinks },
      });
      console.log(`[layout-audit] shrunk ${key} to ${shape} (${result.numShrinks} steps)`);
    }
    writePart(DIR, "boxes", mergeFindings(findings), { seed: SEED, cases: CASES, pdf: WITH_PDF, errors, caseLog });
  } finally {
    await close(session);
  }
});

