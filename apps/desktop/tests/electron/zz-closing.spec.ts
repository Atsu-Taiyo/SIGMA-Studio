import { _electron as electron, expect, test, type CDPSession, type ElectronApplication, type Page } from "@playwright/test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { rm, unlink } from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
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

const RUN = `${process.env.PROBE_RUN ?? "x"}-w${process.env.TEST_WORKER_INDEX ?? "0"}`;
let closings = 0;
/** Main writes down each call from here on. */
async function record(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ app, ipcMain, BrowserWindow }, file) => {
    const fs = process.getBuiltinModule("node:fs");
    type Handler = (...args: unknown[]) => unknown;
    const g = globalThis as typeof globalThis & { __closing?: string[]; __t0?: number };
    const log = g.__closing ??= [];
    g.__t0 = Date.now();
    const say = (text: string) => { log.push(text); fs.appendFileSync(file, `${Date.now() - g.__t0!} ${text}\n`); };
    (g as unknown as { __say: typeof say }).__say = say;
    for (const name of ["before-quit", "will-quit", "quit", "window-all-closed"] as const) app.prependListener(name as "quit", () => say(name));
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })._invokeHandlers;
    for (const [channel, original] of [...handlers]) {
      if (!/^(app:close|storage:|collaboration:)/.test(channel)) continue;
      handlers.set(channel, (...args: unknown[]) => {
        say(`> ${channel}`);
        const answer = original(...args);
        void Promise.resolve(answer).then((value) => say(`< ${channel} ${channel.startsWith("app:") ? String(value) : ""}`), (error) => say(`! ${channel} ${String(error)}`));
        return answer;
      });
    }
    for (const win of BrowserWindow.getAllWindows()) { win.prependListener("close", () => say("window close")); win.once("closed", () => say("window closed")); }
  }, `/tmp/closing-rec-${RUN}-${closings + 1}.txt`);
}
const settled = <T,>(work: Promise<T>, ms: number, otherwise: string): Promise<T | string> =>
  Promise.race([work.catch((error) => String(error).slice(0, 200)), new Promise<string>((resolve) => setTimeout(() => resolve(otherwise), ms))]);
const run = (command: string) => new Promise<string>((resolve) => execFile("bash", ["-c", command], { maxBuffer: 1 << 26, timeout: 60_000 }, (_error, out) => resolve(out)));

/**
 * Closes the app and tells three ways of not ending apart: A the app never says it quit, B it said so but the
 * process stays, C the process ended but something it started still holds its output.
 */
async function watchedClose(app: ElectronApplication, page: Page): Promise<void> {
  closings += 1;
  const file = `/tmp/closing-rec-${RUN}-${closings}.txt`;
  const recorded = () => { try { return readFileSync(file, "utf8"); } catch { return "(nothing recorded)"; } };
  const child = app.process();
  const pid = child.pid!;
  // Half of the rounds close at once, as the test does; the others a moment later.
  const wait = Math.random() < 0.5 ? 0 : Number(process.env.PROBE_WAIT ?? "0") * Math.random();
  if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
  const began = Date.now();
  let closed = false;
  const closing = app.close().catch(() => {}).then(() => { closed = true; });
  const limit = began + Number(process.env.PROBE_LIMIT ?? "20000");
  while (Date.now() < limit && !closed) await new Promise((resolve) => setTimeout(resolve, 50));
  if (closed) {
    const took = Date.now() - began;
    if (took > 3_000) console.log(`SLOW ${RUN} ${closings} ${took}ms (waited ${Math.round(wait)})\n${recorded()}`);
    rmSync(file, { force: true });
    return;
  }
  const quit = /^\d+ quit$/m.test(recorded());
  const kind = child.exitCode !== null || child.signalCode !== null ? "C (ended, output still held)" : quit ? "B (quit said, process stays)" : "A (never said quit)";
  const dialogs = kind.startsWith("A")
    ? await settled(page.evaluate(() => [...document.querySelectorAll("[role=dialog],[role=alertdialog]")].map((node) => (node as HTMLElement).innerText)), 5_000, "page does not answer") : "";
  const windows = kind.startsWith("A")
    ? await settled(app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((win) => `${win.id} ${win.isVisible()} ${win.webContents.getURL().slice(-60)}`)), 5_000, "main does not answer") : "";
  console.log(`HUNG ${RUN} ${closings} ${kind} (waited ${Math.round(wait)}) ${JSON.stringify({ dialogs, windows })}\n${recorded()}`);
  console.log(await run(`ps -eo pid,ppid,pgid,stat,etime,wchan:24,args | awk -v g=${pid} '$3==g' | cut -c1-260; for f in $(ls -d /proc/[0-9]*); do ls -l $f/fd 2>/dev/null | grep -q "$(readlink /proc/${pid}/fd/1 2>/dev/null || echo none)" && echo "holds stdout: $f $(tr '\\0' ' ' < $f/cmdline | cut -c1-160)"; done`));
  if (!kind.startsWith("C")) console.log(await run(`for t in /proc/${pid}/task/*; do echo "$(cat $t/comm) $(sudo cat $t/wchan) $(sudo cat $t/syscall 2>/dev/null | cut -d' ' -f1)"; done | sort | uniq -c; sudo gdb -batch -p ${pid} -ex 'thread apply all bt 14' 2>/dev/null | grep -vE '^\\[New LWP|^warning' | head -400`));
  if (kind.startsWith("A")) await settled(page.screenshot({ path: `/tmp/closing-shot-${RUN}-${closings}.png` }), 5_000, "");
  try { process.kill(-pid, "SIGKILL"); } catch { /* gone */ }
  await settled(closing, 3_000, "");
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

