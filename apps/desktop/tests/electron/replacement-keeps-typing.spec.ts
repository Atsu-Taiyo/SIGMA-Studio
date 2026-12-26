import { _electron as electron, expect, test, type CDPSession, type ElectronApplication, type Page } from "@playwright/test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { rm, unlink } from "node:fs/promises";
import path from "node:path";
import { createBlankDocument } from "@/lib/blank-document";
import { getDefaultPageLayout, type SigmaDocument } from "@/features/document";
import { addInkStrokes, allInkStrokes, createInkStroke, inkShapes } from "@/lib/notebook-ink";
import { openMaterials } from "./open-material";
import {
  CHAT_PROVIDER_PREFERENCE, hasImage, installChatProvider, launchEnv, PLACED_FIGURE, proposeFigureFromChat, seedProfile, withSharedMaterial,
} from "./ai-proposal-fixtures";

/**
 * Text typed while the app replaces the open document is never dropped without a word: it is kept, or it
 * is refused and the app says so (MISS.md R35, R36).
 *
 * Each path that replaces the document waits on main (a save, a backup, a load, a revert) before the new
 * document lands in the editor. Main's answer is held here, so the keystrokes reliably fall inside that
 * wait, as they would on a slow disk or a large material.
 */

/** Visible words that say typed input was not kept: the editor's own notice, or the status at the top right. */
const REFUSAL = /入力は取り込まれませんでした/;

type Held = { calls: () => Promise<number>; release: () => Promise<void> };

/**
 * Holds main's answers on `channel` (only for calls whose first argument is `firstArgument`, if given) until
 * `release`. Calls after the release go straight through.
 */
async function holdIpc(app: ElectronApplication, channel: string, firstArgument?: string): Promise<Held> {
  await app.evaluate(({ ipcMain }, { channel, firstArgument }) => {
    type Handler = (...args: unknown[]) => Promise<unknown>;
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })._invokeHandlers;
    const original = handlers.get(channel);
    if (!original) throw new Error(`MISSING_HANDLER ${channel}`);
    let release!: () => void;
    const released = new Promise<void>((resolve) => { release = resolve; });
    const state = { calls: 0, release };
    const holds = ((globalThis as typeof globalThis & { __heldIpc?: Record<string, typeof state> }).__heldIpc ??= {});
    holds[channel] = state;
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, async (event, ...args) => {
      if (firstArgument === undefined || args[0] === firstArgument) {
        state.calls += 1;
        await released;
      }
      return original(event, ...args);
    });
  }, { channel, firstArgument });
  type Holds = typeof globalThis & { __heldIpc: Record<string, { calls: number; release: () => void }> };
  return {
    calls: () => app.evaluate((_electron, name) => (globalThis as Holds).__heldIpc[name]!.calls, channel),
    release: () => app.evaluate((_electron, name) => { (globalThis as Holds).__heldIpc[name]!.release(); }, channel),
  };
}

type LocalApp = { app: ElectronApplication; page: Page; root: string; profile: string; fileIds: string[] };

/** Launches the app on a fresh profile with these materials, open in tabs, the first in front. */
async function withLocalMaterials(documents: SigmaDocument[], run: (local: LocalApp) => Promise<void>): Promise<void> {
  const root = path.resolve(__dirname, "../..");
  const profile = await seedProfile("sigma-replacement-keeps-typing-");
  const app = await electron.launch({ args: [root], cwd: root, env: launchEnv(profile) });
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => Boolean(window.desktopAPI));
    await page.evaluate((chatPreference) => {
      localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true }));
      localStorage.setItem("sigma-studio:github-star-dismissed:v1", "1");
      localStorage.setItem("sigma-studio:usage-guide-dismissed:v1", "1");
      localStorage.setItem(chatPreference[0], chatPreference[1]);
    }, CHAT_PROVIDER_PREFERENCE);
    // The chat's provider is stood in for, before the page loads the materials (it asks for its status then).
    await installChatProvider(app);
    const fileIds: string[] = [];
    for (const document of documents) {
      fileIds.push((await page.evaluate((input) => window.desktopAPI!.storage.createFileFromDocument({ document: input }), document)).file.fileId);
    }
    await openMaterials(page, fileIds);
    await (await app.browserWindow(page)).evaluate((win) => win.setContentSize(1400, 1050));
    await run({ app, page, root, profile, fileIds });
  } finally {
    await app.close().catch(() => {});
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
  }
}

