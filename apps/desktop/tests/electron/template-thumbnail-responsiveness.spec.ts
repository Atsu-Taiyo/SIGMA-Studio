import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { _electron as electron, expect, test, type Page } from "@playwright/test";
import { createBlankDocument } from "@/lib/blank-document";
import { openMaterial } from "./open-material";

const APP_ROOT = path.resolve(__dirname, "../..");
const devUrl = process.env.SIGMA_STUDIO_E2E_BASE_URL;
const PREPARED = Boolean(devUrl) || (existsSync(path.join(APP_ROOT, "dist-electron/main.cjs")) && existsSync(path.join(APP_ROOT, "out/index.html")));
/** 遅いパソコンの代わりに、画面のプロセスの CPU を10分の1に絞る。 */
const CPU_THROTTLE = 10;
/** 画面のプロセスの1回の処理 (Long Animation Frame) が、これ以上続いたら固まったとみなす。 */
const MAX_FRAME_MS = 200;
/** 落ち着いたとみなすには、これだけの間、この長さを超えるフレームが無いこと。 */
const SETTLED_FOR_MS = 1_000;
const SETTLED_FRAME_MS = MAX_FRAME_MS / 2;
const THUMBNAIL_COUNT = 9;
/** 測り始める前に描き上がってよい枚数。残りの6枚以上を測る。 */
const MAX_DRAWN_BEFORE_MEASURING = 3;
const IMAGE_SELECTOR = ".template-gallery-dialog img.template-gallery-card-image";

interface ResponsivenessRecord {
  /** 測り始めた時刻 (performance.now)。記録する時刻はここからの ms。 */
  since: number;
  /** 測る間で最も長かったフレーム。 */
  maxFrame: number;
  /** 100ms を超えたフレームと、その中身。落ちたときに何が長かったかを見るため。 */
  longFrames: string[];
  /** 100ms を超えたフレームが最後に終わった時刻。測る前に、画面が落ち着くのを待つのに使う。 */
  lastLongFrameEnd: number;
  /** 20ms ごとのタイマーの最大の遅れと、50ms を超えた遅れ。記録のためで、合否には使わない。 */
  maxTimerDelay: number;
  timerDelays: string[];
  imageTimes: number[];
  pageCanvasMounted: boolean;
}

interface LongAnimationFrame extends PerformanceEntry {
  renderStart?: number;
  styleAndLayoutStart?: number;
  scripts?: Array<{ invoker: string; duration: number; sourceURL: string; sourceFunctionName: string }>;
}

type ResponsivenessWindow = Window & { __thumbnailResponsiveness: ResponsivenessRecord; __takeThumbnailFrames: () => void };

/** 画面のプロセスで、100ms を超えるフレームが無いまま1秒たつのを待つ。 */
async function waitUntilSettled(page: Page): Promise<void> {
  await page.waitForFunction(
    (settledForMs) => {
      const target = window as unknown as ResponsivenessWindow;
      target.__takeThumbnailFrames();
      return performance.now() - target.__thumbnailResponsiveness.lastLongFrameEnd >= settledForMs;
    },
    SETTLED_FOR_MS,
    { timeout: 120_000, polling: 100 },
  );
}

