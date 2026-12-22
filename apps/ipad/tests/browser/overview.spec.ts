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

const overview = (page: Page) => page.getByRole("dialog", { name:"ページ一覧" });
/** The list stays open after a change. Undo and redo are in it as well. */
const undoHere = (page: Page) => overview(page).getByRole("button", { name:"取り消す", exact:true }).click();
async function select(page: Page, number: number) {
  if (!await overview(page).count()) await button(page, "ページ一覧").click();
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
  await page.mouse.move(a.x + a.width*.82, a.y + a.height/2);
  await page.mouse.down();
  await expect(page.locator(".notebook-lift")).toBeVisible();
  await page.mouse.move(b.x + b.width*.58, b.y + b.height*.7, { steps:8 });
  await expect(last).toHaveAttribute("data-destination","after");
  await shot(page, "drag");
  await page.mouse.up();
  const order = async () => (await saved(page)).content.map((b:{ id:string }) => b.id);
  await expect.poll(order).toEqual(["p_1","p_2","p_3","p_0","p_4","p_5"]);
  await expect(overview(page)).toBeVisible();
  await expect(first.locator("[data-overlay-shape-id=stroke_fixture_2]")).toHaveCount(1);
  await expect(last.locator("[data-overlay-shape-id=figure]")).toHaveCount(1);
  await expect(last.locator("[data-overlay-shape-id=stroke_fixture_0]")).toHaveCount(1);
  await expect(last.locator("[data-overlay-shape-id=stroke_fixture_1]")).toHaveCount(1);
  await undoHere(page);
  await expect.poll(order).toEqual(["p_0","p_1","p_2","p_3","p_4","p_5"]);
  await expect(first.locator("[data-overlay-shape-id=figure]")).toHaveCount(1);
  await expect(last.locator("[data-overlay-shape-id=figure]")).toHaveCount(0);
  await overview(page).getByRole("button", { name:"やり直す", exact:true }).click();
  await expect(last.locator("[data-overlay-shape-id=figure]")).toHaveCount(1);
  await undoHere(page);
  await expect(first.locator("[data-overlay-shape-id=figure]")).toHaveCount(1);
  await reopen(page);
  await button(page, "ページ一覧").click();
  await expect(first.locator("[data-overlay-shape-id=figure]")).toHaveCount(1);
  await expect(first.locator("[data-ink-brush]")).toHaveCount(2);
});

// The text which comes first is drawn by an editor of its own. After its sheet was moved there, the paper
// waited for that editor for good, and no page which was added later appeared.
test("先頭の紙を入れ替えた後も、追加と複製で紙が増え、線は元の紙に残る", async ({ page }) => {
  const doc = pages(2, 1);
  doc.pageLayout.overlay.overlaySnapshot.shapes.pop();
  await open(page, doc);
  const count = page.locator(".notebook-count");
  const ink = async () => page.locator(".notebook-thumbs > button").evaluateAll(cells => cells.map(cell => cell.querySelectorAll("[data-ink-brush]").length));
  await button(page, "ページ一覧").click();
  const a = (await button(page, "1 ページ").boundingBox())!, b = (await button(page, "2 ページ").boundingBox())!;
  await page.mouse.move(a.x + a.width/2, a.y + a.height/2);
  await page.mouse.down();
  await expect(page.locator(".notebook-lift")).toBeVisible();
  await page.mouse.move(b.x + b.width*.8, b.y + b.height/2, { steps:5 });
  await page.mouse.up();
  await select(page, 2);
  await button(page, "複製").click();
  await expect(count).toHaveText(/\/ 3$/);
  await expect.poll(ink).toEqual([0,1,1]);
  await button(page, "ページ一覧を閉じる").click();
  await button(page, "その他").click();
  await button(page, "ページを追加").click();
  await expect(count).toHaveText(/\/ 4$/);
  await saved(page);
  await reopen(page);
  await expect(count).toHaveText(/\/ 4$/);
  await button(page, "ページ一覧").click();
  // The page was added after the one on the screen, which is the first.
  await expect.poll(ink).toEqual([0,0,1,1]);
});