function material(title: string, paragraphs: Array<[id: string, text: string]>): SigmaDocument {
  return {
    ...createBlankDocument(title),
    content: paragraphs.map(([id, text]) => ({ type: "paragraph", id, children: [{ type: "text", text }] })),
    pageLayout: getDefaultPageLayout(),
  };
}

const paragraph = (page: Page, id: string) => page.locator(`.text-flow-editor [data-sigma-doc-id="${id}"]`).first();
const loadSaved = (page: Page, fileId: string) => page.evaluate((id) => window.desktopAPI!.storage.loadDocument(id), fileId);
const savedText = async (page: Page, fileId: string) => JSON.stringify(await loadSaved(page, fileId));
const refusalShown = (page: Page) => page.locator(".save-state:not([data-quiet]), .text-flow-edit-guard-notice").filter({ hasText: REFUSAL });

async function typeAtEnd(page: Page, id: string, text: string): Promise<void> {
  await paragraph(page, id).click();
  await page.keyboard.press("End");
  await page.keyboard.insertText(text);
}

/** Another program writes the material on disk (a second app, a sync tool): main reports it like any outside change. */
async function saveFromOutside(page: Page, fileId: string, change: (document: SigmaDocument) => SigmaDocument): Promise<void> {
  await page.evaluate(async ({ fileId, document }) => {
    const api = window.desktopAPI!.storage;
    const revision = (await api.listFiles()).find((file) => file.fileId === fileId)!.revision;
    const result = await api.saveDocument(fileId, { ...document, updatedAt: new Date().toISOString() }, { expectedRevision: revision });
    if (!result.ok) throw new Error(`OUTSIDE_WRITE_FAILED ${JSON.stringify(result)}`);
  }, { fileId, document: change((await loadSaved(page, fileId))!) });
}

const writeFromOutside = (page: Page, fileId: string, edit: Record<string, string>) => saveFromOutside(page, fileId, (document) => ({
  ...document, content: document.content.map((block) => block.id in edit
    ? { ...block, children: [{ type: "text" as const, text: edit[block.id]! }] } as typeof block
    : block),
}));

/**
 * Confirms the word being converted and begins the next one at once, as fast typing does: both are sent without
 * waiting in between. These checks guard the real app; the exact moment the next conversion starts (inside the 60ms
 * the app gives the editor to take the confirmed word) is driven with a controlled clock in the unit tests
 * (`document-replacement-gate.test.ts` and its callers), which the build before the fix fails.
 */
async function confirmAndBeginNext(ime: CDPSession, confirmed: string, next: string): Promise<void> {
  await ime.send("Input.imeSetComposition", { text: confirmed, selectionStart: confirmed.length, selectionEnd: confirmed.length });
  await Promise.all([
    ime.send("Input.insertText", { text: confirmed }),
    ime.send("Input.imeSetComposition", { text: next, selectionStart: next.length, selectionEnd: next.length }),
  ]);
}

async function confirm(ime: CDPSession, confirmed: string): Promise<void> {
  await ime.send("Input.imeSetComposition", { text: confirmed, selectionStart: confirmed.length, selectionEnd: confirmed.length });
  await ime.send("Input.insertText", { text: confirmed });
}

const libraryFileIds = async (page: Page) => (await page.evaluate(() => window.desktopAPI!.storage.listFiles())).map((file) => file.fileId);

/** What the one library file not in `known` holds: the material the app set the unsaved edits aside into. */
async function setAsideText(page: Page, known: string[]): Promise<string> {
  const created = (await libraryFileIds(page)).filter((fileId) => !known.includes(fileId));
  expect(created).toHaveLength(1);
  return savedText(page, created[0]!);
}

async function approveFigure(page: Page): Promise<void> {
  await page.getByRole("button", { name: "適用", exact: true }).first().click();
  await expect(page.locator("[data-ai-proposal-card]")).toHaveCount(0, { timeout: 30_000 });
  await expect(page.locator(PLACED_FIGURE).first()).toBeVisible({ timeout: 30_000 });
}

/** The chat's 「元に戻す」 for the applied figure. */
async function revertButton(page: Page) {
  const revert = page.getByRole("button", { name: "変更を戻す", exact: true }).first();
  await expect(revert).toBeVisible({ timeout: 30_000 });
  await expect(revert).toBeEnabled({ timeout: 30_000 });
  return revert;
}

