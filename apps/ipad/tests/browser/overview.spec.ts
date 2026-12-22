import { loadavg } from "node:os";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { compare, drawn, handwriting, play, quantiles } from "./handwriting";
import { filledNote, inkInApp, openInApp } from "./fixtures";
import { button, line, LONG, open, pencil, reopen, sample, saved, text } from "./notebook";

const shot = async (page: Page, name: string) => {
  if (!process.env.SIGMA_OVERVIEW_SHOTS) return;
  await page.waitForFunction(() => [...document.querySelectorAll(".notebook-thumbs > button")].every(cell => {
    const box = cell.getBoundingClientRect();
    return box.bottom < 60 || box.top > innerHeight - 60 || cell.querySelector(".notebook-thumb");
  }));
  await page.screenshot({ path: resolve(process.env.SIGMA_OVERVIEW_SHOTS, name + ".png"), scale: "css" });
};

function pages(count: number, strokes: number) {
  const doc = filledNote(count, strokes);
  // A sheet pin stores a local offset, whereas the shape's fallback y is in the whole note.
  for (const s of doc.pageLayout.overlay.overlaySnapshot.shapes) s.props.ink.pin.dy = s.y % 1147;
  return doc;
}

test("50ページ・5千画で最初の紙面が出るまで", async ({ page }) => {
  const doc = pages(50, 100);
  await openInApp(page, doc);
  await expect(page.locator(".notebook-count")).toHaveText("1 / 50");
  for (const run of ["cold", "warm"]) {
    const load = loadavg();
    const elapsed = await page.evaluate(async () => {
      const start = performance.now();
      document.querySelector<HTMLButtonElement>(".notebook-count")!.click();
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
      while (document.querySelectorAll(".notebook-thumbs [aria-current] [data-ink-brush]").length < 100) await frame();
      await frame();
      await frame();
      return performance.now() - start;
    });
    console.log({ run, load, elapsed });
    await expect(page.locator(".notebook-thumb").first().locator("[data-ink-brush]")).toHaveCount(100);
    expect(await page.locator(".notebook-thumb").count()).toBeLessThan(50);
    await button(page, "ページ一覧を閉じる").click();
  }
  const before = new Set(doc.pageLayout.overlay.overlaySnapshot.shapes.map(s => s.id));
  const { strokes, steps } = handwriting(16);
  const played = await play(page, steps);
  await button(page, "ページ一覧").click();
  await expect(button(page, "1 ページ").locator("[data-ink-brush]")).toHaveCount(116);
  await button(page, "ページ一覧を閉じる").click();
  await expect.poll(async () => (await inkInApp(page)).length).toBe(5016);
  expect(compare(strokes, await drawn(page, before))).toMatchObject({ missing:0, joined:0, short:0, extra:0 });
  const next = quantiles(played.events.filter(e => e.type === "down").slice(1).map(e => e.late));
  console.log({ nextStroke:next });
  expect(next.median).toBeLessThan(50);
  expect(next.p95).toBeLessThan(250);
});

test("全画面の一覧と拡大、移動、何も変えずに閉じる", async ({ page }) => {
  const doc = pages(24, 4);
  doc.pageLayout.background = "lines";
  doc.pageLayout.sections.forEach((section, i) => Object.assign(section, { background: ["lines","cornell","grid","none"][i % 4] }));
  doc.content = doc.content.map((block, i) => ({ ...block, ...text("p_" + i, (i + 1) + "　" + LONG.repeat(1 + i % 4)) }));
  await open(page, doc);
  await pencil(page, line(150, 400, 350, 460));
  await button(page, "ページ一覧").click();
  await expect(button(page, "1 ページ").locator("[data-ink-brush]")).toHaveCount(5);
  await button(page, "ページ一覧を閉じる").click();
  await pencil(page, line(170, 470, 330, 530));
  await button(page, "ページ一覧").click();
  await expect(button(page, "1 ページ").locator("[data-ink-brush]")).toHaveCount(6);
  await button(page, "22 ページ").click();
  await expect(page.locator(".notebook-count")).toHaveText("22 / 24");
  const location = () => page.locator(".editor-canvas").evaluate(el =>
    [el.scrollLeft, el.scrollTop, el.querySelector(".page-canvas")!.getBoundingClientRect().width]);
  await expect.poll(async () => (await location())[1]).toBeGreaterThan(24000);
  await page.evaluate(async () => {
    const el = document.querySelector(".editor-canvas")!;
    let top;
    do {
      top = el.scrollTop;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    } while (top !== el.scrollTop);
  });
  const before = await location();
  await button(page, "ページ一覧").click();
  const current = button(page, "22 ページ");
  await expect(current).toBeInViewport();
  await expect(current).toHaveAttribute("aria-current", "page");
  await expect(current).toContainText("数列");
  await expect(current.locator("[data-ink-brush]")).toHaveCount(4);
  await page.evaluate(() => {
    for (const [phase, scale] of [["began", 1], ["changed", 1.6], ["ended", 1.6]]) {
      window.dispatchEvent(new CustomEvent("sigma-pinch", { detail:{ phase, scale, x:300, y:400 } }));
    }
  });
  await button(page, "大きくする").click();
  await expect(current).toBeInViewport();
  await button(page, "ページ一覧を閉じる").click();
  expect(await location()).toEqual(before);
  for (const [name, width, height] of [["landscape",1194,834],["portrait",834,1194],["narrow",375,800]] as const) {
    await page.setViewportSize({ width, height });
    if (width < 600) await button(page, "その他").click();
    await button(page, "ページ一覧").click();
    const list = page.getByRole("dialog", { name: "ページ一覧" });
    await expect(list).toBeVisible();
    await expect(list.locator("[aria-current]")).toBeInViewport();
    await expect(list.locator("[aria-current] [data-ink-brush]")).toHaveCount(4);
    expect(await list.evaluate(el => [el.clientWidth, el.clientHeight, el.scrollWidth])).toEqual([width, height, width]);
    await shot(page, name);
    await button(page, "ページ一覧を閉じる").click();
  }
});

