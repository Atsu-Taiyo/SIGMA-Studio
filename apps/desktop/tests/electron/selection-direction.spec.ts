import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { _electron as electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";

import type { SigmaDocument } from "@/types/sigma-doc";

import {
  createMixedMaterial, createSplitBoxMaterial, dragBetween, expectSameInBothDirections, MIXED_CASES, pointOf,
  readBody, showBlock, SPLIT_BOX_CASES, waitForMaterial,
} from "../helpers/selection-direction";
import { openMaterial } from "./open-material";

/** 実アプリで、本文を選ぶ向きを変えても結果が同じことを確かめる。組み合わせの全部は tests/e2e の同名の検査が見る。 */
let app: ElectronApplication;
let page: Page;
let profile: string;

test.beforeEach(async () => {
  const root = path.resolve(__dirname, "../..");
  profile = await mkdtemp(path.join(tmpdir(), "sigma-selection-direction-"));
  const env: Record<string, string> = {
    ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)),
    SIGMA_STUDIO_USER_DATA_DIR: profile,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  if (process.env.SIGMA_STUDIO_E2E_BASE_URL) env.SIGMA_STUDIO_DEV_SERVER_URL = process.env.SIGMA_STUDIO_E2E_BASE_URL;
  app = await electron.launch({ args: [root], cwd: root, env });
  page = await app.firstWindow();
  // macOS CI ではウィンドウが画面内に縮められるため、ドラッグの両端が入る表示領域を指定する。
  await page.setViewportSize({ width: 1440, height: 1000 });
  await expect(page.locator(".startup-splash")).toBeHidden();
  await expect(page.locator(".workspace-tab-group")).toHaveCount(1);
});

test.afterEach(async () => {
  await app.close();
  await rm(profile, { recursive: true, force: true });
});

async function open(document: SigmaDocument, lastBlockId: string): Promise<string> {
  const fileId = await page.evaluate(async (source) => {
    localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true }));
    return (await window.desktopAPI!.storage.createFileFromDocument({ document: source })).file.fileId;
  }, document);
  await openMaterial(page, fileId);
  await waitForMaterial(page, lastBlockId);
  return fileId;
}

test("余白・数式・枠・問題のどちらの端から選んでも、同じ範囲が同じ見た目になる", async () => {
  test.setTimeout(180_000);
  await open(createMixedMaterial(), "tail_29");
  for (const name of [
    "文字と右の余白", "左の余白と、空行と数式の先の右の余白", "本文の上の余白と文字", "文字と数式の左半分",
    "枠をまたぐ左右の余白", "段落と問題文",
  ]) {
    await expectSameInBothDirections(page, MIXED_CASES.find((selection) => selection.name === name)!);
  }
});

test("ページをまたぐ枠の続きから選んでも、同じ範囲が同じ見た目になる", async () => {
  test.setTimeout(180_000);
  await open(createSplitBoxMaterial(), "below_2");
  await showBlock(page, "boxed_5");
  for (const selection of SPLIT_BOX_CASES.slice(0, 3)) await expectSameInBothDirections(page, selection);
});

test("右の余白から上へ選んで消すと、その範囲だけが消えて保存される", async () => {
  const fileId = await open(createMixedMaterial(), "tail_29");
  const start = await pointOf(page, { block: "prompt_1", at: "right" });
  const end = await pointOf(page, { block: "after_box", at: "left" });
  await dragBetween(page, start, end);
  await page.keyboard.press("Backspace");
  expect(await readBody(page)).not.toContain("問題文の一行目。");
  const saved = () => page.evaluate(async (id) => (
    JSON.stringify((await window.desktopAPI!.storage.loadDocument(id))?.content)
  ), fileId);
  await expect.poll(saved, { timeout: 15_000 }).not.toContain("問題文の一行目。");
  const content = await saved();
  expect(content).not.toContain("枠の後の段落です。");
  expect(content).toContain("枠の中の二行目です。");
  expect(content).toContain("問題文の二行目。");
  await page.reload();
  await waitForMaterial(page, "tail_29");
  expect(await readBody(page)).not.toContain("問題文の一行目。");
});