test("path 1: text typed right before reverting an applied AI edit is kept in a local material", async ({}, testInfo) => {
  test.setTimeout(180_000);
  const TYPED = "（取り消しの直前の追記）";
  await withLocalMaterials([material("取り消しの直前の入力", [["p_body", "教材の本文"]])], async ({ app, page, root, profile, fileIds: [fileId] }) => {
    const client = new Client({ name: "replacement-keeps-typing-revert", version: "1" });
    try {
      await proposeFigureFromChat(app, page, client, root, profile, fileId!, "p_body");
      await approveFigure(page);
      await expect.poll(async () => hasImage(await loadSaved(page, fileId!)), { timeout: 30_000 }).toBe(true);
      const revert = await revertButton(page);

      // Typed, then 「元に戻す」 at once: the autosave (450 ms after the last keystroke) has not run yet.
      await typeAtEnd(page, "p_body", TYPED);
      await revert.click();

      await expect(page.locator(PLACED_FIGURE)).toHaveCount(0, { timeout: 30_000 });
      await expect.poll(async () => hasImage(await loadSaved(page, fileId!)), { timeout: 30_000 }).toBe(false);
      await page.screenshot({ path: testInfo.outputPath("revert-local.png") });
      // The revert takes the figure out and leaves the text, on the page and on disk.
      await expect(paragraph(page, "p_body")).toHaveText(`教材の本文${TYPED}`);
      await expect.poll(() => savedText(page, fileId!), { timeout: 30_000 }).toContain(TYPED);
    } finally {
      await client.close().catch(() => {});
    }
  });
});

test("path 2: text typed while a shared revert is being recorded is kept or refused with a notice", async ({}, testInfo) => {
  test.setTimeout(180_000);
  const BEFORE = "（取り消しの直前の追記）";
  const DURING = "（取り消しの記録中の入力）";
  await withSharedMaterial("replacement-keeps-typing-shared-revert", async ({ app, page, body, remote, client, root, profile, fileId }) => {
    await proposeFigureFromChat(app, page, client, root, profile, fileId, "p_body");
    await approveFigure(page);
    await expect.poll(() => hasImage(remote.project() as unknown as SigmaDocument), { timeout: 30_000 }).toBe(true);
    const revert = await revertButton(page);
    const recording = await holdIpc(app, "storage:mark-mcp-edit-proposals-reverted");

    await body.click();
    await page.keyboard.press("End");
    await page.keyboard.insertText(BEFORE);
    await revert.click();
    await expect(page.locator(PLACED_FIGURE)).toHaveCount(0, { timeout: 30_000 });
    await expect.poll(recording.calls, { timeout: 30_000 }).toBeGreaterThan(0);

    // The revert waits on main to record it.
    await body.click();
    await page.keyboard.press("End");
    await page.keyboard.insertText(DURING);
    const kept = (await body.textContent())?.includes(DURING) ?? false;
    if (!kept) await expect(refusalShown(page)).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("revert-shared-during.png") });
    await recording.release();

    await expect(body).toHaveText(`共有教材の本文${BEFORE}${kept ? DURING : ""}`);
    await expect.poll(() => JSON.stringify(remote.project()), { timeout: 30_000 }).toContain(BEFORE);
    if (kept) await expect.poll(() => JSON.stringify(remote.project()), { timeout: 30_000 }).toContain(DURING);
    expect(hasImage(remote.project() as unknown as SigmaDocument)).toBe(false);
  }, { proposal: "chat" });
});

test("path 3: text typed while an outside change sets the unsaved edits aside is kept or refused with a notice", async ({}, testInfo) => {
  test.setTimeout(180_000);
  const UNSAVED = "（保存前の編集）";
  const DURING = "（退避中の入力）";
  await withLocalMaterials([material("外部の変更", [["p_body", "教材の本文"]])], async ({ app, page, fileIds: [fileId] }) => {
    await expect(paragraph(page, "p_body")).toBeVisible();
    const known = await libraryFileIds(page);
    const backup = await holdIpc(app, "storage:create-file-from-document");
    // An unsaved edit, and another program rewriting the same paragraph before the autosave: they cannot be merged.
    await typeAtEnd(page, "p_body", UNSAVED);
    await writeFromOutside(page, fileId!, { p_body: "外部で書き換えた本文" });
    await expect.poll(backup.calls, { timeout: 30_000 }).toBeGreaterThan(0);

    // The app is writing the unsaved edits into a new material.
    await typeAtEnd(page, "p_body", DURING);
    await backup.release();

    await expect(paragraph(page, "p_body")).toHaveText("外部で書き換えた本文", { timeout: 30_000 });
    const setAside = await setAsideText(page, known);
    expect(setAside).toContain(UNSAVED);
    await page.screenshot({ path: testInfo.outputPath("outside-change-set-aside.png") });
    if (!setAside.includes(DURING)) await expect(refusalShown(page)).toBeVisible();
  });
});

