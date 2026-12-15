import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { _electron as electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { waitForPagedSurfaceSettled } from "../e2e/paged-surface";
import { chargedStructures } from "../helpers/charged-structures";
import { inspectPdf } from "./pdf-parity-metrics";
import { methanol } from "../helpers/chemistry";
import JSZip from "jszip";
import { PDFDocument } from "pdf-lib";
import type { SigmaDocument } from "@/features/document";
import {
  FALLBACK_FORMULAS, SAMPLE_ADDED_FONT_FAMILY, SAMPLE_ADDED_FONT_ID, SAMPLE_TITLE, texExportSampleMaterial,
} from "./tex-export.fixture";

const root = path.resolve(__dirname, "../..");
/**
 * The LuaLaTeX command, such as `lualatex`. The checks that compile the project are skipped without
 * it, and they are reported as skipped. CI sets it in the job that installs TeX Live, so a missing
 * compiler fails there instead of passing.
 */
const compiler = process.env.SIGMA_STUDIO_TEST_LUALATEX;
const COMPILER_MISSING = "Set SIGMA_STUDIO_TEST_LUALATEX to a lualatex command to compile the exported project";
const ADDED_FONT_FILE = path.join(path.dirname(createRequire(path.join(root, "package.json")).resolve("katex/package.json")), "dist/fonts/KaTeX_Typewriter-Regular.ttf");

const raw = String.raw;
const twoPageMaterial: SigmaDocument = {
  version: "2.0", docId: "editable-tex", metadata: { title: "数学の演習", texPreamble: raw`\newcommand{\squared}[1]{#1^2}` },
  content: [
    { id: "first", type: "paragraph", children: [
      { type: "text", text: "面積は50%です。", color: "#004499", marks: ["bold"] },
      { type: "mathInline", id: "formula", display: "inline", tex: raw`\frac{\squared{x}+1}{2}` },
    ] },
    { id: "next", type: "paragraph", pagination: { break: true }, children: [
      { type: "text", text: "次の問題を解きなさい。", fontFamily: '"Noto Serif JP", serif' },
      { type: "mathInline", id: "web_formula", display: "inline", tex: raw`\htmlStyle{color:red}{b}+3` },
    ] },
  ],
  outputProfiles: { student: {}, teacher: {}, answerBook: {} },
  pageLayout: { preset: "B4", orientation: "landscape", pageSize: { widthMm: 364, heightMm: 257 },
    marginsMm: { top: 18, right: 17, bottom: 18, left: 17 }, flow: { type: "columns", columnCount: 1, columnGapMm: 8 },
    overlay: { overlaySnapshot: { version: 1, assets: {}, shapes: [{
      id: "diagram", type: "geo", x: 0, y: 0, anchor: { type: "block", blockId: "first", dx: 40, dy: 90 },
      props: { w: 65, h: 30, geo: "ellipse", fill: "none", color: "#ea1133", labelColor: "#111111", dash: "solid", size: "m" },
    }] } } },
};

type TextItem = { str: string; transform: number[] };

async function textPages(bytes: Uint8Array): Promise<TextItem[][]> {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const loading = getDocument({ data: bytes, verbosity: 0 });
  try {
    const pdf = await loading.promise;
    return await Promise.all(Array.from({ length: pdf.numPages }, async (_, index) => {
      const pg = await pdf.getPage(index + 1);
      return (await pg.getTextContent()).items.flatMap(item => "str" in item ? [{ str: item.str, transform: item.transform }] : []);
    }));
  } finally { await loading.destroy(); }
}

const joined = (page: TextItem[]) => page.map(item => item.str).join("");

/** Opens `material` in the desktop app with a fresh profile, as the only open material. */
async function openMaterial(material: SigmaDocument, readyId: string, options: { addedFont?: boolean } = {}) {
  test.skip(!existsSync(path.join(root, "dist-electron/main.cjs")), "Build the desktop app first");
  const profile = mkdtempSync(path.join(tmpdir(), "sigma-tex-export-"));
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  env.SIGMA_STUDIO_USER_DATA_DIR = profile;
  delete env.SIGMA_STUDIO_DEV_SERVER_URL;
  if (env.SIGMA_STUDIO_E2E_BASE_URL) env.SIGMA_STUDIO_DEV_SERVER_URL = env.SIGMA_STUDIO_E2E_BASE_URL;
  delete env.ELECTRON_RUN_AS_NODE;
  if (options.addedFont) {
    mkdirSync(path.join(profile, "data/fonts"), { recursive: true });
    copyFileSync(ADDED_FONT_FILE, path.join(profile, "data/fonts/added.ttf"));
    writeFileSync(path.join(profile, "data/settings.json"), JSON.stringify({ uiLocale: "ja", customFonts: [{
      id: SAMPLE_ADDED_FONT_ID, displayName: "Added", fileName: "added.ttf", cssFamily: SAMPLE_ADDED_FONT_FAMILY, importedAt: new Date(0).toISOString(),
    }] }));
  }
  const app = await electron.launch({ args: [root, "--force-device-scale-factor=1"], cwd: root, env });
  const page = await app.firstWindow();
  await page.waitForFunction(() => Boolean(window.desktopAPI?.storage));
  const fileId = await page.evaluate(async doc => {
    localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true }));
    await window.desktopAPI!.settings!.setUiLocale!("ja");
    const storage = window.desktopAPI!.storage;
    const { file } = await storage.createFileFromDocument({ document: doc });
    await storage.saveWorkspace({ openFileIds: [file.fileId], activeFileId: file.fileId });
    return file.fileId;
  }, material);
  await page.reload();
  await expect(page.locator(`.page-flow [data-id="${readyId}"]`).first()).toBeVisible({ timeout: 60_000 });
  const close = async () => {
    await app.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  };
  return { app, page, profile, fileId, close };
}