test("長い一覧でも、動かした紙と複製した紙が見える所に残り、文章だけの紙も新しい並びで描かれる", async ({ page }) => {
  await page.setViewportSize({ width:834, height:1194 });
  const doc = pages(40, 0);
  doc.content = doc.content.map((block, i) => ({ ...block, ...text("p_"+i, "紙" + (i+1) + "の文章") }));
  await open(page, doc);
  await button(page, "ページ一覧").click();
  const list = page.locator(".notebook-thumbs"), cell = (n: number) => button(page, n + " ページ");
  await cell(38).scrollIntoViewIfNeeded();
  await expect(cell(38)).toContainText("紙38の文章");
  const place = await list.evaluate(node => node.scrollTop);
  expect(place).toBeGreaterThan(200);
  const a = (await cell(38).boundingBox())!, b = (await cell(36).boundingBox())!;
  await page.mouse.move(a.x + a.width/2, a.y + a.height/2);
  await page.mouse.down();
  await expect(page.locator(".notebook-lift")).toBeVisible();
  await page.mouse.move(b.x + b.width*.2, b.y + b.height/2, { steps:5 });
  await page.mouse.up();
  await expect(cell(36)).toContainText("紙38の文章");
  await expect(cell(37)).toContainText("紙36の文章");
  await expect(cell(36)).toBeInViewport();
  expect(Math.abs(await list.evaluate(node => node.scrollTop) - place)).toBeLessThan(5);
  await select(page, 40);
  await button(page, "複製").click();
  await expect(cell(41)).toContainText("紙40の文章");
  await expect(cell(41)).toBeInViewport();
  // A press on a page goes there and closes the list.
  await cell(41).click();
  await expect(overview(page)).toHaveCount(0);
  await expect(page.locator(".notebook-count")).toHaveText("41 / 41");
});

test("行末の右と次の行頭の左は同じ挿入位置になる", async ({ page }) => {
  await page.setViewportSize({ width:834, height:1194 });
  await open(page, pages(9, 1));
  await button(page, "ページ一覧").click();
  const cells = page.locator(".notebook-thumbs > button");
  const row = await cells.evaluateAll(nodes => nodes.filter(n => n.getBoundingClientRect().top === nodes[0].getBoundingClientRect().top).length);
  expect(row).toBeGreaterThan(1);
  expect(row).toBeLessThan(8);
  await cells.last().hover();
  await page.mouse.down();
  await expect(page.locator(".notebook-lift")).toBeVisible();
  for (const [index, side] of [[row-1,"after"], [row,"before"]] as const) {
    const cell = cells.nth(index);
    const box = (await cell.boundingBox())!;
    await page.mouse.move(box.x + box.width * (side === "after" ? .85 : .15), box.y + box.height/2);
    await expect(cell).toHaveAttribute("data-destination",side);
    await expect(page.locator("[data-destination]")).toHaveCount(1);
    expect(await cell.evaluate((node, side) => {
      const line = getComputedStyle(node, "::after");
      return parseFloat(line[side === "after" ? "right" : "left"]) < 0 && parseFloat(line.height) > 100 && parseFloat(line.width) <= 4;
    }, side)).toBe(true);
  }
  await page.mouse.up();
  const order = Array.from({length:8}, (_, i) => "p_"+i);
  order.splice(row, 0, "p_8");
  await expect.poll(async () => (await saved(page)).content.map((b:{id:string}) => b.id)).toEqual(order);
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
  await undoHere(page);
  await expect(page.locator(".notebook-count")).toHaveText(/\/ 8$/);
  await saved(page);
  await reopen(page);
  await button(page, "ページ一覧").click();
  await expect(button(page, "2 ページ").locator("[data-ink-brush]")).toHaveCount(2);
  await expect(button(page, "3 ページ").locator("[data-ink-brush]")).toHaveCount(0);
  await expect(button(page, "4 ページ").locator("[data-overlay-shape-id=stroke_fixture_2]")).toHaveCount(1);
});

