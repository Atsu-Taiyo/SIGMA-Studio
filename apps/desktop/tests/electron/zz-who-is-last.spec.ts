import { _electron as electron, expect, test, type CDPSession, type ElectronApplication, type Page } from "@playwright/test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { rm, unlink } from "node:fs/promises";
import path from "node:path";
import { readdirSync, readFileSync, readlinkSync } from "node:fs";
import { createBlankDocument } from "@/lib/blank-document";
import { getDefaultPageLayout, type SigmaDocument } from "@/features/document";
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
    await watchedClose(app, app.windows()[0]!);
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
  }
}

let closings = 0;
const read = (file: string) => { try { return readFileSync(file, "utf8"); } catch { return ""; } };
const link = (pid: string, fd: number) => { try { return readlinkSync(`/proc/${pid}/fd/${fd}`); } catch { return ""; } };
const fields = (pid: string) => read(`/proc/${pid}/stat`).replace(/^.*\) /, "").split(" ");
const alive = (pid: string) => { const state = fields(pid)[0]; return Boolean(state) && state !== "Z"; };
const nameOf = (pid: string) => read(`/proc/${pid}/cmdline`).replaceAll("\0", " ").trim().slice(0, 230) || read(`/proc/${pid}/comm`).trim();

async function record(_app: ElectronApplication): Promise<void> {}

/** Says which processes the app has when it closes, which of them hold its output, and when each one ends (Linux). */
async function watchedClose(app: ElectronApplication, _page: Page): Promise<void> {
  closings += 1;
  const child = app.process();
  const main = String(child.pid);
  const [out, err] = [link(main, 1), link(main, 2)];
  const held = (pid: string) => [link(pid, 1) === out ? "stdout" : "", link(pid, 2) === err ? "stderr" : ""].filter(Boolean).join("+") || "-";
  const related = readdirSync("/proc").filter((pid) => /^\d+$/.test(pid)).filter((pid) => fields(pid)[2] === main || held(pid) !== "-");
  const names = new Map(related.map((pid) => [pid, nameOf(pid)]));
  console.log(`== closing ${closings}: ${related.map((pid) => `\n  ${pid} group ${fields(pid)[2]} parent ${fields(pid)[1]} holds ${held(pid)} | ${names.get(pid)}`).join("")}`);
  const began = Date.now();
  const say = (text: string) => console.log(`  ${String(Date.now() - began).padStart(6)} ms ${text}`);
  child.once("exit", () => say("exit event")); child.once("close", () => say("close event"));
  let done = false;
  const closing = app.close().then(() => { done = true; say("close() resolved"); });
  const left = new Set(related);
  while ((!done || left.size) && Date.now() - began < 20_000) {
    for (const pid of left) if (!alive(pid)) { left.delete(pid); say(`gone ${pid} ${names.get(pid)!.split("/").pop()!.slice(0, 60)}`); }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  await closing;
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
async function writeFromOutside(page: Page, fileId: string, edit: Record<string, string>): Promise<void> {
  await page.evaluate(async ({ fileId, edit }) => {
    const api = window.desktopAPI!.storage;
    const revision = (await api.listFiles()).find((file) => file.fileId === fileId)!.revision;
    const document = (await api.loadDocument(fileId))!;
    const content = document.content.map((block) => block.id in edit
      ? { ...block, children: [{ type: "text" as const, text: edit[block.id]! }] } as typeof block
      : block);
    const result = await api.saveDocument(fileId, { ...document, content, updatedAt: new Date().toISOString() }, { expectedRevision: revision });
    if (!result.ok) throw new Error(`OUTSIDE_WRITE_FAILED ${JSON.stringify(result)}`);
  }, { fileId, edit });
}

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

for (let round = 1; round <= Number(process.env.PROBE_ROUNDS ?? "5"); round += 1) test(`round ${round}`, async ({}, testInfo) => {
  test.setTimeout(180_000);
  const TYPED = "（取り消しの直前の追記）";
  await withLocalMaterials([material("取り消しの直前の入力", [["p_body", "教材の本文"]])], async ({ app, page, root, profile, fileIds: [fileId] }) => {
    const client = new Client({ name: "replacement-keeps-typing-revert", version: "1" });
    const rate = Number(process.env.PROBE_CPU ?? "1");
    if (rate > 1) await (await page.context().newCDPSession(page)).send("Emulation.setCPUThrottlingRate", { rate });
    try {
      await proposeFigureFromChat(app, page, client, root, profile, fileId!, "p_body");
      await approveFigure(page);
      await expect.poll(async () => hasImage(await loadSaved(page, fileId!)), { timeout: 30_000 }).toBe(true);
      const revert = await revertButton(page);

      // Typed, then 「元に戻す」 at once: the autosave (450 ms after the last keystroke) has not run yet.
      await typeAtEnd(page, "p_body", TYPED);
      await record(app);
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

