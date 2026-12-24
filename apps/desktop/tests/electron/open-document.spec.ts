import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron, expect, test, type ElectronApplication } from "@playwright/test";
import type { SigmaDocument } from "@/features/document";
import { openImport, openOutput, pressImport, pressOutput } from "../e2e/paged-surface";
import { openMaterial } from "./open-material";
import { handleSessionPrompts } from "./session-prompts";

const APP_ROOT = path.resolve(__dirname, "../..");
const MAIN_ENTRY = path.join(APP_ROOT, "dist-electron/main.cjs");
const DEV_URL = process.env.SIGMA_STUDIO_DEV_SERVER_URL;
const PREPARED = existsSync(MAIN_ENTRY) && (Boolean(DEV_URL) || existsSync(path.join(APP_ROOT, "out/index.html")));
const BODY = ".page-flow .ProseMirror";

/** One figure which cannot be read. Opening leaves it out and says so. */
const BROKEN_FIGURE = { preset: "A4", overlay: { overlaySnapshot: { version: 1, assets: {}, shapes: [
  { id: "shape_broken", type: "", x: 10, y: 40, props: {} },
] } } };
const LEFT_OUT = "一部を除外して読み込みました";

function source(text: string): SigmaDocument {
  return {
    version: "2.0", docId: "shared-source-id", metadata: { title: "Original" },
    content: [{ type: "paragraph", id: "paragraph", children: [{ type: "text", text }] }],
    outputProfiles: { student: {}, teacher: {}, answerBook: {} },
  };
}

