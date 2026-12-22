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

/**
 * 公式テンプレートのサムネイルを描く間も、画面が固まらない。紙面の組み立て (テキストのエディターの生成と
 * 紙面の配置) は数秒かかることがあり、画面のプロセスで描くと、CPU を絞った条件で1回に3秒以上固まっていた。
 * サムネイルは隠した窓 (別のプロセス) で描くので、画面には描き上がった画像しか来ない。
 */
for (const run of [1, 2, 3]) test(`DIAGNOSTIC run ${run}: drawing the official template thumbnails keeps the window responsive on a slow CPU`, async () => {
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
        const record = { maxDelay: 0, delays: [] as number[], last: performance.now(), pageCanvasMounted: false };
        (window as unknown as { __thumbnailResponsiveness: typeof record }).__thumbnailResponsiveness = record;
        window.setInterval(() => {
          const now = performance.now();
          const delay = now - record.last - 20;
          record.last = now;
          record.maxDelay = Math.max(record.maxDelay, delay);
          if (delay > 50) record.delays.push(Math.round(delay));
          if (delay > 50) (window as unknown as { __delayAt: number[] }).__delayAt.push(Math.round(now));
        }, 20);
        const w = window as unknown as { __loaf: unknown[]; __imgs: number[] };
        w.__loaf = []; w.__imgs = []; (window as unknown as { __delayAt: number[] }).__delayAt = [];
        new PerformanceObserver((list) => {
          for (const e of list.getEntries() as unknown as Array<Record<string, unknown> & { scripts?: Array<Record<string, unknown>> }>) {
            w.__loaf.push({ start: Math.round(e.startTime as number), dur: Math.round(e.duration as number), block: Math.round((e.blockingDuration as number) ?? 0),
              render: Math.round(((e.startTime as number) + (e.duration as number)) - (e.renderStart as number)), styleLayout: Math.round(((e.startTime as number) + (e.duration as number)) - (e.styleAndLayoutStart as number)),
              scripts: (e.scripts ?? []).map((s) => ({ inv: s.invoker, type: s.invokerType, dur: Math.round(s.duration as number), fwd: Math.round(s.forcedStyleAndLayoutDuration as number), src: String(s.sourceURL).split("/").pop() + ":" + s.sourceFunctionName + "@" + s.sourceCharPosition })) });
          }
        }).observe({ type: "long-animation-frame", buffered: false });
        new MutationObserver(() => {
          const n = document.querySelectorAll(".template-gallery-dialog img.template-gallery-card-image").length;
          if (n > w.__imgs.length) w.__imgs.push(Math.round(performance.now()));
          if (document.querySelector(".paged-thumbnail-host")) record.pageCanvasMounted = true;
        }).observe(document.body, { childList: true, subtree: true });
      });
      const traceEvents: Array<Record<string, any>> = [];
      cdp.on("Tracing.dataCollected", (e: { value: Array<Record<string, any>> }) => { traceEvents.push(...e.value); });
      await cdp.send("Tracing.start", { traceConfig: { includedCategories: ["devtools.timeline", "disabled-by-default-devtools.timeline", "v8", "v8.execute", "blink.user_timing", "toplevel", "disabled-by-default-v8.gc"] }, transferMode: "ReportEvents" });
      const started = Date.now();
      await expect(images).toHaveCount(9, { timeout: 240_000 });
      const elapsedMs = Date.now() - started;
      const traceDone = new Promise<void>((resolve) => cdp.once("Tracing.tracingComplete", () => resolve()));
      await cdp.send("Tracing.end");
      await traceDone;
      const processes = await app.evaluate(({ webContents }) => webContents.getAllWebContents().map((w) => `${w.getOSProcessId()} ${w.getURL().split("?")[0].split("/").pop()}`));
      console.log("TRACE", JSON.stringify({ processes, tasks: summarizeTrace(traceEvents) }));
      const record = await page.evaluate(() => (window as unknown as {
        __thumbnailResponsiveness: { maxDelay: number; delays: number[]; pageCanvasMounted: boolean };
      }).__thumbnailResponsiveness);
      test.info().annotations.push({
        type: "thumbnail responsiveness",
        description: JSON.stringify({ cpuThrottle: CPU_THROTTLE, elapsedMs, maxTimerDelayMs: Math.round(record.maxDelay), delaysOver50Ms: record.delays }),
      });
      const diag = await page.evaluate(() => { const w = window as unknown as { __loaf: unknown[]; __imgs: number[] }; return { loaf: w.__loaf, imgs: w.__imgs, delayAt: (window as unknown as { __delayAt: number[] }).__delayAt, now: performance.now(), traceNowUs: 0 }; });
      console.log("DIAG", JSON.stringify({ maxDelay: record.maxDelay, delays: record.delays, ...diag }));
      expect(record.pageCanvasMounted, "紙面は画面の中で組み立てない").toBe(false);
      expect.soft(record.maxDelay, "サムネイルを描く間、画面が固まり続けない").toBeLessThan(MAX_TIMER_DELAY_MS);
    } finally {
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 }).catch(() => undefined);
    }
  } finally {
    await app.close().catch(() => undefined);
    rmSync(profile, { recursive: true, force: true });
  }
});

function summarizeTrace(events: Array<Record<string, any>>) {
  const threadNames = new Map<string, string>();
  for (const e of events) if (e.ph === "M" && e.name === "thread_name") threadNames.set(`${e.pid}:${e.tid}`, e.args?.name);
  const mains = [...threadNames].filter(([, n]) => n === "CrRendererMain").map(([k]) => k);
  const out: unknown[] = [];
  for (const key of mains) {
    const evs = events.filter((e) => `${e.pid}:${e.tid}` === key && e.ph === "X" && typeof e.dur === "number").sort((a, b) => a.ts - b.ts);
    const tops = evs.filter((e) => e.name === "ThreadControllerImpl::RunTask" && e.dur > 15_000);
    for (const t of tops) {
      const end = t.ts + t.dur;
      const by = new Map<string, number>();
      for (const c of evs) {
        if (c === t || c.ts < t.ts || c.ts + c.dur > end) continue;
        let label = c.name;
        if (c.name === "FunctionCall") label += ` ${String(c.args?.data?.url ?? "").split("/").pop()}:${c.args?.data?.functionName ?? ""}:${c.args?.data?.lineNumber ?? ""}`;
        if (c.name === "EventDispatch") label += ` ${c.args?.data?.type}`;
        if (c.name === "TimerFire" || c.name === "FireAnimationFrame") label += "";
        by.set(label, Math.max(by.get(label) ?? 0, 0) + c.dur);
      }
      const top = [...by].sort((a, b) => b[1] - a[1]).filter(([n]) => !n.startsWith("V8.") && n !== "ThreadControllerImpl::RunTask").slice(0, 10).map(([n, d]) => `${n}=${Math.round(d / 1000)}`);
      out.push({ thread: key, atMs: Math.round(t.ts / 1000), durMs: Math.round(t.dur / 1000), top });
    }
  }
  return out;
}