/** File > Export > TeX (or PDF), then save through a stand-in save dialog that answers `output`. */
async function exportFile(app: ElectronApplication, page: Page, format: "TeX" | "PDF", output: string) {
  await page.getByRole("button", { name: "ファイル", exact: true }).click();
  await page.getByRole("menuitem", { name: "エクスポート" }).hover();
  await page.getByRole("menuitem", { name: `${format}を書き出し` }).click();
  await waitForPagedSurfaceSettled(page);
  await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, output);
  const preview = page.getByRole("dialog", { name: `${format}プレビュー` });
  await preview.getByRole("button", { name: format === "TeX" ? "TeXを保存（ZIP）" : "PDF保存", exact: true }).click();
  const saved = page.getByRole("dialog", { name: `${format}を保存しました` });
  await expect(saved).toBeVisible({ timeout: 60_000 });
  await saved.getByRole("button", { name: "閉じる" }).click();
  await preview.getByRole("button", { name: "閉じる" }).click();
}

async function extract(zip: JSZip, directory: string) {
  for (const entry of Object.values(zip.files)) {
    if (entry.dir) continue;
    const filename = path.join(directory, entry.name);
    mkdirSync(path.dirname(filename), { recursive: true });
    writeFileSync(filename, await entry.async("nodebuffer"));
  }
}

/** Runs the command the README gives and reads the PDF it makes. */
async function compile(project: string) {
  try {
    execFileSync(compiler!, ["-halt-on-error", "-interaction=nonstopmode", "main.tex"], { cwd: project, stdio: "pipe" });
  } catch (error) {
    const log = existsSync(path.join(project, "main.log")) ? readFileSync(path.join(project, "main.log"), "utf8") : "";
    throw new Error(`LuaLaTeX failed: ${(error as Error).message}\n${log.split("\n").filter(line => line.startsWith("!")).join("\n")}`);
  }
  return textPages(Uint8Array.from(readFileSync(path.join(project, "main.pdf"))));
}