test("区間のない教材も、自動で次の紙に流れる教材も、閲覧と移動だけ", async ({ page }) => {
  const doc = sample(Array.from({ length: 32 }, (_, i) => text("p_"+i, LONG.repeat(2))));
  await open(page, doc);
  await button(page, "ページ一覧").click();
  await expect(button(page, "選ぶ")).toHaveCount(0);
  await expect(button(page, "削除")).toHaveCount(0);
  await expect(button(page, "複製")).toHaveCount(0);
  await button(page, "2 ページ").click();
  await expect(page.locator(".notebook-count")).toHaveText(/^2 /);
});

async function select(page: Page, number: number) {
  await button(page, "ページ一覧").click();
  await button(page, "選ぶ").click();
  await button(page, number + " ページ").click();
}

function illustrated() {
  const doc = pages(6, 2);
  doc.content = doc.content.map((block, i) => ({ ...block, ...text("p_"+i, (i+1) + "　" + LONG.repeat(i+1)) }));
  const snapshot = doc.pageLayout.overlay.overlaySnapshot;
  const figure = { type:"geo", id:"figure", x:150, y:300, stackLayer:"foreground", anchor:{ type:"page" }, locked:true,
    props:{ geo:"rectangle", w:240, h:140, color:"#1e263b", fill:"none", labelColor:"black", dash:"solid", size:"m" } };
  Object.assign(snapshot.shapes[1].props.ink, { pin:{ type:"figure", shapeId:"figure", rx:.5, ry:.5 } });
  return { ...doc, pageLayout: { ...doc.pageLayout, background:"lines", overlay:{ overlaySnapshot:{
    ...snapshot, shapes:[figure,...snapshot.shapes],
  } } } };
}

test("長押しで1枚目を4枚目へ移動し、図と線が同じ紙に残る。取り消しは1回", async ({ page }) => {
  await open(page, illustrated());
  await button(page, "ページ一覧").click();
  const first = button(page, "1 ページ"), last = button(page, "4 ページ");
  await expect(first.locator("[data-overlay-shape-id=figure]")).toHaveCount(1);
  const a = (await first.boundingBox())!, b = (await last.boundingBox())!;
  await page.mouse.move(a.x + a.width/2, a.y + a.height/2);
  await page.mouse.down();
  await expect(page.locator(".notebook-lift")).toBeVisible();
  await page.mouse.move(b.x + b.width/3, b.y + b.height*.7, { steps:8 });
  await expect(last).toHaveAttribute("data-destination","true");
  await shot(page, "drag");
  await page.mouse.up();
  await expect(page.getByRole("dialog", { name:"ページ一覧" })).toHaveCount(0);
  const order = async () => (await saved(page)).content.map((b:{ id:string }) => b.id);
  await expect.poll(order).toEqual(["p_1","p_2","p_3","p_0","p_4","p_5"]);
  await button(page, "ページ一覧").click();
  await expect(first.locator("[data-overlay-shape-id=stroke_fixture_2]")).toHaveCount(1);
  await expect(last.locator("[data-overlay-shape-id=figure]")).toHaveCount(1);
  await expect(last.locator("[data-overlay-shape-id=stroke_fixture_0]")).toHaveCount(1);
  await expect(last.locator("[data-overlay-shape-id=stroke_fixture_1]")).toHaveCount(1);
  await button(page, "ページ一覧を閉じる").click();
  await button(page, "取り消す").click();
  await expect.poll(order).toEqual(["p_0","p_1","p_2","p_3","p_4","p_5"]);
  await reopen(page);
  await button(page, "ページ一覧").click();
  await expect(first.locator("[data-overlay-shape-id=figure]")).toHaveCount(1);
  await expect(first.locator("[data-ink-brush]")).toHaveCount(2);
});

