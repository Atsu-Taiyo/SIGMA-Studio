import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { _electron as electron, expect, test } from "@playwright/test";
import { waitForPagedSurfaceSettled } from "../e2e/paged-surface";
import JSZip from "jszip";
import { PDFDocument } from "pdf-lib";
import type { SigmaDocument } from "@/features/document";

const root = path.resolve(__dirname, "../..");

test("exports editable Japanese and math at the settled locations on both B4 pages", async ({}, testInfo) => {
  test.skip(!existsSync(path.join(root, "dist-electron/main.cjs")), "Build the desktop app first");
  const profile = mkdtempSync(path.join(tmpdir(), "sigma-tex-export-"));
  const output = testInfo.outputPath("lesson.zip");
  const document: SigmaDocument = {
    version: "2.0", docId: "editable-tex", metadata: { title: "数学の演習", texPreamble: String.raw`\newcommand{\squared}[1]{#1^2}` },
    content: [
      { id: "first", type: "paragraph", children: [
        { type: "text", text: "面積は50%です。", color: "#004499", marks: ["bold"] },
        { type: "mathInline", id: "formula", display: "inline", tex: String.raw`\frac{\squared{x}+1}{2}` },
      ] },
      { id: "next", type: "paragraph", pagination: { break: true }, children: [
        { type: "text", text: "次の問題を解きなさい。", fontFamily: '"Noto Serif JP", serif' },
        { type: "mathInline", id: "web_formula", display: "inline", tex: String.raw`\htmlStyle{color:red}{b}+3` },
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
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  env.SIGMA_STUDIO_USER_DATA_DIR = profile;
  delete env.SIGMA_STUDIO_DEV_SERVER_URL;
  if (env.SIGMA_STUDIO_E2E_BASE_URL) env.SIGMA_STUDIO_DEV_SERVER_URL = env.SIGMA_STUDIO_E2E_BASE_URL;
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({ args: [root], cwd: root, env });
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => Boolean(window.desktopAPI?.storage));
    const fileId = await page.evaluate(async doc => {
      localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true }));
      await window.desktopAPI!.settings!.setUiLocale!("ja");
      const storage = window.desktopAPI!.storage;
      const { file } = await storage.createFileFromDocument({ document: doc });
      await storage.saveWorkspace({ openFileIds: [file.fileId], activeFileId: file.fileId });
      return file.fileId;
    }, document);
    await page.reload();
    await expect(page.locator('.page-flow [data-id="formula"]').first()).toBeVisible();
    await page.getByRole("button", { name: "ファイル", exact: true }).click();
    await page.getByRole("menuitem", { name: "エクスポート" }).hover();
    await page.getByRole("menuitem", { name: "TeXを書き出し" }).click();
    await waitForPagedSurfaceSettled(page);
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, output);
    await page.getByRole("dialog", { name: "TeXプレビュー" }).getByRole("button", { name: "TeXを保存（ZIP）" }).click();
    await expect(page.getByRole("dialog", { name: "TeXを保存しました" })).toBeVisible({ timeout: 60_000 });
    const zip = await JSZip.loadAsync(readFileSync(output));
    const first = await zip.file("pages/page-001.tex")!.async("string");
    expect(first).toContain(String.raw`面積は50\%です。`);
    expect(first).toContain(String.raw`\frac{\SigmaUsersquared{x}+1}{2}`);
    expect(first).not.toContain("次の問題");
    const next = await zip.file("pages/page-002.tex")!.async("string");
    expect(next).toContain("次の問題を解きなさい。");
    expect(next).not.toContain("面積は");
    const replacement = Object.keys(zip.files).find(name => /^formulas\/.+\.tex$/.test(name))!;
    expect(next).toContain(replacement);
    expect(await zip.file(replacement)!.async("string")).toContain(String.raw`% \htmlStyle{color:red}{b}+3`);
    for (const name of ["reference.pdf", "artwork.pdf"]) {
      const pdf = await PDFDocument.load(await zip.file(name)!.async("uint8array"));
      expect(pdf.getPageCount()).toBe(2);
      expect(pdf.getPage(0).getWidth()).toBeCloseTo(364 * 72 / 25.4);
    }
    // Compare with a separate normal PDF export from the same saved material.
    await page.getByRole("dialog", { name: "TeXを保存しました" }).getByRole("button", { name: "閉じる" }).click();
    await page.getByRole("dialog", { name: "TeXプレビュー" }).getByRole("button", { name: "閉じる" }).click();
    await page.getByRole("button", { name: "ファイル", exact: true }).click();
    await page.getByRole("menuitem", { name: "エクスポート" }).hover();
    await page.getByRole("menuitem", { name: "PDFを書き出し" }).click();
    await waitForPagedSurfaceSettled(page);
    const pdfOutput = testInfo.outputPath("lesson.pdf");
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, pdfOutput);
    await page.getByRole("dialog", { name: "PDFプレビュー" }).getByRole("button", { name: "PDF保存", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "PDFを保存しました" })).toBeVisible();
    const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const textPages = async (bytes: Uint8Array) => {
      const loading = getDocument({ data: bytes, verbosity: 0 });
      try {
        const pdf = await loading.promise;
        return await Promise.all(Array.from({ length: pdf.numPages }, async (_, index) => {
          const pg = await pdf.getPage(index + 1);
          return (await pg.getTextContent()).items.flatMap(item => "str" in item ? [{ str: item.str, transform: item.transform }] : []);
        }));
      } finally { await loading.destroy(); }
    };
    const actualPdf = await textPages(Uint8Array.from(readFileSync(pdfOutput)));
    expect(await textPages(await zip.file("reference.pdf")!.async("uint8array"))).toEqual(actualPdf);
    expect((await textPages(await zip.file("artwork.pdf")!.async("uint8array"))).flat().map(item => item.str).join(""))
      .not.toMatch(/面積|次の問題/);
    const compiler = process.env.SIGMA_STUDIO_TEST_LUALATEX;
    if (compiler) {
      const project = path.join(profile, "tex");
      for (const entry of Object.values(zip.files)) {
        if (entry.dir) continue;
        const filename = path.join(project, entry.name);
        mkdirSync(path.dirname(filename), { recursive: true });
        writeFileSync(filename, await entry.async("nodebuffer"));
      }
      const compile = async () => {
        execFileSync(compiler, ["-halt-on-error", "-interaction=nonstopmode", "main.tex"], { cwd: project });
        return textPages(Uint8Array.from(readFileSync(path.join(project, "main.pdf"))));
      };
      const original = await compile();
      expect(original.map(pg => pg.map(item => item.str))).toEqual(actualPdf.map(pg => pg.map(item => item.str)));
      const filename = path.join(project, "pages/page-001.tex");
      writeFileSync(filename, first.replace("面積は50", "答えは75").replace("+1", "+987"));
      const edited = await compile();
      const text = edited[0].map(item => item.str).join("");
      expect(text).toContain("答えは75%");
      expect(text).toContain("987");
      expect(text).not.toContain("面積は50");
      expect(edited[1]).toEqual(original[1]);
      writeFileSync(path.join(project, replacement), String.raw`\(87654\)` + "\n");
      const replaced = await compile();
      expect(replaced[1].map(item => item.str).join("")).toContain("87654");
    }
    expect((await page.evaluate(id => window.desktopAPI!.storage.loadDocument(id), fileId))!.content).toEqual(document.content);
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