test("exports editable Japanese and math at the settled locations on both B4 pages", async ({}, testInfo) => {
  const material = structuredClone(twoPageMaterial);
  material.pageLayout!.overlay!.overlaySnapshot!.shapes.push({
    ...methanol, anchor: { type: "block", blockId: "first", dx: 180, dy: 90 },
  }, ...chargedStructures("first"));
  const { app, page, fileId, close } = await openMaterial(material, "formula");
  try {
    const output = testInfo.outputPath("lesson.zip");
    await exportFile(app, page, "TeX", output);
    const zip = await JSZip.loadAsync(readFileSync(output));
    const first = await zip.file("pages/page-001.tex")!.async("string");
    expect(first).toContain(raw`面積は50\%です。`);
    expect(first).toContain(raw`\frac{\SigmaUsersquared{x}+1}{2}`);
    expect(first).not.toContain("次の問題");
    const next = await zip.file("pages/page-002.tex")!.async("string");
    expect(next).toContain("次の問題を解きなさい。");
    expect(next).not.toContain("面積は");
    const replacement = Object.keys(zip.files).find(name => /^formulas\/.+\.tex$/.test(name))!;
    expect(next).toContain(replacement);
    expect(await zip.file(replacement)!.async("string")).toContain(raw`% \htmlStyle{color:red}{b}+3`);
    for (const name of ["reference.pdf", "artwork.pdf"]) {
      const pdf = await PDFDocument.load(await zip.file(name)!.async("uint8array"));
      expect(pdf.getPageCount()).toBe(2);
      expect(pdf.getPage(0).getWidth()).toBeCloseTo(364 * 72 / 25.4);
    }
    // Compare with a separate normal PDF export from the same saved material.
    const pdfOutput = testInfo.outputPath("lesson.pdf");
    await exportFile(app, page, "PDF", pdfOutput);
    expect(await textPages(await zip.file("reference.pdf")!.async("uint8array"))).toEqual(await textPages(Uint8Array.from(readFileSync(pdfOutput))));
    const artwork = await textPages(await zip.file("artwork.pdf")!.async("uint8array"));
    expect(joined(artwork.flat())).not.toMatch(/面積|次の問題/);
    const labels = joined(artwork[0]).replace(/\s/gu, "");
    expect(labels).toContain("H3COH");
    expect(labels).toContain("NHHHH+");
    expect(labels).toContain("OH−");
    // The ions are below the body text. Compare the pixels too, including non-text electron dots.
    const ionPixels = async (bytes: Uint8Array) => {
      const { pages } = await inspectPdf(bytes, { renderPageIndices: [0] });
      const { width, rgba } = pages[0].image!;
      return Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength).subarray(width * 4 * 300, width * 4 * 600);
    };
    const printed = await ionPixels(readFileSync(pdfOutput));
    expect(printed.some(channel => channel < 128)).toBe(true);
    expect(printed.equals(await ionPixels(await zip.file("artwork.pdf")!.async("uint8array")))).toBe(true);
    expect(first).not.toContain("H3COH");
    expect((await page.evaluate(id => window.desktopAPI!.storage.loadDocument(id), fileId))!.content).toEqual(twoPageMaterial.content);
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
  } finally {
    await close();
  }
});

test("exports the whole page as editable text also from an export window shorter than the paper", async ({}, testInfo) => {
  const material = structuredClone(twoPageMaterial);
  material.content = Array.from({ length: 40 }, (_, index) => ({
    id: `line-${index + 1}`, type: "paragraph" as const, children: [
      { type: "text" as const, text: `行${index + 1}の文です。` },
      { type: "mathInline" as const, id: `math-${index + 1}`, display: "inline" as const, tex: `x_{${index + 1}}` },
    ],
  }));
  material.pageLayout!.overlay!.overlaySnapshot!.shapes = [];
  const { app, page, close } = await openMaterial(material, "math-1");
  try {
    // Windows keeps a window within the screen, also the hidden one the export prints from (item 421).
    await app.evaluate(({ app: electronApp }) => {
      electronApp.on("browser-window-created", (_event, window) => window.setContentSize(window.getContentSize()[0], 300));
    });
    const output = testInfo.outputPath("lines.zip");
    await exportFile(app, page, "TeX", output);
    const zip = await JSZip.loadAsync(readFileSync(output));
    const reference = await textPages(await zip.file("reference.pdf")!.async("uint8array"));
    const lines = joined(reference[0]).match(/行\d+/gu) ?? [];
    // The page reaches well below the 300 px of the window.
    expect(lines.length).toBeGreaterThan(15);
    const first = await zip.file("pages/page-001.tex")!.async("string");
    for (const line of lines) {
      expect(first).toContain(`${line}の文です。`);
      expect(first).toContain(`x_{${line.slice(1)}}`);
    }
    expect(joined((await textPages(await zip.file("artwork.pdf")!.async("uint8array")))[0])).not.toMatch(/行\d/u);
  } finally {
    await close();
  }
});

