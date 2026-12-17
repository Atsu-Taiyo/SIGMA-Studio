import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { _electron, expect, test, webkit } from "@playwright/test";
import { createScaledProblems } from "../fixtures/perf-problem-document";
import { installDesktopRuntimeMock } from "./desktop-runtime-mock";

test.skip(process.env.SIGMA_PERF_PROBE !== "1", "perf:probe --scale");

function processRows() {
  return execFileSync("ps", ["-axo", "pid=,ppid=,rss=,comm="], { encoding: "utf8" })
    .trim().split("\n").map(line => line.trim().split(/\s+/));
}

function rendererKiB(root: number, existing: Set<string>) {
  const rows = processRows();
  // macOS starts WebKit's XPC process under launchd. Count it only when exactly
  // one new Playwright WebContent process appeared during the run.
  const web = rows.filter(row => !existing.has(row[0]) &&
    /ms-playwright\/webkit-.*\/com\.apple\.WebKit\.WebContent\.Development$/.test(row.slice(3).join(" ")));
  const children = new Set([root]);
  let size = 0;
  while (size !== children.size) {
    size = children.size;
    for (const [pid, parent] of rows) if (children.has(Number(parent))) children.add(Number(pid));
  }
  const rss = Math.max(...rows.filter(row => children.has(Number(row[0])) &&
    /WebContent|Renderer|WebProcess/.test(row.slice(3).join(" "))).map(row => Number(row[2])));
  return Number.isFinite(rss) ? rss : web.length === 1 ? Number(web[0][2]) : null;
}

for (const engine of ["electron", "webkit"]) {
  for (const [size, count] of Object.entries({ S: 18, M: 90, L: 360 })) {
    test(`${engine} ${size}`, async ({}, info) => {
      test.setTimeout(900_000);
      const existing = new Set(processRows().map(row => row[0]));
      const app = engine === "electron" ? await _electron.launch({
        args: [`--user-data-dir=${info.outputPath("profile")}`, "tests/fixtures/perf-window.mjs"],
      }) : null;
      const server = app ? null : await webkit.launchServer();
      try {
        const page = app ? await app.firstWindow() : await (await webkit.connect(server!.wsEndpoint())).newPage();
        await page.setViewportSize({ width: 1600, height: 1000 });
        const errors: string[] = [];
        page.on("pageerror", error => errors.push(error.message));
        await installDesktopRuntimeMock(page, createScaledProblems(count));
        const block = (i: number) => page.locator(`.ProseMirror[contenteditable=true] > [data-sigma-doc-id="perf_prob_${i}_prompt_0"]`).first();
        await page.goto(process.env.SIGMA_STUDIO_E2E_BASE_URL!, { waitUntil: "domcontentloaded", timeout: 300_000 });
        await block(0).waitFor({ timeout: 300_000 });
        // Slow opens can outlast the idle delay for either home-screen invitation.
        const invitation = page.getByRole("dialog").filter({ hasText: /使い方を見て|GitHubのStar/ });
        if (await invitation.isVisible()) {
          await page.keyboard.press("Escape");
          await invitation.waitFor({ state: "hidden" });
        }
        const focus = async (index: number) => {
          const target = block(index);
          await target.evaluate(element => {
            const editor = element.closest<HTMLElement>(".ProseMirror");
            if (!editor?.isContentEditable) throw Error("editor unavailable");
            element.scrollIntoView({ block: "center" });
            editor.focus({ preventScroll: true });
            const selection = window.getSelection()!;
            selection.collapse(element, 0);
            if (document.activeElement !== editor) throw Error("focus failed");
          });
          return target;
        };
        await focus(0);
        const openMs = await page.evaluate(() => performance.now());
        await page.waitForTimeout(1500);
        const canvas = page.locator("[data-page-count]").first();
        const openingPages = Number(await canvas.getAttribute("data-page-count"));
        const rss = rendererKiB((app?.process() ?? server!.process()).pid!, existing);
        const samples = [];
        const jumps = [];
        for (const fraction of [0.03, 0.5, 0.97]) {
          const started = Date.now();
          const scroll = await canvas.evaluate((el, ratio) => {
            const scroller = el.closest(".editor-canvas")!;
            const rect = scroller.getBoundingClientRect();
            return {
              x: rect.left + rect.width / 2, y: rect.top + rect.height / 2,
              delta: ratio * (scroller.scrollHeight - scroller.clientHeight) - scroller.scrollTop,
            };
          }, fraction);
          await page.mouse.move(scroll.x, scroll.y);
          await page.mouse.wheel(0, scroll.delta);
          const index = Math.floor(count * fraction);
          await block(index).waitFor({ timeout: 30_000 });
          const target = await focus(index);
          jumps.push({ fraction, ms: Date.now() - started, editors: await page.locator(".ProseMirror[contenteditable=true]").count() });
          await page.waitForTimeout(500);
          for (let i = 0; i < 5; i++) {
            await page.waitForTimeout(500);
            samples.push(await target.evaluate(async el => {
              const perf = (window as unknown as { __SIGMA_STUDIO_PERFORMANCE__: {
                productionBuild: boolean; counters: Record<string, number>;
              } }).__SIGMA_STUDIO_PERFORMANCE__;
              if (!perf.productionBuild) throw Error("production build required");
              const before = { ...perf.counters };
              const delta = (key: string) => (perf.counters[key] ?? 0) - (before[key] ?? 0);
              const text = el.textContent!;
              const start = performance.now();
              if (!document.execCommand("insertText", false, "あ")) throw Error("input rejected");
              await new Promise(requestAnimationFrame);
              const ms = performance.now() - start;
              if (el.textContent!.length !== text.length + 1) throw Error("missing character");
              await new Promise(requestAnimationFrame);
              await new Promise(requestAnimationFrame);
              return {
                ms, threeFramesMs: performance.now() - start,
                renders: delta("TextFlowEditor.render"),
                invalidations: Object.fromEntries(Object.keys(perf.counters)
                  .filter(key => key.includes("fullDirty.") && delta(key))
                  .map(key => [key, delta(key)])),
                full: delta("PageCanvasEditor.measure.all"),
                dirty: delta("PageCanvasEditor.measure.dirtyUnit"),
                math: delta("InlineMathNodeView.mount"),
              };
            }));
          }
        }
        await page.waitForTimeout(1500);
        const pages = Number(await canvas.getAttribute("data-page-count"));
        const finalKiB = rendererKiB((app?.process() ?? server!.process()).pid!, existing);
        const report = { jumps, openingPages, finalKiB, revision: process.env.SIGMA_PERF_REVISION, engine, size, count, pages, openMs, rendererKiB: rss, samples, errors };
        console.log(JSON.stringify(report));
        const dir = process.env.SIGMA_PERF_OUT!;
        mkdirSync(dir, { recursive: true });
        writeFileSync(path.join(dir, `${engine}-${size}.json`), JSON.stringify(report));
        expect(errors).toEqual([]);
        expect(pages).toBeGreaterThan(1);
      } finally {
        await app?.close();
        await server?.close();
      }
    });
  }
}
