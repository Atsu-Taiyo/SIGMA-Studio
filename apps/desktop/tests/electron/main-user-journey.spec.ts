import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PDFDocument } from "pdf-lib";
import { _electron as electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { handleSessionPrompts } from "./session-prompts";

const APP_ROOT = path.resolve(__dirname, "../..");
const PREPARED = existsSync(path.join(APP_ROOT, "dist-electron/main.cjs")) && existsSync(path.join(APP_ROOT, "out/index.html"));
const TITLE = "検証 二次関数の演習";
const BODY = "放物線 y=x^2 の頂点を求めよ。";
const MM_TO_PT = 72 / 25.4;

type LibraryFile = { fileId: string; title: string; documentPath: string; deletedAt?: string };
type SavedDocument = { metadata: { title: string }; content: unknown[]; pageLayout?: { pageSize?: { widthMm: number; heightMm: number } } };

function textOf(node: unknown): string {
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (!node || typeof node !== "object") return "";
  const value = node as Record<string, unknown>;
  if (value.type === "text") return String(value.text ?? "");
  return ["children", "content", "blocks"].map((key) => textOf(value[key])).join("");
}

/** The materials as the app left them on disk: the library and each material's own file, read without the app. */
function savedMaterials(profile: string): { file: LibraryFile; document: SavedDocument }[] {
  const data = path.join(profile, "data");
  const library = JSON.parse(readFileSync(path.join(data, "library.json"), "utf8")) as { files: LibraryFile[] };
  return library.files.filter((file) => !file.deletedAt).map((file) => ({
    file, document: JSON.parse(readFileSync(path.join(data, file.documentPath), "utf8")) as SavedDocument,
  }));
}

async function launch(profile: string, files: string[] = []): Promise<{ app: ElectronApplication; page: Page }> {
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.SIGMA_STUDIO_DEV_SERVER_URL;
  Object.assign(env, { SIGMA_STUDIO_USER_DATA_DIR: profile, SIGMA_COLLABORATION_URL: "", SIGMA_SUPABASE_URL: "", SIGMA_SUPABASE_ANON_KEY: "" });
  const app = await electron.launch({ args: [APP_ROOT, ...files], cwd: APP_ROOT, env });
  const page = await app.firstWindow({ timeout: 60_000 });
  await handleSessionPrompts(page);
  await page.waitForFunction(() => Boolean(window.desktopAPI?.storage));
  await expect(page.locator(".startup-splash")).toBeHidden({ timeout: 60_000 });
  return { app, page };
}

/** Answer the next native save dialog with `filePath`, and remember the name the app proposed. */
async function answerSaveDialog(app: ElectronApplication, filePath: string): Promise<void> {
  await app.evaluate(({ dialog }, target) => {
    const state = globalThis as { __journeyProposedNames?: string[] };
    state.__journeyProposedNames ??= [];
    dialog.showSaveDialog = (async (...args: unknown[]) => {
      const options = (args.length > 1 ? args[1] : args[0]) as { defaultPath?: string } | undefined;
      state.__journeyProposedNames!.push(options?.defaultPath ?? "");
      return { canceled: false, filePath: target };
    }) as typeof dialog.showSaveDialog;
  }, filePath);
}

async function lastProposedName(app: ElectronApplication): Promise<string> {
  const names = await app.evaluate(() => (globalThis as { __journeyProposedNames?: string[] }).__journeyProposedNames ?? []);
  return path.basename(names.at(-1) ?? "");
}

async function openExportMenu(page: Page, item: string): Promise<void> {
  await page.getByRole("button", { name: "ファイル", exact: true }).click();
  await page.getByRole("menuitem", { name: "エクスポート" }).hover();
  await page.getByRole("menuitem", { name: item, exact: true }).click();
}

const body = (page: Page) => page.locator(".page-flow .ProseMirror").first();

/**
 * The main journey a teacher takes, driven only through what they click and type: make a material,
 * name it and write in it, quit and come back, find it on the workspace screen, hand it on as a
 * .sigma file and as a PDF, and open that .sigma file on another PC. Each step is checked on screen
 * and in the files the app wrote. Only the native save dialog is answered by the test.
 * (`.agents/skills/verify-sigma-studio/features/create-save-reopen.md` is the same journey for a person.)
 */
test("a new material is written, survives a restart, is found again, and leaves the PC as .sigma and PDF", async ({}, testInfo) => {
  test.skip(!PREPARED, "Build Electron and the static renderer first (pnpm run electron:prepare).");
  test.setTimeout(300_000);
  const profile = mkdtempSync(path.join(tmpdir(), "sigma-main-journey-"));
  const otherPC = mkdtempSync(path.join(tmpdir(), "sigma-main-journey-other-"));
  const output = mkdtempSync(path.join(tmpdir(), "sigma-main-journey-out-"));
  for (const directory of [profile, otherPC]) {
    mkdirSync(path.join(directory, "data"), { recursive: true });
    writeFileSync(path.join(directory, "data/settings.json"), JSON.stringify({ uiLocale: "ja" }));
  }
  let session: { app: ElectronApplication; page: Page } | undefined;
  try {
    session = await launch(profile);
    let { app, page } = session;
    await page.evaluate(() => localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true })));

    // 1. Make a material with the 新規教材 button; the dialog says where it went.
    await page.getByRole("button", { name: "新規教材", exact: true }).click();
    const created = page.getByRole("dialog", { name: "教材を作成しました" });
    await expect(created).toContainText("マイ教材");
    await created.getByRole("button", { name: "閉じる", exact: true }).click();
    await expect(created).toBeHidden();

    // 2. Name it and write in it; it is saved without being asked.
    const title = page.getByRole("textbox", { name: "教材タイトル" });
    await title.fill(TITLE);
    await title.press("Enter");
    await expect(page.getByRole("tab", { name: TITLE })).toBeVisible();
    await body(page).click();
    await page.keyboard.type(BODY);
    await expect(page.getByText("このPCに自動保存済み")).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => savedMaterials(profile).filter(({ file }) => file.title === TITLE).map(({ document }) => textOf(document.content)), { timeout: 30_000 })
      .toEqual([BODY]);
    await page.screenshot({ path: testInfo.outputPath("01-written.png") });

    // 3. Quit the way the user does and start again: the material is still open and still says the same.
    await app.close();
    session = await launch(profile);
    ({ app, page } = session);
    await expect(page.getByRole("tab", { name: TITLE })).toBeVisible();
    await expect(body(page)).toContainText(BODY);
    expect(savedMaterials(profile).filter(({ file }) => file.title === TITLE)).toHaveLength(1);
    await page.screenshot({ path: testInfo.outputPath("02-after-restart.png") });

    // 4. Find it on the workspace screen and open it from there.
    await page.getByRole("button", { name: "ワークスペース", exact: true }).and(page.locator(".workspace-open-button")).click();
    const row = page.getByRole("row", { name: new RegExp(`^${TITLE}`) });
    await expect(row).toBeVisible({ timeout: 30_000 });
    await page.screenshot({ path: testInfo.outputPath("03-workspace.png") });
    await row.dblclick();
    await expect(body(page)).toContainText(BODY, { timeout: 60_000 });

    // 5. Hand it on as a .sigma file. The app proposes the material's name.
    const sigmaFile = path.join(output, "書き出した教材.sigma");
    await answerSaveDialog(app, sigmaFile);
    await openExportMenu(page, "sigmaファイルをエクスポート");
    await expect(page.getByText(/^保存しました: /)).toBeVisible({ timeout: 30_000 });
    expect(await lastProposedName(app)).toBe(`${TITLE}.sigma`);
    const exported = JSON.parse(readFileSync(sigmaFile, "utf8")) as SavedDocument;
    expect(exported.metadata.title).toBe(TITLE);
    expect(textOf(exported.content)).toBe(BODY);

    // 6. Hand it on as a PDF: one page of the material's paper, saved where the user chose.
    await openExportMenu(page, "PDFを書き出し");
    const preview = page.getByRole("dialog", { name: "PDFプレビュー" });
    await expect(preview.locator('.paged-surface[data-paged-surface-state="ready"]')).toBeVisible({ timeout: 60_000 });
    await expect(preview).toContainText(BODY);
    const pdfFile = path.join(output, "書き出した教材.pdf");
    await answerSaveDialog(app, pdfFile);
    await preview.getByRole("button", { name: "PDF保存", exact: true }).click();
    const saved = page.getByRole("dialog", { name: "PDFを保存しました" });
    await expect(saved).toBeVisible({ timeout: 60_000 });
    // The done dialog is a modal on top of the preview and hides it from the accessibility tree;
    // closing it brings the preview back, without an error notice.
    await saved.getByRole("button", { name: "閉じる", exact: true }).click();
    await expect(preview).toBeVisible();
    await expect(preview.getByRole("alert")).toHaveCount(0);
    expect(await lastProposedName(app)).toBe(`${TITLE}.pdf`);
    const pdf = await PDFDocument.load(readFileSync(pdfFile));
    expect(pdf.getPageCount()).toBe(1);
    const paper = savedMaterials(profile).find(({ file }) => file.title === TITLE)?.document.pageLayout?.pageSize;
    expect(paper).toBeDefined();
    const { width, height } = pdf.getPage(0).getSize();
    expect(width).toBeCloseTo(paper!.widthMm * MM_TO_PT, 0);
    expect(height).toBeCloseTo(paper!.heightMm * MM_TO_PT, 0);
    await app.close();
    session = undefined;

    // 7. Another PC opens the .sigma file from the OS: it becomes a material of its own, named after the file.
    const sigmaBytes = readFileSync(sigmaFile);
    session = await launch(otherPC, [sigmaFile]);
    ({ app, page } = session);
    await expect(page.getByRole("tab", { name: "書き出した教材" })).toBeVisible({ timeout: 60_000 });
    await expect(body(page)).toContainText(BODY);
    await expect.poll(() => savedMaterials(otherPC).filter(({ document }) => textOf(document.content) === BODY).length, { timeout: 30_000 }).toBe(1);
    expect(readFileSync(sigmaFile).equals(sigmaBytes)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath("04-opened-elsewhere.png") });
  } finally {
    await session?.app.close();
    for (const directory of [profile, otherPC, output]) rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