test("path 3: strokes written while an outside change sets the unsaved ones aside get into the material (MISS.md R41)", async () => {
  test.setTimeout(180_000);
  const line = (dy: number) => createInkStroke([{ x: 0, y: 0 }, { x: 60, y: 10 }], "pen", "#222222", 2, { type: "sheet", sectionId: "sheet", leaf: 0, dx: 200, dy });
  const first = line(500), outside = line(560);
  const plain = material("手書き", [["p_body", "本文"]]);
  const note = addInkStrokes({ ...plain, version: "2.1", content: [{ type: "pageSection", id: "sheet" }, ...plain.content] }, [first], { layer: {} });
  await withLocalMaterials([note], async ({ app, page, fileIds: [fileId] }) => {
    const strokesOf = async (id: string) => allInkStrokes((await loadSaved(page, id))!);
    await page.getByRole("button", { name: "手書きツール", exact: true }).click();
    const sheet = (await page.locator(".a4-page-sheet").first().boundingBox())!;
    const begin = async (row: number) => {
      await page.mouse.move(sheet.x + 200, sheet.y + 300 + row * 40);
      await page.mouse.down();
      await page.mouse.move(sheet.x + 240, sheet.y + 304 + row * 40, { steps: 3 });
    };
    const finish = async (row: number) => {
      await page.mouse.move(sheet.x + 320, sheet.y + 310 + row * 40, { steps: 3 });
      await page.mouse.up();
    };
    const known = await libraryFileIds(page);
    const backup = await holdIpc(app, "storage:create-file-from-document");
    // A stroke which is not saved yet, and another program adding one of its own: they cannot be merged.
    await begin(0);
    await finish(0);
    await saveFromOutside(page, fileId!, (document) => addInkStrokes(document, [outside], { chunkId: document.ink!.chunks[0]!.id }));
    await expect.poll(backup.calls, { timeout: 30_000 }).toBeGreaterThan(0);

    // The app is writing the unsaved stroke into a new material. One more is written, and one is still under the pen
    // when the outside version comes in.
    await begin(1);
    await finish(1);
    await begin(2);
    await backup.release();
    await expect(page.locator(`.page-canvas [data-overlay-shape-id="${outside.id}"]`).first()).toBeAttached({ timeout: 30_000 });
    await finish(2);

    await expect.poll(async () => (await strokesOf(fileId!)).length, { timeout: 30_000 }).toBe(4);
    const saved = (await loadSaved(page, fileId!))!;
    expect((await strokesOf(fileId!)).slice(0, 2).map(({ id }) => id)).toEqual([first.id, outside.id]);
    // Both are whole, from where the pen was put down to where it was lifted.
    for (const written of inkShapes(saved).slice(-2)) {
      expect(Math.max(...(written.props as { points: { x: number }[] }).points.map(({ x }) => x))).toBeCloseTo(120, -1);
    }
    const setAside = (await libraryFileIds(page)).filter((id) => !known.includes(id));
    expect(setAside).toHaveLength(1);
    expect(await strokesOf(setAside[0]!)).toHaveLength(2);
  });
});

test("path 4: text typed while the app leaves a deleted material is kept or refused with a notice", async ({}, testInfo) => {
  test.setTimeout(180_000);
  const UNSAVED = "（削除前の編集）";
  const DURING = "（退避中の入力）";
  await withLocalMaterials([
    material("削除される教材", [["p_body", "教材の本文"]]),
    material("もう一つの教材", [["p_other", "別の教材の本文"]]),
  ], async ({ app, page, profile, fileIds }) => {
    const [deleted] = fileIds;
    const createdAt = Date.now();
    await expect(paragraph(page, "p_body")).toBeVisible();
    const known = await libraryFileIds(page);
    // The autosave of the edit below waits on a slow disk: the edit is still unsaved when the material goes.
    const autosave = await holdIpc(app, "storage:save-document", deleted);
    const backup = await holdIpc(app, "storage:create-file-from-document");
    await typeAtEnd(page, "p_body", UNSAVED);
    await expect.poll(autosave.calls, { timeout: 30_000 }).toBeGreaterThan(0);
    // Another program deletes the material's file. (Main takes a missing file for one still being created
    // during its first 10 seconds.)
    await page.waitForTimeout(Math.max(0, createdAt + 11_000 - Date.now()));
    await unlink(path.join(profile, "data/documents", `${deleted}.sigmadoc.json`));
    await expect.poll(backup.calls, { timeout: 30_000 }).toBeGreaterThan(0);

    // The app is writing the unsaved edits into a new material.
    await typeAtEnd(page, "p_body", DURING);
    await backup.release();

    // The app opens the material it set the edits aside into.
    await expect(page.locator(`.workspace-tab[data-tab-id="document:${deleted}"]`)).toHaveCount(0, { timeout: 30_000 });
    await autosave.release();
    const setAside = await setAsideText(page, known);
    expect(setAside).toContain(UNSAVED);
    await page.screenshot({ path: testInfo.outputPath("deleted-material-set-aside.png") });
    if (!setAside.includes(DURING)) await expect(refusalShown(page)).toBeVisible();
  });
});