/**
 * 公式テンプレートのサムネイルを描く間も、画面が固まらない。紙面の組み立て (テキストのエディターの生成と
 * 紙面の配置) は数秒かかることがあり、画面のプロセスで描くと、CPU を絞った条件で1回に3秒以上固まっていた。
 * サムネイルは隠した窓 (別のプロセス) で描くので、画面には描き上がった画像しか来ない。
 *
 * 測るのは、サムネイルを描いている間に画面のプロセスが自分で抱えた処理の長さ (Long Animation Frame)。
 * 以前は 20ms ごとのタイマーの遅れで測り始めをタブの切り替え直後にしていて、CI の遅い方の機械でだけ
 * 落ちていた。遅れの中身は、サムネイルとは別の次のものだった。
 * - ギャラリーを開いたこと・公式のタブを押したことに応える、編集画面全体の描き直しとごみ集め。CPU を絞ると
 *   遅い機械で 200ms を超え、測り始めた後にずれ込んでいた。どちらの後も、落ち着くのを待ってから測る。
 * - Playwright が9枚そろうのを数える問い合わせ。絞った画面のプロセスで何度も走る。そろうのは画面の中で待つ。
 * - 長いフレームの無いところでのタイマーの遅れ (CI で 311ms)。隠した窓が紙面を組む間、機械の CPU が
 *   足りず、絞った画面のプロセスに順番が回らない。画面が何かを抱えたのではないので、タイマーでは判定しない。
 * 画面の中で紙面を組み立てると、描いている間ずっと落ち着かないので、測り始める前に描き上がる枚数の上限で落ちる。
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
      await page.evaluate((settledFrameMs) => {
        const now = performance.now();
        const record: ResponsivenessRecord = {
          since: now, maxFrame: 0, longFrames: [], lastLongFrameEnd: now, maxTimerDelay: 0, timerDelays: [], imageTimes: [], pageCanvasMounted: false,
        };
        const takeFrames = (entries: PerformanceEntry[]) => {
          for (const frame of entries as LongAnimationFrame[]) {
            const end = frame.startTime + frame.duration;
            if (frame.duration > settledFrameMs) record.lastLongFrameEnd = Math.max(record.lastLongFrameEnd, end);
            if (frame.startTime < record.since) continue;
            record.maxFrame = Math.max(record.maxFrame, frame.duration);
            if (frame.duration < 100) continue;
            const render = frame.renderStart ? Math.round(end - frame.renderStart) : 0;
            const styleAndLayout = frame.styleAndLayoutStart ? Math.round(end - frame.styleAndLayoutStart) : 0;
            const scripts = (frame.scripts ?? []).map((script) => `${script.invoker} ${Math.round(script.duration)}ms ${script.sourceURL.split("/").pop()}:${script.sourceFunctionName}`);
            record.longFrames.push(`${Math.round(frame.duration)}ms@${Math.round(frame.startTime - record.since)} render=${render}ms styleLayoutPaint=${styleAndLayout}ms [${scripts.join(", ")}]`);
          }
        };
        const frames = new PerformanceObserver((list) => takeFrames(list.getEntries()));
        frames.observe({ type: "long-animation-frame" });
        const target = window as unknown as ResponsivenessWindow;
        target.__thumbnailResponsiveness = record;
        // 届いていないフレームの記録も読み込む。
        target.__takeThumbnailFrames = () => takeFrames(frames.takeRecords());
        let last = now;
        window.setInterval(() => {
          const tick = performance.now();
          const delay = tick - last - 20;
          last = tick;
          record.maxTimerDelay = Math.max(record.maxTimerDelay, delay);
          if (delay > 50) record.timerDelays.push(`${Math.round(delay)}@${Math.round(tick - record.since)}`);
        }, 20);
        new MutationObserver(() => {
          if (document.querySelector(".paged-thumbnail-host")) record.pageCanvasMounted = true;
        }).observe(document.body, { childList: true, subtree: true });
      }, SETTLED_FRAME_MS);
      // ギャラリーを開いたことへの応え (編集画面全体の描き直し) が済んでから、公式のタブを押す。
      await waitUntilSettled(page);
      await gallery.getByRole("tab", { name: "公式" }).click();
      await expect(cards).toHaveCount(THUMBNAIL_COUNT);
      // タブを押したことへの応え (札を並べる描画、編集画面全体の描き直し) が済んでから測る。
      await waitUntilSettled(page);

      // 9枚そろうのは画面の中で待つ (Playwright に数えさせると、その問い合わせも絞った画面で走る)。
      const result = await page.evaluate(async ({ imageSelector, count, timeoutMs }) => {
        const target = window as unknown as ResponsivenessWindow;
        const record = target.__thumbnailResponsiveness;
        const started = performance.now();
        Object.assign(record, { since: started, maxFrame: 0, longFrames: [], maxTimerDelay: 0, timerDelays: [], imageTimes: [] });
        const drawnBefore = document.querySelectorAll(imageSelector).length;
        return new Promise<{ drawnBefore: number; elapsedMs: number; record: ResponsivenessRecord } | null>((resolve) => {
          const check = () => {
            const drawn = document.querySelectorAll(imageSelector).length;
            while (drawnBefore + record.imageTimes.length < drawn) record.imageTimes.push(Math.round(performance.now() - started));
            if (drawn < count) return false;
            observer.disconnect();
            window.clearTimeout(timer);
            const elapsedMs = Math.round(performance.now() - started);
            // 最後の画像を受け取った処理も、フレームが終わって記録されてから読む。
            window.setTimeout(() => {
              target.__takeThumbnailFrames();
              resolve({ drawnBefore, elapsedMs, record: JSON.parse(JSON.stringify(record)) as ResponsivenessRecord });
            }, 100);
            return true;
          };
          const observer = new MutationObserver(check);
          const timer = window.setTimeout(() => {
            observer.disconnect();
            resolve(null);
          }, timeoutMs);
          if (!check()) observer.observe(document.body, { childList: true, subtree: true });
        });
      }, { imageSelector: IMAGE_SELECTOR, count: THUMBNAIL_COUNT, timeoutMs: 240_000 });
      expect(result, "9枚のサムネイルが描き上がる").not.toBeNull();
      await expect(images).toHaveCount(THUMBNAIL_COUNT);
      const { drawnBefore, elapsedMs, record } = result!;
      const measured = JSON.stringify({
        cpuThrottle: CPU_THROTTLE,
        drawnBefore,
        elapsedMs,
        maxFrameMs: Math.round(record.maxFrame),
        longFrames: record.longFrames,
        maxTimerDelayMs: Math.round(record.maxTimerDelay),
        timerDelaysOver50Ms: record.timerDelays,
        imagesAt: record.imageTimes,
      });
      test.info().annotations.push({ type: "thumbnail responsiveness", description: measured });
      // 通った回の値も CI の記録に残す。機械による揺れを後から比べるため。
      console.log(`thumbnail responsiveness: ${measured}`);
      expect(record.pageCanvasMounted, "紙面は画面の中で組み立てない").toBe(false);
      expect(drawnBefore, "描いている間も画面が落ち着き、残りのサムネイルを測れる").toBeLessThanOrEqual(MAX_DRAWN_BEFORE_MEASURING);
      expect(record.maxFrame, "サムネイルを描く間、画面が固まり続けない").toBeLessThan(MAX_FRAME_MS);
    } finally {
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 }).catch(() => undefined);
    }
  } finally {
    await app.close().catch(() => undefined);
    rmSync(profile, { recursive: true, force: true });
  }
});