test("opens startup/second-instance/macOS files through real storage and preserves originals after editing and reload", async () => {
  test.skip(!PREPARED, "Build Electron and either the static renderer or a private development server first.");
  test.setTimeout(180_000);
  const root = mkdtempSync(path.join(os.tmpdir(), "sigma-os-open-"));
  const first = path.join(root, "起動 数学.sigma");
  const second = path.join(root, "既存 教材.sigma.json");
  const third = path.join(root, "追加 教材.sigmadoc.json");
  const fourth = path.join(root, "一覧から.sigma");
  const invalid = path.join(root, "invalid.sigma");
  const ordinary = path.join(root, "ordinary.json");
  const originals = [
    [first, JSON.stringify(source("STARTUP_CONTENT"))],
    [second, JSON.stringify(source("SECOND_CONTENT"))],
    [third, JSON.stringify(source("THIRD_CONTENT"))],
    [fourth, JSON.stringify(source("WORKSPACE_CONTENT"))],
    [invalid, "invalid JSON"], [ordinary, JSON.stringify({ unrelated: true })],
  ];
  for (const [filePath, data] of originals) writeFileSync(filePath, data);
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  delete env.ELECTRON_RUN_AS_NODE;
  env.SIGMA_STUDIO_USER_DATA_DIR = path.join(root, "profile");
  let app: ElectronApplication | undefined;
  try {
    // Playwright otherwise adds --no-sandbox on Linux. CI grants this exact
    // Electron executable userns permission so both real processes use it.
    app = await electron.launch({ args: [APP_ROOT, first, first, ordinary], cwd: APP_ROOT, env, chromiumSandbox: true });
    expect(await app.evaluate(({ app }) => app.commandLine.hasSwitch("no-sandbox"))).toBe(false);
    const page = await app.firstWindow();
    await expect(page.locator(BODY).first()).toContainText("STARTUP_CONTENT", { timeout: 90_000 });
    await expect(page.locator("[data-startup-splash]")).toHaveCount(0, { timeout: 30_000 });
    const filesBefore = await page.evaluate(() => window.desktopAPI!.storage.listFiles());
    expect(filesBefore.filter((file) => file.title === "起動 数学")).toHaveLength(1);
    expect(filesBefore.some((file) => file.title.includes("ordinary"))).toBe(false);
    const imported = filesBefore.find((file) => file.title === "起動 数学")!;
    expect(imported.docId).not.toBe("shared-source-id");
    const userData = await app.evaluate(({ app }) => app.getPath("userData"));
    expect(userData).toBe(env.SIGMA_STUDIO_USER_DATA_DIR);
    await page.locator(BODY).first().click();
    await page.keyboard.press("End");
    await page.keyboard.type(" EDIT_BEFORE_OPEN");

    // A real second process exercises Electron's lock and additionalData transport.
    // Playwright launches through cmd.exe on Windows; use the actual Electron
    // binary, not the test runner's shell wrapper, for the secondary process.
    const executable = await app.evaluate(() => process.execPath);
    await new Promise<void>((resolve, reject) => {
      const child = spawn(executable, [APP_ROOT, second, third], {
        cwd: root, env: { ...env, NODE_ENV: process.env.NODE_ENV }, stdio: ["ignore", "ignore", "pipe"],
      });
      let stderr = "";
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk: string) => { stderr = (stderr + chunk).slice(-16_384); });
      const timer = setTimeout(() => { child.kill(); reject(new Error(`Secondary launch did not exit\n${stderr}`)); }, 30_000);
      child.once("error", (error) => { clearTimeout(timer); reject(error); });
      child.once("close", (code, signal) => {
        clearTimeout(timer);
        if (code === 0) resolve();
        else reject(new Error(`Secondary exit ${code}, signal ${signal}\n${stderr}`));
      });
    });
    await expect(page.locator(BODY).first()).toContainText("THIRD_CONTENT");
    const files = await page.evaluate(() => window.desktopAPI!.storage.listFiles());
    expect(files.filter((file) => ["既存 教材", "追加 教材"].includes(file.title))).toHaveLength(2);
    const savedFirst = await page.evaluate((fileId) => window.desktopAPI!.storage.loadDocument(fileId), imported.fileId);
    expect(JSON.stringify(savedFirst)).toContain("EDIT_BEFORE_OPEN");
    const dataDir = await page.evaluate(() => window.desktopAPI!.storage.getDataDir());
    const workspace = JSON.parse(readFileSync(path.join(dataDir.path, "workspace.json"), "utf8"));
    for (const file of files.filter((file) => ["起動 数学", "既存 教材", "追加 教材"].includes(file.title))) {
      expect(workspace.openFileIds).toContain(file.fileId);
    }

    if (process.platform === "darwin") {
      // This tests the native event handler, not LaunchServices/Finder registration.
      await app.evaluate(({ app }, filePath) => { app.emit("open-file", { preventDefault() {} }, filePath); }, invalid);
      await expect.poll(() => page.evaluate(() => window.desktopAPI!.file.getPendingOpenDocument!())).toBeNull();
      await expect(page.locator(BODY).first()).toContainText("THIRD_CONTENT");
    }

    // The workspace screen must forward pending opens to the editor without consuming them.
    await page.goto(DEV_URL ? new URL("/workspace", DEV_URL).href : new URL("workspace.html", page.url()).href);
    await page.waitForLoadState("domcontentloaded");
    await app.evaluate(({ app }, filePath) => { app.emit("open-file", { preventDefault() {} }, filePath); }, fourth);
    await expect(page.locator(BODY).first()).toContainText("WORKSPACE_CONTENT");
    await page.reload();
    await expect(page.locator(BODY).first()).toContainText("WORKSPACE_CONTENT");
    expect(JSON.stringify(await page.evaluate((fileId) => window.desktopAPI!.storage.loadDocument(fileId), imported.fileId)))
      .toContain("EDIT_BEFORE_OPEN");
    await expect(page.locator('[data-testid="app-crash-screen"]')).toHaveCount(0);
    for (const [filePath, data] of originals) expect(readFileSync(filePath, "utf8")).toBe(data);
  } finally {
    await app?.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("keeps an unknown figure read-only through quit and only edits a confirmed copy", async ({}, testInfo) => {
  expect(PREPARED).toBe(true);
  test.setTimeout(180_000);
  const profile = testInfo.outputPath("profile");
  const original = testInfo.outputPath("図形の演習.sigma");
  const exported = testInfo.outputPath("copy.sigma");
  const raw = JSON.stringify({
    ...source("次の図を見て、問いに答えなさい。"),
    pageLayout: { preset: "A4", overlay: { overlaySnapshot: { version: 1, assets: {}, shapes: [
      { id: "shape_future", type: "futureDiagram", x: 10, y: 40, props: { formula: "unrecognized" } },
    ] } } },
  });
  writeFileSync(original, raw);
  const env: Record<string, string> = {
    ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)),
    SIGMA_STUDIO_USER_DATA_DIR: profile, SIGMA_STUDIO_CODEX_BIN: path.join(profile, "no-codex"),
    SIGMA_COLLABORATION_URL: "", SIGMA_SUPABASE_URL: "", SIGMA_SUPABASE_ANON_KEY: "",
  };
  delete env.ELECTRON_RUN_AS_NODE;
  const launch = () => electron.launch({ args: [APP_ROOT], cwd: APP_ROOT, env, chromiumSandbox: true });
  let app: ElectronApplication | undefined;
  try {
    app = await launch();
    const page = await app.firstWindow();
    await handleSessionPrompts(page);
    await expect(page.locator(BODY).first()).toBeVisible({ timeout: 60_000 });
    await page.evaluate(async () => {
      localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true }));
      await window.desktopAPI!.settings!.setUiLocale!("ja");
    });
    await page.reload();
    await expect(page.locator("[data-startup-splash]")).toHaveCount(0);
    await app.evaluate(({ dialog }, file) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [file] })) as typeof dialog.showOpenDialog;
    }, original);
    const importing = await openImport(page, "sigmaファイル");
    await importing.getByRole("button", { name: "新しい教材", exact: true }).click();
    await pressImport(importing);
    const message = /この版では表示できない種類の図.*読み取り専用.*更新/;
    await expect(page.getByRole("status").filter({ hasText: message })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "教材タイトル" })).toBeDisabled();
    const active = page.locator("[data-workspace-editor-file]:visible");
    const body = page.locator(`${BODY}:visible`).first();
    await expect(body).toContainText("次の図");
    const fileId = await active.getAttribute("data-workspace-editor-file");
    const managed = path.join(profile, "data", "documents", `${fileId}.sigmadoc.json`);
    const before = readFileSync(managed, "utf8");
    expect(before).toContain("futureDiagram");
    await page.screenshot({ path: testInfo.outputPath("read-only.png") });
    await body.click();
    await page.keyboard.type("ORIGINAL_EDIT");
    await page.keyboard.press("ControlOrMeta+s");
    await expect(body).not.toContainText("ORIGINAL_EDIT");
    const pdf = testInfo.outputPath("preview.pdf");
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath });
    }, pdf);
    const preview = await openOutput(page, "PDF");
    await expect(preview.getByTestId("figure-problems")).toContainText("図は出力されません");
    await pressOutput(preview);
    const saved = page.getByRole("dialog", { name: "PDFを保存しました" });
    await expect(saved.getByTestId("saved-figure-problems")).toContainText("図は出力されません", { timeout: 60_000 });
    expect(readFileSync(pdf).subarray(0, 5).toString()).toBe("%PDF-");
    await app.close();
    app = undefined;
    expect(readFileSync(managed, "utf8")).toBe(before);

    app = await launch();
    const reopened = await app.firstWindow();
    await handleSessionPrompts(reopened);
    await expect(reopened.getByRole("status").filter({ hasText: message })).toBeVisible({ timeout: 45_000 });
    await app.evaluate(({ dialog }, file) => {
      dialog.showSaveDialog = (async () => ({ canceled: false, filePath: file })) as typeof dialog.showSaveDialog;
    }, exported);
    const output = await openOutput(reopened, "sigmaファイル");
    await pressOutput(output);
    const confirmation = reopened.getByRole("dialog", { name: "一部の図を除いてコピーしますか？" });
    await expect(confirmation).toContainText("コピーに含まれません");
    await reopened.screenshot({ path: testInfo.outputPath("confirm-copy.png"), animations: "disabled" });
    await confirmation.getByRole("button", { name: "キャンセル" }).click();
    await expect(confirmation).toHaveCount(0);
    expect(existsSync(exported)).toBe(false);
    // Saying no comes back to the output dialog, which still has the format chosen.
    await pressOutput(output);
    await confirmation.getByRole("button", { name: "図を除いてコピー" }).click();
    await expect.poll(() => existsSync(exported) ? readFileSync(exported, "utf8") : "").toContain("次の図");
    expect(readFileSync(exported, "utf8")).not.toContain("futureDiagram");
    await reopened.getByRole("button", { name: "ファイル", exact: true }).click();
    await reopened.getByRole("menuitem", { name: "現在の教材を複製" }).click();
    await confirmation.getByRole("button", { name: "図を除いてコピー" }).click();
    const copy = reopened.locator("[data-workspace-editor-file]:visible");
    await expect(copy.getByRole("textbox", { name: "教材タイトル" })).toBeEnabled();
    await reopened.locator(`${BODY}:visible`).first().click();
    await reopened.keyboard.type("COPY_EDIT");
    const copyId = await copy.getAttribute("data-workspace-editor-file");
    expect(copyId).not.toBe(fileId);
    const copyPath = path.join(profile, "data", "documents", `${copyId}.sigmadoc.json`);
    await expect.poll(() => readFileSync(copyPath, "utf8")).toContain("COPY_EDIT");
    await app.close();
    app = undefined;
    expect(readFileSync(managed, "utf8")).toBe(before);
    expect(readFileSync(original, "utf8")).toBe(raw);
  } finally {
    await app?.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("取り込む in the workspace makes the material in the folder on view, and the editor keeps saying what was left out", async ({}, testInfo) => {
  expect(PREPARED).toBe(true);
  test.setTimeout(150_000);
  const profile = testInfo.outputPath("profile");
  const original = testInfo.outputPath("図のある演習.sigma");
  writeFileSync(original, JSON.stringify({ ...source("WORKSPACE_IMPORT"), pageLayout: BROKEN_FIGURE }));
  const env: Record<string, string> = {
    ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)),
    SIGMA_STUDIO_USER_DATA_DIR: profile, SIGMA_STUDIO_CODEX_BIN: path.join(profile, "no-codex"),
    SIGMA_COLLABORATION_URL: "", SIGMA_SUPABASE_URL: "", SIGMA_SUPABASE_ANON_KEY: "",
  };
  delete env.ELECTRON_RUN_AS_NODE;
  let app: ElectronApplication | undefined;
  try {
    app = await electron.launch({ args: [APP_ROOT], cwd: APP_ROOT, env, chromiumSandbox: true });
    const page = await app.firstWindow();
    await handleSessionPrompts(page);
    await expect(page.locator(BODY).first()).toBeVisible({ timeout: 60_000 });
    const folderId = await page.evaluate(async () => {
      localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true }));
      await window.desktopAPI!.settings!.setUiLocale!("ja");
      const { storage } = window.desktopAPI!;
      const current = await storage.getWorkspaceOverview();
      if (current.state !== "ready") throw new Error("No workspace");
      const made = await storage.createFolder(current.overview.activeWorkspaceId, "数学 I");
      if (made.state !== "ready") throw new Error("No folder");
      return made.overview.folders.find((folder) => folder.name === "数学 I")!.id;
    });
    await page.goto(DEV_URL ? new URL("/workspace", DEV_URL).href : new URL("workspace.html", page.url()).href);
    await page.locator(`.workspace-content [data-item-key="folder:${folderId}"]`).dblclick();
    await app.evaluate(({ dialog }, file) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [file] })) as typeof dialog.showOpenDialog;
    }, original);
    await page.getByRole("button", { name: "新規", exact: true }).click();
    await page.getByRole("menuitem", { name: "取り込む…", exact: true }).click();
    const importing = page.getByRole("dialog", { name: "取り込む", exact: true });
    await importing.getByRole("radio", { name: "sigmaファイル", exact: true }).click();
    await expect(importing.getByText("「数学 I」の新しい教材", { exact: true })).toBeVisible();
    await pressImport(importing);

    await expect(page.locator(BODY).first()).toContainText("WORKSPACE_IMPORT", { timeout: 60_000 });
    // The start-up's last word (「準備完了」) comes together with dropping the material from the address.
    await expect.poll(() => new URL(page.url()).searchParams.has("fileId")).toBe(false);
    await expect(page.locator(".save-state.warning")).toContainText(LEFT_OUT);
    const files = await page.evaluate(() => window.desktopAPI!.storage.listFiles());
    expect(files.filter((file) => file.title === "図のある演習")).toEqual([expect.objectContaining({ folderId })]);
  } finally {
    await app?.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("quitting after a managed document fails to open preserves its bytes and reopens after repair", async () => {
  expect(PREPARED, "Build Electron and either the static renderer or a private development server first.").toBe(true);
  test.setTimeout(150_000);
  const profile = mkdtempSync(path.join(os.tmpdir(), "sigma-managed-open-failure-"));
  const env: Record<string, string> = {
    ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)),
    SIGMA_STUDIO_USER_DATA_DIR: profile,
    SIGMA_STUDIO_CODEX_BIN: path.join(profile, "no-codex"),
    SIGMA_COLLABORATION_URL: "",
    SIGMA_SUPABASE_URL: "",
    SIGMA_SUPABASE_ANON_KEY: "",
  };
  delete env.ELECTRON_RUN_AS_NODE;
  const launch = () => electron.launch({ args: [APP_ROOT], cwd: APP_ROOT, env, chromiumSandbox: true });
  let app: ElectronApplication | undefined;
  try {
    app = await launch();
    const firstPage = await app.firstWindow();
    await expect(firstPage.locator("[data-startup-splash]")).toHaveCount(0);
    const seeded = await firstPage.evaluate(async (document) => {
      localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true }));
      await window.desktopAPI!.settings!.setUiLocale!("ja");
      const storage = window.desktopAPI!.storage;
      const { file } = await storage.createFileFromDocument({ document });
      await storage.saveWorkspace({ openFileIds: [file.fileId], activeFileId: file.fileId });
      return { dataDir: (await storage.getDataDir()).path, fileId: file.fileId };
    }, source("RECOVERED_BODY"));
    // Next launch must reopen this material, so the startup record has to name it before the app quits.
    await openMaterial(firstPage, seeded.fileId);
    await app.close();
    app = undefined;

    const filePath = path.join(seeded.dataDir, "documents", `${encodeURIComponent(seeded.fileId)}.sigmadoc.json`);
    const original = readFileSync(filePath);
    const damaged = Buffer.from('{"version":"2.0","content":[');
    writeFileSync(filePath, damaged);

    app = await launch();
    const failedPage = await app.firstWindow();
    await expect(failedPage.getByTestId("document-open-failure")).toBeVisible({ timeout: 30_000 });
    await failedPage.getByRole("button", { name: "ファイル", exact: true }).click();
    await failedPage.getByRole("menuitem", { name: "出力する…", exact: true }).click();
    await expect(failedPage.getByRole("dialog", { name: "出力する", exact: true })).toHaveCount(0);
    await expect(failedPage.getByTestId("document-open-failure")).toBeVisible();
    expect(readFileSync(filePath)).toEqual(damaged);
    const child = app.process();
    await app.close();
    app = undefined;
    expect(child.exitCode).toBe(0);
    expect(readFileSync(filePath)).toEqual(damaged);

    // Repaired but for one figure, which the start-up leaves out.
    writeFileSync(filePath, JSON.stringify({ ...JSON.parse(original.toString("utf8")), pageLayout: BROKEN_FIGURE }));
    app = await launch();
    const repairedPage = await app.firstWindow();
    await expect(repairedPage.locator(BODY).first()).toContainText("RECOVERED_BODY", { timeout: 30_000 });
    await expect(repairedPage.getByTestId("document-open-failure")).toHaveCount(0);
    const preview = await openOutput(repairedPage, "PDF");
    await expect(preview.locator('.paged-surface[data-paged-surface-state="ready"]')).toContainText("RECOVERED_BODY");
    // Being ready (「準備完了」) does not take back what was said about the figure.
    await expect(repairedPage.locator(".save-state.warning")).toContainText(LEFT_OUT);
  } finally {
    try {
      await app?.close();
    } finally {
      rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  }
});