test("複製の参照先、途中への追加と削除、取り消し、保存と再読込", async ({ page }) => {
  await open(page, illustrated());
  await select(page, 1);
  await button(page, "複製").click();
  await expect(page.locator(".notebook-count")).toHaveText(/\/ 7$/);
  const doc = await saved(page);
  const shapes = doc.pageLayout.overlay.overlaySnapshot.shapes;
  const copy = shapes.find((s:{type:string; id:string}) => s.type === "geo" && s.id !== "figure");
  const stride = Number(await page.locator(".editor-canvas .page-canvas").getAttribute("data-page-stride"));
  expect(copy.y).toBeCloseTo(300 + stride, 1);
  expect(shapes.some((s:typeof copy) => s.props.ink?.pin?.shapeId === copy.id)).toBe(true);
  expect(shapes.some((s:typeof copy) => s.props.ink?.pin?.sectionId === doc.pageLayout.sections[1].id)).toBe(true);
  await select(page, 2);
  await button(page, "次に追加").click();
  await expect(page.locator(".notebook-count")).toHaveText(/\/ 8$/);
  await select(page, 2);
  await button(page, "削除").click();
  await expect(page.locator(".notebook-count")).toHaveText(/\/ 7$/);
  expect((await saved(page)).pageLayout.overlay.overlaySnapshot.shapes).toHaveLength(13);
  await button(page, "取り消す").click();
  await expect(page.locator(".notebook-count")).toHaveText(/\/ 8$/);
  await saved(page);
  await reopen(page);
  await button(page, "ページ一覧").click();
  await expect(button(page, "2 ページ").locator("[data-ink-brush]")).toHaveCount(2);
  await expect(button(page, "3 ページ").locator("[data-ink-brush]")).toHaveCount(0);
  await expect(button(page, "4 ページ").locator("[data-overlay-shape-id=stroke_fixture_2]")).toHaveCount(1);
});

test("選んだ紙の画像とPDFは印刷面が整ってからアプリへ渡す", async ({ page }) => {
  await openInApp(page, pages(3, 2));
  await select(page, 2);
  await shot(page, "selected");
  for (const [label, format] of [["画像","png"],["PDF","pdf"]]) {
    await button(page,label).click();
    const message = () => page.evaluate(format => window.tablet.sent.find(m => m.action === "pageOutput" && (m.output as {format:string}).format === format)?.output as { surface:string; page:number; revision:number }, format);
    await expect.poll(message, {timeout:15000}).toMatchObject({ page:1, format });
    const { surface, revision } = await message();
    const rendered = page.locator(`[data-paged-surface-id="${surface}"]`);
    await expect(rendered).toHaveAttribute("data-paged-surface-state","ready");
    await expect(rendered).toHaveAttribute("data-paged-surface-revision",String(revision));
    await expect(rendered.locator(".paged-surface-pages .paged-surface-page").nth(1).locator("[data-overlay-shape-id=stroke_fixture_2]")).toHaveCount(1);
    await page.evaluate(detail => window.dispatchEvent(new CustomEvent("sigma-page-output",{detail})), surface);
    await expect(rendered).toHaveCount(0);
  }
});

test("一区間の本文が紙をまたぐ間は並べ替えと選択が出ない", async ({ page }) => {
  const doc = pages(1, 0);
  const content = Array.from({length:32}, (_,i) => text("p_"+i, LONG.repeat(2)));
  await open(page, { ...doc, content });
  await button(page,"ページ一覧").click();
  await expect(button(page,"2 ページ")).toBeVisible();
  await expect(button(page,"選ぶ")).toHaveCount(0);
  const first = button(page,"1 ページ");
  await first.hover();
  await page.mouse.down();
  await page.waitForTimeout(550);
  await expect(page.locator(".notebook-lift")).toHaveCount(0);
  await page.mouse.up();
});
