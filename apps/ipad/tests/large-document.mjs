// Build each revision with build-web.mjs (save Web/) and tests/browser/pc-page/build.mjs <pc-dir>.
// SIGMA_NOTE_TEST_PORT=4451 node apps/ipad/tests/large-document.mjs <old-web> <new-web> <old-pc> <new-pc>
import assert from "node:assert/strict";
import { join } from "node:path";
import { chromium, devices, webkit } from "playwright";

const paragraph = (id, text) => ({ id, type: "paragraph", children: [{ type: "text", text }] });
const long = "数列の極限を調べるときは、まず単調性と有界性を確かめる。次に収束する値を式から求め、最後に元の条件へ戻して正しいかを確かめる。";
const material = {
  version: "2.0", docId: "doc_793", metadata: { title: "大きい教材" },
  content: [paragraph("top", "はじめに"), ...Array.from({ length: 300 }, (_, n) => ({
    type: "problem", id: "q" + n, tags: [], lead: [paragraph("lead" + n, "次の問いに答えよ。")],
    prompt: [paragraph("ask" + n, "第" + n + "問を解け。"), paragraph("askb" + n, long)],
    hints: [paragraph("h" + n, "条件を整理する。")],
    solution: [paragraph("a" + n, "答え" + n + "は次の通り。"), paragraph("ab" + n, long)],
  })), paragraph("last", "おわり")],
  outputProfiles: { student: {}, teacher: { showSolutions: true, showHints: true }, answerBook: { includeAnswers: true, onlySolutions: true } },
};

async function desktop(page) {
  const style = await page.evaluate(() => {
    const samples = [];
    for (let i = 0; i < 11; i++) {
      const el = document.createElement("section");
      el.className = "whiteboard-style-card";
      void document.body.offsetHeight;
      const start = performance.now();
      document.body.append(el);
      void document.body.offsetHeight;
      samples.push(performance.now() - start);
      el.remove();
    }
    return samples.slice(2).sort((a, b) => a - b)[4];
  });
  await page.locator('[data-sigma-doc-id="top"]').first().click();
  await page.keyboard.press("End");
  await page.waitForTimeout(700);
  await page.evaluate(() => {
    document.addEventListener("keydown", () => {
      window.keyStart = performance.now();
      new MutationObserver(() => { window.lastChange = performance.now(); }).observe(document.querySelector(".page-canvas"),
        { attributes: true, characterData: true, childList: true, subtree: true });
    }, { once: true, capture: true });
  });
  await page.keyboard.press("z");
  await page.waitForFunction(() => window.material.content[0].children.some(c => c.text?.includes("z"))
    && performance.now() - window.lastChange >= 600);
  return { style, key: await page.evaluate(() => window.lastChange - window.keyStart) };
}

async function tablet(page) {
  await page.getByRole("button", { name: "ページ一覧", exact: true }).first().click();
  await page.waitForTimeout(1500);
  const result = await page.evaluate(async () => {
    const list = document.querySelector(".notebook-thumbs");
    await new Promise(requestAnimationFrame);
    const start = performance.now();
    let sync = 0;
    for (let i = 1; i <= 36; i++) {
      const now = performance.now();
      list.scrollTop = i * 125;
      sync += performance.now() - now;
      await new Promise(requestAnimationFrame);
    }
    return { frame: (performance.now() - start) / 36, sync: sync / 36, scroll: list.scrollTop, pages: list.children.length };
  });
  assert.equal(result.scroll, 4500);
  return result;
}

const roots = process.argv.slice(2);
assert.equal(roots.length, 4);
const url = "http://127.0.0.1:" + (process.env.SIGMA_NOTE_TEST_PORT ?? 4451) + "/";
async function run(browser, pc, side) {
  const root = roots[(pc ? 2 : 0) + side];
  const page = await browser.newPage({ ...pc ? { viewport: { width: 1500, height: 1100 } } : devices["iPad Pro 11"], locale: "ja-JP" });
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.route(url + "**", route => route.fulfill({ path: join(root, new URL(route.request().url()).pathname) }));
  await page.addInitScript(doc => {
    if (doc) localStorage.setItem("sigma-ipad", JSON.stringify(doc));
    const check = () => {
      if (document.querySelector('.page-canvas [data-sigma-doc-id="top"]')) {
        window.paper ??= performance.now();
        if (!document.querySelector(".startup-splash,.sigma-studio-editor-loading-cover,.note-loading")) {
          window.visible = performance.now();
          return;
        }
      }
      requestAnimationFrame(check);
    };
    requestAnimationFrame(check);
  }, pc ? null : material);
  await page.goto(url + "index.html");
  if (pc) await page.evaluate(doc => window.openMaterial(doc), material);
  await page.waitForFunction(() => window.visible);
  await page.waitForTimeout(1200);
  await page.evaluate(() => document.fonts.ready);
  const stats = await page.evaluate(() => ({
    paper: window.paper, visible: window.visible, elements: document.querySelectorAll("*").length,
    areas: document.querySelectorAll("[data-problem-id]").length, editors: document.querySelectorAll(".page-flow [contenteditable=true]").length,
  }));
  assert.equal(stats.areas, 1200);
  const timings = pc ? await desktop(page) : await tablet(page);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ root, ...stats, ...timings }));
  await page.close();
}

for (const engine of [chromium, webkit]) {
  const browser = await engine.launch({ headless: true });
  try {
    console.log(engine.name(), browser.version());
    for (let i = 0; i < 5; i++) {
      for (const side of [i % 2, 1 - i % 2]) await run(browser, engine === chromium, side);
    }
  } finally {
    await browser.close();
  }
}