test("opens relative file names with a colon from the launch arguments, at startup and from a second launch", async () => {
  test.skip(!PREPARED, "Build Electron and either the static renderer or a private development server first.");
  test.skip(process.platform === "win32", "Windows file names cannot contain a colon.");
  test.setTimeout(150_000);
  const root = mkdtempSync(path.join(os.tmpdir(), "sigma-os-open-colon-"));
  // A name like `Unit: review.sigma` looks like `scheme:` but is a file next to the working directory.
  writeFileSync(path.join(root, "Unit: review.sigma"), JSON.stringify(source("COLON_STARTUP")));
  writeFileSync(path.join(root, "Part 2: 微分.sigma"), JSON.stringify(source("COLON_SECOND")));
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  delete env.ELECTRON_RUN_AS_NODE;
  env.SIGMA_STUDIO_USER_DATA_DIR = path.join(root, "profile");
  let app: ElectronApplication | undefined;
  try {
    app = await electron.launch({ args: [APP_ROOT, "Unit: review.sigma"], cwd: root, env, chromiumSandbox: true });
    const page = await app.firstWindow();
    await expect(page.locator(BODY).first()).toContainText("COLON_STARTUP", { timeout: 90_000 });
    await expect(page.locator("[data-startup-splash]")).toHaveCount(0, { timeout: 30_000 });
    const executable = await app.evaluate(() => process.execPath);
    await new Promise<void>((resolve, reject) => {
      const child = spawn(executable, [APP_ROOT, "Part 2: 微分.sigma"], {
        cwd: root, env: { ...env, NODE_ENV: process.env.NODE_ENV }, stdio: ["ignore", "ignore", "pipe"],
      });
      let stderr = "";
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk: string) => { stderr = (stderr + chunk).slice(-16_384); });
      const timer = setTimeout(() => { child.kill(); reject(new Error(`Secondary launch did not exit\n${stderr}`)); }, 30_000);
      child.once("error", (error) => { clearTimeout(timer); reject(error); });
      child.once("close", (code, signal) => {
        clearTimeout(timer);
        if (code === 0) resolve();
        else reject(new Error(`Secondary exit ${code}, signal ${signal}\n${stderr}`));
      });
    });
    await expect(page.locator(BODY).first()).toContainText("COLON_SECOND");
    const titles = (await page.evaluate(() => window.desktopAPI!.storage.listFiles())).map((file) => file.title);
    expect(titles).toEqual(expect.arrayContaining(["Unit: review", "Part 2: 微分"]));
    await expect(page.locator('[data-testid="app-crash-screen"]')).toHaveCount(0);
  } finally {
    await app?.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