test("LuaLaTeX compiles the exported project, and an edit re-typesets only its own page", async ({}, testInfo) => {
  test.skip(!compiler, COMPILER_MISSING);
  const { app, page, profile, close } = await openMaterial(twoPageMaterial, "formula");
  try {
    const output = testInfo.outputPath("lesson.zip");
    const pdfOutput = testInfo.outputPath("lesson.pdf");
    await exportFile(app, page, "TeX", output);
    await exportFile(app, page, "PDF", pdfOutput);
    const zip = await JSZip.loadAsync(readFileSync(output));
    const project = path.join(profile, "tex");
    await extract(zip, project);
    const actualPdf = await textPages(Uint8Array.from(readFileSync(pdfOutput)));
    const original = await compile(project);
    expect(original.map(pg => pg.map(item => item.str))).toEqual(actualPdf.map(pg => pg.map(item => item.str)));
    const first = await zip.file("pages/page-001.tex")!.async("string");
    writeFileSync(path.join(project, "pages/page-001.tex"), first.replace("面積は50", "答えは75").replace("+1", "+987"));
    const edited = await compile(project);
    expect(joined(edited[0])).toContain("答えは75%");
    expect(joined(edited[0])).toContain("987");
    expect(joined(edited[0])).not.toContain("面積は50");
    expect(edited[1]).toEqual(original[1]);
    const replacement = Object.keys(zip.files).find(name => /^formulas\/.+\.tex$/.test(name))!;
    writeFileSync(path.join(project, replacement), raw`\(87654\)` + "\n");
    const replaced = await compile(project);
    expect(joined(replaced[1])).toContain("87654");
  } finally {
    await close();
  }
});

test("LuaLaTeX compiles a material with every kind of content, as exported and with every page re-typeset", async ({}, testInfo) => {
  test.skip(!compiler, COMPILER_MISSING);
  test.setTimeout(240_000);
  const material = texExportSampleMaterial();
  const { app, page, profile, close } = await openMaterial(material, "m_fraction", { addedFont: true });
  try {
    const output = testInfo.outputPath("sample.zip");
    const pdfOutput = testInfo.outputPath("sample.pdf");
    await exportFile(app, page, "TeX", output);
    await exportFile(app, page, "PDF", pdfOutput);
    const zip = await JSZip.loadAsync(readFileSync(output));
    // Web-only and unfinished formulas keep their appearance and get a replacement file each.
    const replacements = Object.keys(zip.files).filter(name => /^formulas\/.+\.tex$/.test(name));
    expect(replacements).toHaveLength(Object.keys(FALLBACK_FORMULAS).length);
    const sources = await Promise.all(replacements.map(name => zip.file(name)!.async("string")));
    for (const tex of Object.values(FALLBACK_FORMULAS)) expect(sources.join("\n")).toContain(`% ${tex}`);
    const project = path.join(profile, "tex");
    await extract(zip, project);
    const actualPdf = await textPages(Uint8Array.from(readFileSync(pdfOutput)));
    expect(actualPdf.length).toBe(2);
    const asExported = await compile(project);
    expect(asExported.map(pg => pg.map(item => item.str))).toEqual(actualPdf.map(pg => pg.map(item => item.str)));

    // Typeset every page from its TeX source, as README.txt describes for \SigmaReuseLayoutfalse.
    const main = path.join(project, "main.tex");
    writeFileSync(main, readFileSync(main, "utf8").replace(raw`\SigmaReuseLayouttrue`, raw`\SigmaReuseLayoutfalse`));
    const retypeset = await compile(project);
    expect(retypeset.length).toBe(2);
    // Spaces are compared away: TeX draws none, and PDF readers guess them from the gaps.
    const [one, two] = retypeset.map(pg => joined(pg).replace(/\s+/g, ""));
    for (const expected of [SAMPLE_TITLE, "二次関数とベクトル", "面積は50%で、", "重要", "軸の方程式を求める。", "平方完成して",
      "次の関数の最小値を求めよ。", "明朝体の行。", "追加フォントAdded2026", "1/2ページ"]) {
      expect(one).toContain(expected);
    }
    expect(two).toContain("関数のグラフと立体");
    expect(two).toContain("2/2ページ");

    // Replace the formulas that kept their appearance. Until then each one shows a clip of reference.pdf,
    // whose page also carries the original text (hidden by the clip), so the text is read back only now.
    for (const [index, name] of replacements.entries()) writeFileSync(path.join(project, name), raw`\(${index + 7654}\)` + "\n");
    const replaced = (await compile(project)).map(pg => joined(pg).replace(/\s+/g, ""));
    expect(replaced[0]).toContain("7654");
    expect(replaced[0]).toContain("7655");
    // The body text moved from the artwork to TeX: it appears once, not twice.
    expect(replaced[0].split("二次関数とベクトル")).toHaveLength(2);
    expect(replaced[0].split("次の関数の最小値を求めよ。")).toHaveLength(2);
    expect(replaced[1]).toBe(two);
  } finally {
    await close();
  }
});