test("path 5: text typed while a new material is being opened is kept or refused with a notice", async ({}, testInfo) => {
  test.setTimeout(180_000);
  const TYPED = "（新しい教材を開く間の入力）";
  await withLocalMaterials([material("今の教材", [["p_body", "教材の本文"]])], async ({ app, page, fileIds: [current] }) => {
    await expect(paragraph(page, "p_body")).toBeVisible();
    const created = await holdIpc(app, "storage:create-document");
    await paragraph(page, "p_body").click();
    await page.keyboard.press("End");
    // ⌘N (ファイル > 新規教材): the caret stays in the material. The app saves it first, then creates and opens the new one.
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.send("menu:action", "new-document"));
    await expect.poll(created.calls, { timeout: 30_000 }).toBeGreaterThan(0);

    await page.keyboard.insertText(TYPED);
    await created.release();

    await expect(page.locator(".workspace-tab[data-tab-id^='document:']").filter({ visible: true })).toHaveCount(2, { timeout: 30_000 });
    await expect(page.locator(`.workspace-tab.active[data-tab-id="document:${current}"]`)).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath("new-material.png") });
    if (!(await savedText(page, current!)).includes(TYPED)) await expect(refusalShown(page)).toBeVisible();
  });
});

test("path 5: a new material is not opened while the next word, begun right after the first is confirmed, is still being converted", async ({}, testInfo) => {
  test.setTimeout(180_000);
  const tabs = (page: Page) => page.locator(".workspace-tab[data-tab-id^='document:']").filter({ visible: true });
  await withLocalMaterials([material("今の教材", [["p_body", "教材の本文"]])], async ({ app, page, fileIds: [current] }) => {
    await expect(paragraph(page, "p_body")).toBeVisible();
    const created = await holdIpc(app, "storage:create-document");
    const ime = await page.context().newCDPSession(page);
    await paragraph(page, "p_body").click();
    await page.keyboard.press("End");
    await ime.send("Input.imeSetComposition", { text: "にほんご", selectionStart: 4, selectionEnd: 4 });
    // ファイル > 新規教材 while the word is being converted (the menu has no keystroke that ends the conversion).
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.send("menu:action", "new-document"));
    await page.waitForTimeout(1_000);
    await confirmAndBeginNext(ime, "日本語", "きょうざい");
    await page.waitForTimeout(1_500);
    // Nothing is created or opened while the next word is being converted (MISS.md R36).
    expect(await created.calls()).toBe(0);
    await expect(tabs(page)).toHaveCount(1);
    await page.screenshot({ path: testInfo.outputPath("new-material-next-word.png") });

    await confirm(ime, "教材");
    await expect.poll(created.calls, { timeout: 30_000 }).toBeGreaterThan(0);
    await created.release();
    await expect(tabs(page)).toHaveCount(2, { timeout: 30_000 });
    // Both confirmed words were saved into the material before the new one took its place, and none was refused.
    expect(await savedText(page, current!)).toContain("教材の本文日本語教材");
    await expect(refusalShown(page)).toHaveCount(0);
  });
});

