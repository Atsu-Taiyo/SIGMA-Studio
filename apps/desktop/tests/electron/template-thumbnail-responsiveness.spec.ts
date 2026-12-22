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
/**
 * 画面のプロセスの1回の処理 (Long Animation Frame) が、これ以上続いたら固まり続けたとみなす。
 * 10倍に絞った条件で、隠した窓で描く今は CI の遅い機械でも最大 378ms、画面の中で紙面を組み立てる
 * 不具合を戻すと最大のフレームは 4862〜9453ms (手元で3回)。その間で、機械の速さやごみ集め、ギャラリーを
 * 開いた後の編集画面全体の描き直し (負荷の高い手元で最大 850ms ほど) では越えない線にする。
 * 以前の「20ms のタイマーの遅れが 200ms 未満」は、ギャラリーを開いた後の編集画面全体の描き直しや、
 * 機械の CPU の取り合いでも越え、CI の遅い機械でだけ落ちていた。
 */
const MAX_FRAME_MS = 2_000;

interface LongAnimationFrame extends PerformanceEntry {
  scripts?: Array<{ invoker: string; duration: number }>;
}

/**
 * 公式テンプレートのサムネイルを描く間も、画面が固まらない。紙面の組み立て (テキストのエディターの生成と
 * 紙面の配置) は数秒かかることがあり、画面のプロセスで描くと、CPU を絞った条件で1回に3秒以上固まっていた。
 * サムネイルは隠した窓 (別のプロセス) で描くので、画面には描き上がった画像しか来ない。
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

    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU_THROTTLE });
    try {
      await gallery.getByRole("tab", { name: "公式" }).click();
      await expect(cards).toHaveCount(9);
      // 描き始めてから測る。タブを切り替えて9枚の札を並べる描画は、サムネイルとは別の話。
      await page.evaluate(() => {
        const record = { maxFrame: 0, longFrames: [] as string[], pageCanvasMounted: false, take: () => {} };
        (window as unknown as { __thumbnailResponsiveness: typeof record }).__thumbnailResponsiveness = record;
        const since = performance.now();
        const takeFrames = (entries: PerformanceEntry[]) => {
          for (const frame of entries as LongAnimationFrame[]) {
            if (frame.startTime < since) continue;
            record.maxFrame = Math.max(record.maxFrame, frame.duration);
            if (frame.duration < 100) continue;
            const scripts = (frame.scripts ?? []).map((script) => `${script.invoker} ${Math.round(script.duration)}ms`);
            record.longFrames.push(`${Math.round(frame.duration)}ms@${Math.round(frame.startTime - since)} [${scripts.join(", ")}]`);
          }
        };
        const frames = new PerformanceObserver((list) => takeFrames(list.getEntries()));
        frames.observe({ type: "long-animation-frame" });
        record.take = () => takeFrames(frames.takeRecords());
        new MutationObserver(() => {
          if (document.querySelector(".paged-thumbnail-host")) record.pageCanvasMounted = true;
        }).observe(document.body, { childList: true, subtree: true });
      });
      const started = Date.now();
      await expect(images).toHaveCount(9, { timeout: 240_000 });
      const elapsedMs = Date.now() - started;
      const record = await page.evaluate(() => {
        const current = (window as unknown as {
          __thumbnailResponsiveness: { maxFrame: number; longFrames: string[]; pageCanvasMounted: boolean; take: () => void };
        }).__thumbnailResponsiveness;
        current.take();
        return { maxFrame: current.maxFrame, longFrames: current.longFrames, pageCanvasMounted: current.pageCanvasMounted };
      });
      const measured = JSON.stringify({ cpuThrottle: CPU_THROTTLE, elapsedMs, maxFrameMs: Math.round(record.maxFrame), longFrames: record.longFrames });
      test.info().annotations.push({ type: "thumbnail responsiveness", description: measured });
      // 合否の線より下の揺れも、通った回の値として CI の記録に残す。
      console.log(`thumbnail responsiveness: ${measured}`);
      expect(record.pageCanvasMounted, "紙面は画面の中で組み立てない").toBe(false);
      expect(record.maxFrame, "サムネイルを描く間、画面が固まり続けない").toBeLessThan(MAX_FRAME_MS);
    } finally {
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 }).catch(() => undefined);
    }
  } finally {
    await app.close().catch(() => undefined);
    rmSync(profile, { recursive: true, force: true });
  }
});
