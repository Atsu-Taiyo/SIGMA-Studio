import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { _electron as electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";

import { createBoxBlock } from "@/lib/box-blocks";
import type { ParagraphNode, SigmaDocument } from "@/types/sigma-doc";

import { openMaterial } from "./open-material";

/** 実アプリで、遅い画面でもページをまたぐ枠を矢印キーで通れることを確かめる。細かい回数ごとの検査は tests/e2e/box-caret-entry.spec.ts。 */
let app: ElectronApplication;
let page: Page;
let profile: string;

const paragraph = (id: string, text: string): ParagraphNode => ({ id, type: "paragraph", children: [{ type: "text", text }] });

function material(): SigmaDocument {
  const box = createBoxBlock("fancybox", "題名", { id: "box", bodyId: "row_1" });
  box.blocks = Array.from({ length: 14 }, (_, index) => paragraph(`row_${index + 1}`, `枠の ${index + 1} 行目`));
  return {
    version: "2.0",
    docId: "split_box_arrow_keys",
    metadata: { title: "ページをまたぐ枠" },
    content: [paragraph("before", "前の本文"), box, paragraph("after", "後の本文")],
    outputProfiles: { student: {}, teacher: {}, answerBook: {} },
    pageLayout: {
      preset: "custom",
      orientation: "portrait",
      pageSize: { widthMm: 140, heightMm: 110 },
      marginsMm: { top: 12, right: 12, bottom: 12, left: 12 },
      flow: { type: "columns", columnCount: 1, columnGapMm: 8 },
    },
  } as SigmaDocument;
}

test.beforeEach(async () => {
  const root = path.resolve(__dirname, "../..");
  profile = await mkdtemp(path.join(tmpdir(), "sigma-split-box-keys-"));
  const env: Record<string, string> = {
    ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)),
    SIGMA_STUDIO_USER_DATA_DIR: profile,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  if (process.env.SIGMA_STUDIO_E2E_BASE_URL) env.SIGMA_STUDIO_DEV_SERVER_URL = process.env.SIGMA_STUDIO_E2E_BASE_URL;
  app = await electron.launch({ args: [root], cwd: root, env });
  page = await app.firstWindow();
  await (await app.browserWindow(page)).evaluate((nativeWindow) => nativeWindow.setContentSize(1280, 860));
  await expect(page.locator(".startup-splash")).toBeHidden();
  await expect(page.locator(".workspace-tab-group")).toHaveCount(1);
});

test.afterEach(async () => {
  await app.close();
  await rm(profile, { recursive: true, force: true });
});

/** 前の打鍵の結果を待たずに次を送る。押し続けたときと同じ。 */
async function hold(key: string, presses: number): Promise<void> {
  const sent: Promise<void>[] = [];
  for (let index = 0; index < presses; index += 1) {
    sent.push(page.keyboard.down(key));
    await page.waitForTimeout(15);
  }
  await Promise.all(sent);
  await page.keyboard.up(key);
}

test("遅い画面で ↓ を押し続けても、押した数だけ進んだ行に文字が入り、Shift なら切れ目の前から選べる", async () => {
  const fileId = await page.evaluate(async (source) => {
    localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true }));
    return (await window.desktopAPI!.storage.createFileFromDocument({ document: source })).file.fileId;
  }, material());
  await openMaterial(page, fileId);
  await expect(page.locator(".editor-box-fragment-viewport").first()).toBeVisible();
  const first = page.locator('.page-flow [data-sigma-doc-id="before"]').first();
  const client = await page.context().newCDPSession(page);
  await client.send("Emulation.setCPUThrottlingRate", { rate: 6 });

  // 題名を通って 10 行目まで。切れ目は 7 行目の後。
  await first.click({ position: { x: 4, y: 8 } });
  await hold("ArrowDown", 11);
  await page.keyboard.type("★");
  await expect.poll(() => page.evaluate(async (id) => (
    JSON.stringify((await window.desktopAPI!.storage.loadDocument(id))?.content).match(/[^"]*★[^"]*/g)
  ), fileId), { timeout: 30_000 }).toEqual(["★枠の 10 行目"]);

  await page.locator(".editor-canvas").evaluate((canvas) => { canvas.scrollTop = 0; });
  await first.click({ position: { x: 4, y: 8 } });
  await page.keyboard.down("Shift");
  await hold("ArrowDown", 11);
  await page.keyboard.up("Shift");
  await expect.poll(() => page.evaluate(() => {
    const text = window.getSelection()?.toString() ?? "";
    return { start: text.startsWith("前の本文"), beforeBreak: text.includes("枠の 7 行目"), afterBreak: text.includes("枠の 9 行目") };
  })).toEqual({ start: true, beforeBreak: true, afterBreak: true });
});