test("path 6: Japanese confirmed in an IME while an outside change merges in is kept once", async ({}, testInfo) => {
  test.setTimeout(180_000);
  await withLocalMaterials([material("変換中の外部の変更", [["p_body", "教材の本文"], ["p_other", "別の段落"]])], async ({ page, fileIds: [fileId] }) => {
    await expect(paragraph(page, "p_body")).toBeVisible();
    const ime = await page.context().newCDPSession(page);
    await paragraph(page, "p_body").click();
    await page.keyboard.press("End");
    await ime.send("Input.imeSetComposition", { text: "にほんご", selectionStart: 4, selectionEnd: 4 });
    // Another program changes the other paragraph while the word is still being converted. The app takes the
    // change in once the word is confirmed (MISS.md R36).
    await writeFromOutside(page, fileId!, { p_other: "外部で書き換えた段落" });
    await page.waitForTimeout(1_000);
    // Converted, then confirmed.
    await ime.send("Input.imeSetComposition", { text: "日本語", selectionStart: 3, selectionEnd: 3 });
    await ime.send("Input.insertText", { text: "日本語" });

    await expect(paragraph(page, "p_other")).toHaveText("外部で書き換えた段落", { timeout: 30_000 });
    await page.screenshot({ path: testInfo.outputPath("ime-outside-change.png") });
    await expect(paragraph(page, "p_body")).toHaveText("教材の本文日本語");
    await expect.poll(() => savedText(page, fileId!), { timeout: 30_000 }).toContain("教材の本文日本語");
    expect(await savedText(page, fileId!)).toContain("外部で書き換えた段落");
  });
});

test("path 6: an outside change is not merged in while the next word, begun right after the first is confirmed, is still being converted", async ({}, testInfo) => {
  test.setTimeout(180_000);
  await withLocalMaterials([material("続けて変換する間の外部の変更", [["p_body", "教材の本文"], ["p_other", "別の段落"]])], async ({ page, fileIds: [fileId] }) => {
    await expect(paragraph(page, "p_body")).toBeVisible();
    const ime = await page.context().newCDPSession(page);
    await paragraph(page, "p_body").click();
    await page.keyboard.press("End");
    await ime.send("Input.imeSetComposition", { text: "にほんご", selectionStart: 4, selectionEnd: 4 });
    await writeFromOutside(page, fileId!, { p_other: "外部で書き換えた段落" });
    await page.waitForTimeout(1_000);
    await confirmAndBeginNext(ime, "日本語", "きょうざい");
    await page.waitForTimeout(1_500);
    // The outside change waits for the next word too (MISS.md R36).
    await expect(paragraph(page, "p_other")).toHaveText("別の段落");
    await page.screenshot({ path: testInfo.outputPath("ime-outside-change-next-word.png") });

    await confirm(ime, "教材");
    await expect(paragraph(page, "p_other")).toHaveText("外部で書き換えた段落", { timeout: 30_000 });
    await expect(paragraph(page, "p_body")).toHaveText("教材の本文日本語教材");
    await expect.poll(() => savedText(page, fileId!), { timeout: 30_000 }).toContain("教材の本文日本語教材");
    expect(await savedText(page, fileId!)).toContain("外部で書き換えた段落");
  });
});

test("path 6: Japanese confirmed in an IME while an outside change rewrites that paragraph is set aside, not lost", async ({}, testInfo) => {
  test.setTimeout(180_000);
  await withLocalMaterials([material("変換中の外部の変更", [["p_body", "教材の本文"]])], async ({ page, fileIds: [fileId] }) => {
    await expect(paragraph(page, "p_body")).toBeVisible();
    const known = await libraryFileIds(page);
    const ime = await page.context().newCDPSession(page);
    await paragraph(page, "p_body").click();
    await page.keyboard.press("End");
    await ime.send("Input.imeSetComposition", { text: "にほんご", selectionStart: 4, selectionEnd: 4 });
    // Another program rewrites the paragraph being converted: it cannot be merged with the edit.
    await writeFromOutside(page, fileId!, { p_body: "外部で書き換えた本文" });
    await page.waitForTimeout(1_000);
    await ime.send("Input.imeSetComposition", { text: "日本語", selectionStart: 3, selectionEnd: 3 });
    await ime.send("Input.insertText", { text: "日本語" });

    await page.screenshot({ path: testInfo.outputPath("ime-outside-rewrite.png") });
    // The page shows the outside text as written, and the confirmed word is in the material the edits were set aside into.
    await expect(paragraph(page, "p_body")).toHaveText("外部で書き換えた本文", { timeout: 30_000 });
    await expect.poll(async () => {
      const created = (await libraryFileIds(page)).filter((id) => !known.includes(id));
      return (await Promise.all(created.map((id) => savedText(page, id)))).join("\n");
    }, { timeout: 30_000 }).toContain("教材の本文日本語");
  });
});
