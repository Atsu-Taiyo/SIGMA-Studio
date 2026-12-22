import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { _electron as electron, expect, test } from "@playwright/test";
import { createBlankDocument } from "@/lib/blank-document";
import { openMaterial } from "./open-material";

const APP_ROOT = path.resolve(__dirname, "../..");
const devUrl = process.env.SIGMA_STUDIO_E2E_BASE_URL;
const PREPARED = Boolean(devUrl) || (existsSync(path.join(APP_ROOT, "dist-electron/main.cjs")) && existsSync(path.join(APP_ROOT, "out/index.html")));
/** 遅いパソコンの代わりに、画面のプロセスの CPU を10分の1に絞る。 */
const CPU_THROTTLE = 10;
/** 20ms ごとのタイマーが、これ以上遅れたら固まったとみなす。 */
const MAX_TIMER_DELAY_MS = 200;
/** 測り始める前に、画面がこれだけの間、この遅れを超えずに動いていること。 */
const SETTLED_FOR_MS = 1_000;
const SETTLED_MAX_DELAY_MS = MAX_TIMER_DELAY_MS / 2;

interface TimerRecord {
  maxDelay: number;
  delays: number[];
  pageCanvasMounted: boolean;
  lastLongDelayAt: number;
}

/**
 * 公式テンプレートのサムネイルを描く間も、画面が固まらない。紙面の組み立て (テキストのエディターの生成と
 * 紙面の配置) は数秒かかることがあり、画面のプロセスで描くと、CPU を絞った条件で1回に3秒以上固まっていた。
 * サムネイルは隠した窓 (別のプロセス) で描くので、画面には描き上がった画像しか来ない。
 *
 * 測るのは、サムネイルを描いている間だけ。ギャラリーを開いた直後は、メニューを閉じた・窓を開いたことに
 * 編集画面全体が描き直しで応え、CPU を絞るとその1回が遅い機械では 200ms を超える (CI では遅い方の
 * 機械でだけ落ちていた)。それはサムネイルとは別の話なので、ギャラリーを (サムネイルの無い) 利用者の
 * ワークスペースのタブで開き、同じ絞りのまま画面が落ち着いてから公式のタブへ切り替えて測る。
 */
test("drawing the official template thumbnails keeps the window responsive on a slow CPU", async () => {
  test.skip(!PREPARED, "Build Electron and the static renderer first, or point SIGMA_STUDIO_E2E_BASE_URL at a dev server.");
  test.setTimeout(300_000);
  const profile = mkdtempSync(path.join(tmpdir(), "sigma-thumbnail-responsive-"));
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.SIGMA_STUDIO_DEV_SERVER_URL;
  Object.assign(env, { SIGMA_STUDIO_USER_DATA_DIR: profile, SIGMA_COLLABORATION_URL: "", SIGMA_SUPABASE_URL: "", SIGMA_SUPABASE_ANON_KEY: "" });
  if (devUrl) env.SIGMA_STUDIO_DEV_SERVER_URL = devUrl;
  const app = await electron.launch({ args: [APP_ROOT], cwd: APP_ROOT, env });
  try {
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.waitForFunction(() => Boolean(window.desktopAPI?.storage));
    await expect(page.locator(".startup-splash")).toBeHidden({ timeout: 60_000 });
    const fileId = await page.evaluate(async (open) => {
      localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true, ribbonCollapsed: false }));
      await window.desktopAPI!.settings!.setUiLocale!("ja");
      const { file } = await window.desktopAPI!.storage.createFileFromDocument({ document: open });
      return file.fileId;
    }, createBlankDocument("開いている教材"));
    await openMaterial(page, fileId);

    await page.getByRole("button", { name: "新規教材", exact: true }).hover();
    await page.getByRole("menuitem", { name: "テンプレートから新規" }).click();
    const gallery = page.locator(".template-gallery-dialog");
    const cards = gallery.locator(".template-gallery-card");
    const images = gallery.locator("img.template-gallery-card-image");
    // 開いている教材のワークスペースのタブ。テンプレートが無いので、まだ何も描かない。
    const selectedTab = gallery.getByRole("tab", { selected: true });
    await expect(selectedTab).toHaveCount(1);
    await expect(selectedTab).not.toHaveText("公式");
    await expect(cards).toHaveCount(0);

    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU_THROTTLE });
    try {
      await page.evaluate((settledMaxDelay) => {
        const record = { maxDelay: 0, delays: [] as number[], pageCanvasMounted: false, lastLongDelayAt: performance.now() };
        (window as unknown as { __thumbnailResponsiveness: typeof record }).__thumbnailResponsiveness = record;
        let last = performance.now();
        window.setInterval(() => {
          const now = performance.now();
          const delay = now - last - 20;
          last = now;
          record.maxDelay = Math.max(record.maxDelay, delay);
          if (delay > 50) record.delays.push(Math.round(delay));
          if (delay > settledMaxDelay) record.lastLongDelayAt = now;
        }, 20);
        new MutationObserver(() => {
          if (document.querySelector(".paged-thumbnail-host")) record.pageCanvasMounted = true;
        }).observe(document.body, { childList: true, subtree: true });
      }, SETTLED_MAX_DELAY_MS);
      // ギャラリーを開いたことへの応え (編集画面全体の描き直し) が済むまで待つ。
      await page.waitForFunction(
        ({ settledForMs }) => {
          const record = (window as unknown as { __thumbnailResponsiveness: TimerRecord }).__thumbnailResponsiveness;
          return performance.now() - record.lastLongDelayAt >= settledForMs;
        },
        { settledForMs: SETTLED_FOR_MS },
        { timeout: 60_000, polling: 100 },
      );

      await gallery.getByRole("tab", { name: "公式" }).click();
      await expect(cards).toHaveCount(9);
      // 描き始めてから測る。タブを切り替えて9枚の札を並べる描画は、サムネイルとは別の話。
      await page.evaluate(() => {
        const record = (window as unknown as { __thumbnailResponsiveness: TimerRecord }).__thumbnailResponsiveness;
        record.maxDelay = 0;
        record.delays = [];
      });
      const started = Date.now();
      await expect(images).toHaveCount(9, { timeout: 240_000 });
      const elapsedMs = Date.now() - started;
      const record = await page.evaluate(() => (window as unknown as { __thumbnailResponsiveness: TimerRecord }).__thumbnailResponsiveness);
      const measured = JSON.stringify({ cpuThrottle: CPU_THROTTLE, elapsedMs, maxTimerDelayMs: Math.round(record.maxDelay), delaysOver50Ms: record.delays });
      test.info().annotations.push({ type: "thumbnail responsiveness", description: measured });
      // 通った回の値も CI の記録に残す。機械による揺れを後から比べるため。
      console.log(`thumbnail responsiveness: ${measured}`);
      expect(record.pageCanvasMounted, "紙面は画面の中で組み立てない").toBe(false);
      expect(record.maxDelay, "サムネイルを描く間、画面が固まり続けない").toBeLessThan(MAX_TIMER_DELAY_MS);
    } finally {
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 }).catch(() => undefined);
    }
  } finally {
    await app.close().catch(() => undefined);
    rmSync(profile, { recursive: true, force: true });
  }
});