test("離れたページをまとめて複製・削除し、全削除も各1回で取り消せる", async ({ page }) => {
  await open(page, illustrated());
  const checkCount = (n:number) => expect(page.locator(".notebook-count")).toHaveText(new RegExp("/ " + n + "$"));
  const original = await saved(page);
  const selectPair = async () => {
    await select(page, 3);
    await button(page, "1 ページ").tap();
  };
  const undo = async () => {
    await undoHere(page);
    await checkCount(6);
    const restored = await saved(page);
    expect(restored.content).toEqual(original.content);
    expect(restored.pageLayout.overlay).toEqual(original.pageLayout.overlay);
  };
  await selectPair();
  await button(page, "複製").click();
  await checkCount(8);
  const copy = await saved(page);
  expect(copy.content.slice(3,5).map((b:{ children:unknown }) => b.children)).toEqual([original.content[0].children,original.content[2].children]);
  for (const n of [1,3,4,5]) await expect(button(page,n+" ページ").locator("[data-ink-brush]")).toHaveCount(2);
  await expect(button(page, "6 ページ").locator("[data-overlay-shape-id=stroke_fixture_6]")).toHaveCount(1);
  await undo();
  await selectPair();
  await button(page, "削除").click();
  await checkCount(4);
  const reduced = await saved(page);
  expect(reduced.content.map((b:{ id:string }) => b.id)).toEqual(["p_1","p_3","p_4","p_5"]);
  expect(reduced.pageLayout.overlay.overlaySnapshot.shapes).toHaveLength(8);
  await undo();
  await select(page, 1);
  for (let n=2; n<=6; n++) await button(page,n+" ページ").click();
  await button(page, "削除").click();
  await checkCount(1);
  const blank = await saved(page);
  expect(blank.content).toMatchObject([{ type:"paragraph",children:[] }]);
  expect(blank.pageLayout.overlay?.overlaySnapshot?.shapes ?? []).toHaveLength(0);
  await undo();
  await reopen(page);
  await checkCount(6);
});

test("選んだ紙の画像とPDFは印刷面が整ってからページ順でアプリへ渡す", async ({ page }) => {
  await openInApp(page, illustrated());
  await select(page, 3);
  await expect(button(page, "次に追加")).toBeEnabled();
  await button(page,"1 ページ").tap();
  await expect(button(page, "次に追加")).toBeDisabled();
  await button(page,"1 ページ").tap();
  await expect(button(page, "次に追加")).toBeEnabled();
  await button(page,"1 ページ").tap();
  await expect(page.getByText("2枚選択中")).toBeVisible();
  await expect(button(page,"削除")).toHaveCSS("border-top-color","rgba(0, 0, 0, 0)");
  await shot(page, "selected");
  for (const [label, format] of [["画像","png"],["PDF","pdf"]]) {
    await button(page,label).click();
    const message = () => page.evaluate(format => window.tablet.sent.find(m => m.action === "pageOutput" && (m.output as {format:string}).format === format)?.output as { surface:string; pages:number[]; revision:number }, format);
    await expect.poll(message, {timeout:15000}).toMatchObject({ pages:[0,2], format });
    const { surface, revision } = await message();
    const rendered = page.locator(`[data-paged-surface-id="${surface}"]`);
    await expect(rendered).toHaveAttribute("data-paged-surface-state","ready");
    await expect(rendered).toHaveAttribute("data-paged-surface-revision",String(revision));
    for (const i of [0,2]) {
      await expect(rendered.locator(".paged-surface-pages .paged-surface-page").nth(i).locator(`[data-overlay-shape-id=stroke_fixture_${i*2}]`)).toHaveCount(1);
    }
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
