import { expect, test, type Locator, type Page } from "@playwright/test";
import { buildLineToolItems, buildShapeGallerySections } from "@/components/editor/overlay-canvas/shape-gallery";
import type { SigmaDocument } from "@/types/sigma-doc";
import { createTranslator } from "@/lib/i18n";
import { grabShapeFromBody } from "./body-overlay-entry";

const t = createTranslator("ja", "shape");
const gallery = buildShapeGallerySections(t);
const lines = buildLineToolItems(t);
const exceptions = new Map([
  ["image", "画像選択ダイアログから挿入するため、線の下描きがない"],
  ["text", "空の文字枠に線はない。文字位置を編集テストで比較する"],
  ["table", "配置中だけ破線の仮グリッド。セルの中身を編集テストで比較する"],
]);

// A new tool takes the default drag path. Unknown gestures and empty drawings must fail.
const tools = [
  ...gallery.flatMap(section => section.items.map(item => ({
    menu: "図形", command: item.action === "image" ? "image" : item.command, label: item.label,
  }))),
  ...lines.map(({ command, label }) => ({ menu: "線", command, label })),
].filter(({ command }) => {
  if (!command) throw Error("図形のコマンドがありません");
  const reason = exceptions.get(command);
  if (reason !== undefined && !reason.trim()) throw Error(command + " の対象外理由がありません");
  return reason === undefined;
});

test.describe.configure({ mode: "parallel" });
test.use({ viewport: { width: 1600, height: 2000 } });

function button(page: Page, name: string) {
  return page.getByRole("button", { name, exact: true });
}

async function zoomTo(page: Page, zoom: number) {
  const control = page.locator('[aria-label="ズーム"]').first();
  await expect(control).toBeVisible();
  if ((await control.innerText()).trim() !== zoom + "%") {
    await control.click();
    await page.locator('[role=option][data-value="' + zoom + '"]').click();
  }
  await expect(control).toHaveText(zoom + "%");
}

async function blank(page: Page, zoom = 100, sketch = false, wide = false) {
  await page.addInitScript(style => localStorage.setItem("sigma-studio:overlay-shape-style-defaults", JSON.stringify(style)),
    { roughness: sketch ? 1 : 0, size: wide ? "l" : "m" });
  await page.goto("/");
  await button(page, "新規教材").click();
  await page.getByRole("dialog", { name: "教材を作成しました" }).getByRole("button", { name: "閉じる" }).click();
  await expect(page.getByRole("tab", { selected: true })).toHaveText(/無題/);
  await zoomTo(page, zoom);
}

async function reopen(page: Page, zoom: number, saved: { shape: Locator }[]) {
  // The saved badge can still refer to the previous edit. Like verify-pstack-save,
  // read the committed document before reloading, then check the actual rendered shapes.
  const ids = await Promise.all(saved.map(({ shape }) => shape.getAttribute("data-overlay-shape-id")));
  await expect.poll(() => page.evaluate(async expected => {
    const read = <T,>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const open = indexedDB.open("sigma-studio");
    open.onupgradeneeded = () => open.transaction!.abort();
    const database = await read(open);
    try {
      const records: { document: SigmaDocument }[] = await read(
        database.transaction("documents").objectStore("documents").getAll(),
      );
      const doc = records.find(row => row.document.metadata.title === "無題の教材")?.document;
      const layout = doc?.pageLayout;
      const committed = new Set([
        ...[layout, layout?.header, layout?.footer].flatMap(region =>
          region?.overlay?.overlaySnapshot?.shapes.map(shape => shape.id) ?? []),
        ...doc?.ink?.chunks.flatMap(chunk => chunk.strokes.map(stroke => stroke.id)) ?? [],
      ]);
      return expected.filter(id => !id || !committed.has(id));
    } finally {
      database.close();
    }
  }, ids), { message: "未保存の図形・筆跡" }).toEqual([]);
  await page.reload();
  await page.locator("[data-startup-splash]").waitFor({ state: "hidden" });
  await zoomTo(page, zoom);
}

async function afterPaint(page: Page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
}

// Sample every visible edge, including hidden-line dashes on solids. Use CSS px relative to
// the paper so that scrolling/recentering on reload doesn't count as a change to the drawing.
async function strokes(shape: Locator) {
  await shape.waitFor();
  await afterPaint(shape.page());
  return shape.evaluate(node => {
    const paper = node.closest(".page-canvas")!.getBoundingClientRect();
    const edges = Array.from(node.querySelectorAll<SVGGeometryElement>(
      ":is(.overlay-vector-svg,.callout-shape-svg,.notebook-preview) :is(path,rect,circle,ellipse,line,polyline,polygon)",
    )).filter(edge => !edge.closest("defs") && edge.getTotalLength() > 0);
    if (!edges.length) throw Error(node.outerHTML.slice(0, 600));
    return edges.flatMap(edge => {
      const matrix = edge.getScreenCTM()!;
      const length = edge.getTotalLength();
      const points = Array.from({ length: 81 }, (_, i) => {
        const point = edge.getPointAtLength(length * i / 80).matrixTransform(matrix);
        return { x: point.x - paper.x, y: point.y - paper.y };
      });
      const style = getComputedStyle(edge);
      const width = style.stroke === "none" ? 0 : parseFloat(style.strokeWidth) * Math.hypot(matrix.a, matrix.b);
      // Marker geometry is in units of the shaft width. Its origin follows the endpoint
      // (already sampled above); compare the tip relative to that origin in CSS pixels.
      const markers = [style.markerStart, style.markerEnd].filter(url => url !== "none").map(url => {
        const id = url.slice(url.lastIndexOf("#") + 1).replace(/[")]/g, "");
        const marker = node.querySelector<SVGMarkerElement>("#" + CSS.escape(id))!;
        const head = marker.querySelector<SVGGeometryElement>("path,circle")!;
        const length = head.getTotalLength();
        return Array.from({ length: 21 }, (_, j) => {
          const p = head.getPointAtLength(length * j / 20);
          return { x: (p.x - marker.refX.baseVal.value) * width, y: (p.y - marker.refY.baseVal.value) * width };
        });
      });
      return [points, [{ x: width, y: 0 }], ...markers];
    });
  });
}

type Drawing = Awaited<ReturnType<typeof strokes>>;
function difference(a: Drawing, b: Drawing) {
  expect(b).toHaveLength(a.length);
  let max = 0;
  for (const [i, edge] of a.entries()) {
    if (edge.length !== b[i].length) throw Error("線の構成が変わりました");
    for (const [j, { x, y }] of edge.entries()) {
      max = Math.max(max, Math.hypot(b[i][j].x - x, b[i][j].y - y));
    }
  }
  return max;
}

async function unchanged(shape: Locator, before: Drawing, phase: string) {
  expect(difference(before, await strokes(shape)), phase).toBeLessThanOrEqual(0.5);
}

async function insert(page: Page, tool: typeof tools[number], index: number, zoom: number, band = false) {
  const { command, label, menu } = tool;
  await button(page, menu).click();
  await page.getByRole("menuitem", { name: label, exact: true }).click();
  const canvas = page.locator(".overlay-canvas-editor.inserting").first();
  await expect(canvas).toHaveAttribute("data-overlay-insert-command", command!);
  const box = (await canvas.boundingBox())!;
  const scale = zoom / 100;
  const x = Math.round(box.x + (band ? 70 : 100 + index % 3 * 190) * scale);
  const y = Math.round(box.y + (band ? 8 : 160 + Math.floor(index / 3) * 178) * scale);
  const w = Math.round(116 * scale);
  const h = Math.round((band || command === "callout" ? 25 : 68) * scale);
  const { mouse } = page;
  const multi = command === "curve" || command === "polyline" || command === "threePointArc";
  await mouse.move(x, y);
  if (multi) {
    await mouse.click(x, y);
    await mouse.click(x + w / 2, y + h);
    await mouse.move(x + w, y + 3);
  } else {
    await mouse.down();
    if (command === "freehand") await mouse.move(x + w / 2, y + h + 20, { steps: 5 });
    await mouse.move(x + w, y + h, { steps: command === "freehand" ? 5 : 2 });
  }
  const draft = await strokes(page.locator(".overlay-insert-preview-shape"));
  if (command === "threePointArc") await mouse.click(x + w, y + 3);
  else if (multi) await mouse.dblclick(x + w, y + 3);
  else await mouse.up();
  const selected = page.locator(".overlay-shape.selected");
  await unchanged(selected, draft, label + " 確定");
  const id = await selected.getAttribute("data-overlay-shape-id");
  const shape = page.locator(`.overlay-shape[data-overlay-shape-id="${id}"]`);
  return { shape, draft, label, box };
}

async function deselect(page: Page, box: { x: number; y: number; width: number; height: number }) {
  await page.mouse.click(box.x + box.width - 25, box.y + Math.min(110, box.height - 9));
  await expect(page.locator(".overlay-shape.selected")).toHaveCount(0);
}

// Reuse one document and reload per grid of up to 12 tools. Also exercise the
// ordinary SVG primitives for the tools most sensitive to the hand-drawn seed.
const scenarios = Array.from({ length: Math.ceil(tools.length / 12) }, (_, index) => {
  const batch = tools.slice(index * 12, index * 12 + 12);
  const zoom = [100, 75, 150, 100][index % 4];
  const sketch = batch.some(tool => tool.command === "rectangle" || tool.command === "polyline");
  return { batch, zoom, sketch, deviceScaleFactor: zoom === 100 ? 1 : 2 };
});
scenarios.push({
  batch: tools.filter(tool => ["rectangle", "circle", "line", "arrow", "polyline"].includes(tool.command!)),
  zoom: 150, sketch: false, deviceScaleFactor: 1,
});
for (const { batch, zoom, sketch, deviceScaleFactor } of scenarios) {
  test.describe(`作図 ${batch[0].label}〜${batch.at(-1)!.label} (${zoom}% / DPR ${deviceScaleFactor})`, () => {
    test.use({ deviceScaleFactor });
    test("下描き・確定・選択解除・再読込", async ({ page }) => {
      await blank(page, zoom, sketch, zoom === 150);
      const saved = [];
      for (const [i, tool] of batch.entries()) {
        saved.push(await test.step(tool.label, async () => {
          const result = await insert(page, tool, i, zoom);
          await deselect(page, result.box);
          await unchanged(result.shape, result.draft, tool.label + " 選択解除");
          return result;
        }));
      }
      await reopen(page, zoom, saved);
      for (const { shape, draft, label } of saved) await unchanged(shape, draft, label + " 再読込");
    });
  });
}

test("移動・拡大・回転・折れ線の頂点移動は離しても動かない", async ({ page }) => {
  await blank(page, 100, true, true);
  const { shape, box } = await insert(page, tools.find(tool => tool.command === "rectangle")!, 4, 100);
  async function transform(target: Locator, handle: Locator, phase: string) {
    const before = await strokes(target);
    await handle.hover();
    const b = (await handle.boundingBox())!;
    const x = b.x + b.width / 2;
    const y = b.y + b.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 60, y + 35, { steps: 8 });
    const dragging = await strokes(target);
    expect(difference(before, dragging), phase + " 操作が反映された").toBeGreaterThan(5);
    await page.mouse.up();
    await unchanged(target, dragging, phase);
  }
  await transform(shape, page.locator(".overlay-resize-handle.se"), "拡大");
  await transform(shape, shape, "移動");
  await transform(shape, page.locator(".overlay-rotate-handle"), "回転");
  await deselect(page, box);
  const line = await insert(page, tools.find(tool => tool.command === "polyline")!, 7, 100);
  await transform(line.shape, page.locator(".overlay-line-point-handle").nth(1), "頂点移動");
});

test.describe("ノート 150%", () => {
  test.use({ deviceScaleFactor: 2 });
  test("ペン・万年筆・鉛筆・蛍光ペン・マスキングテープ", async ({ page }) => {
    await blank(page, 150);
    await button(page, "手書きツール").click();
    const canvas = page.locator(".editor-canvas .page-canvas").first();
    const box = (await canvas.boundingBox())!;
    const saved = [];
    for (const [i, brush] of ["pen", "fountain", "pencil", "highlighter", "tape"].entries()) {
      if (brush === "fountain" || brush === "pencil") {
        await button(page, "ペン").click();
        await button(page, brush === "fountain" ? "万年筆" : "鉛筆").click();
      } else if (brush !== "pen") {
        await button(page, brush === "highlighter" ? "蛍光ペン" : "マスキングテープ").click();
      }
      const x = Math.round(box.x + 300);
      const y = Math.round(box.y + 300 + i * 150);
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 80, y + 100, { steps: 6 });
      await page.mouse.move(x + 160, y + 60, { steps: 6 });
      const draft = await strokes(canvas.locator(".notebook-preview"));
      await page.mouse.up();
      const shape = page.locator(`.overlay-shape[data-ink-brush="${brush}"]`);
      await unchanged(shape, draft, brush);
      saved.push({ shape, draft, brush });
    }
    await button(page, "通常の編集画面に戻る").click();
    await reopen(page, 150, saved);
    for (const { shape, draft, brush } of saved) await unchanged(shape, draft, brush + " 再読込");
  });
});

// Compare the glyph run, not its editor, selection, handles or caret. A Range also
// works inside MathLive's shadow root, where the visible formula lives during input.
async function glyphs(container: Locator, text: string) {
  await expect(container).toContainText(text);
  await afterPaint(container.page());
  return container.evaluate((element, text) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const at = n.textContent!.indexOf(text);
      if (at < 0 || getComputedStyle(n.parentElement!).visibility !== "visible") continue;
      const range = document.createRange();
      range.setStart(n, at);
      range.setEnd(n, at + text.length);
      const { x, y, width, height } = range.getBoundingClientRect();
      if (width && height) return [{ x, y }, { x: x + width, y: y + height }];
    }
    throw Error("文字が表示されていません " + text);
  }, text);
}

async function sameText(container: Locator, text: string, expected: Drawing[number], phase: string) {
  const actual = await glyphs(container, text);
  expect(difference([expected], [actual]), phase).toBeLessThanOrEqual(0.5);
}

async function leaveEditor(page: Page) {
  const sheet = (await page.locator(".page-canvas").first().boundingBox())!;
  await page.mouse.click(sheet.x + 28, sheet.y + 130);
}

async function place(page: Page, label: string, inset = 0) {
  if (label === "吹き出し" || label === "四角形") {
    await button(page, "図形").click();
    await page.getByRole("menuitem", { name: label, exact: true }).click();
  } else await button(page, label).click();
  // Table placement can take the first drag before the lazy overlay editor mounts.
  const canvas = page.locator(label === "表" ? ".page-canvas" : ".overlay-canvas-editor.inserting").first();
  const b = (await canvas.boundingBox())!;
  await page.mouse.move(b.x + 160 + inset, b.y + 280 + inset);
  if (label === "表") await expect(page.locator("[data-table-preview-rows]")).toBeVisible();
  await page.mouse.down();
  await page.mouse.move(b.x + 420 - inset, b.y + 430 - inset, { steps: 4 });
  await page.mouse.up();
}

for (const label of ["テキスト", "四角形内", "吹き出し", "表"]) {
  test(label + "の文字の編集開始・入力・終了", async ({ page }) => {
    await blank(page, 75);
    // A rectangle has no editable label property. Its editable text is an overlaid text shape.
    if (label === "四角形内") {
      await place(page, "四角形");
      await expect(page.locator(".overlay-shape-geo")).toBeVisible();
      await place(page, "テキスト", 42);
    } else await place(page, label);
    const content = page.locator(label === "表" ? ".overlay-shape-tableShape td" : ".overlay-text-shape").first();
    const editor = content.locator("[contenteditable=true]").first();
    if (label === "吹き出し") await page.locator(".overlay-shape-callout").dblclick({ force: true });
    await expect(editor).toBeFocused();
    await page.keyboard.insertText("日本");
    const typed = await glyphs(content, "日本");
    if (label === "四角形内") {
      const rect = (await page.locator(".overlay-shape-geo").boundingBox())!;
      for (const p of typed) {
        expect(p.x).toBeGreaterThan(rect.x);
        expect(p.y).toBeGreaterThan(rect.y);
        expect(p.x).toBeLessThan(rect.x + rect.width);
        expect(p.y).toBeLessThan(rect.y + rect.height);
      }
    }
    await leaveEditor(page);
    await expect(editor).toHaveCount(0);
    await sameText(content, "日本", typed, label + " 終了");
    await grabShapeFromBody(page, content);
    const b = (await content.boundingBox())!;
    await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
    if (label === "表") await editor.click();
    await expect(editor).toBeFocused();
    await sameText(content, "日本", typed, label + " 再編集");
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.insertText("漢字");
    const edited = await glyphs(content, "漢字");
    await leaveEditor(page);
    await expect(editor).toHaveCount(0);
    await sameText(content, "漢字", edited, label + " 確定");
  });
}

for (const scope of ["本文", "図形"]) {
  test(scope + "の数式の編集開始・入力・終了", async ({ page }) => {
    await blank(page);
    const overlay = scope === "図形";
    if (overlay) await place(page, "テキスト");
    const editor = page.locator(overlay ? ".overlay-text-shape [contenteditable=true]" : ".page-flow .text-flow-editor").first();
    await editor.focus();
    await page.keyboard.insertText("式 ");
    await page.keyboard.press("Control+m");
    const field = editor.locator("math-field.inline-math-field");
    const live = field.locator(".ML__mathit").first();
    const preview = editor.locator(".math-preview .ML__mathit").first();
    await expect(field).toBeFocused();
    await page.keyboard.type("x");
    const typed = await glyphs(live, "x");
    await page.keyboard.press("Enter");
    await expect(field).toHaveCount(0);
    await sameText(preview, "x", typed, scope + " 数式確定");
    await preview.click();
    await expect(field).toBeFocused();
    await sameText(live, "x", typed, scope + " 数式再編集");
    await field.press("End");
    await page.keyboard.type("y");
    const edited = await glyphs(field.locator(".ML__mathit").filter({ hasText: "y" }).first(), "y");
    await page.keyboard.press("Enter");
    await expect(field).toHaveCount(0);
    await sameText(editor.locator(".math-preview .ML__mathit").filter({ hasText: "y" }).first(), "y", edited, scope + " 数式変更後");
    if (overlay) {
      await leaveEditor(page);
      await sameText(page.locator(".overlay-text-shape .ML__mathit").filter({ hasText: "y" }).first(), "y", edited, "図形の編集終了");
    }
  });
}

test.describe("ヘッダー・フッター 75%", () => {
  test.use({ deviceScaleFactor: 2 });
  test("文字の編集と図形の下描き・確定・選択解除・再読込", async ({ page }) => {
    await blank(page, 75, true);
    await button(page, "設定").click();
    await page.getByRole("menuitem", { name: "ページ設定" }).click();
    for (const name of ["ヘッダーを表示", "フッターを表示"]) await page.getByRole("switch", { name }).click();
    await button(page, "適用").click();
    const saved = [];
    for (const kind of ["header", "footer"]) {
      const band = page.locator(".page-running-editor-band." + kind).first();
      const idle = page.locator(".page-running-region." + kind + " p").first();
      const editor = band.locator(".text-flow-editor");
      await band.dblclick();
      await expect(editor).toBeFocused();
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.insertText("教材");
      const typed = await glyphs(editor, "教材");
      await page.locator(".page-flow .text-flow-editor").first().focus();
      await expect(editor).toHaveCount(0);
      await sameText(idle, "教材", typed, kind + " 終了");
      await band.dblclick();
      await sameText(editor, "教材", typed, kind + " 再編集");
      const command = kind === "header" ? "rectangle" : "arrow";
      const result = await insert(page, tools.find(tool => tool.command === command)!, 0, 75, true);
      await deselect(page, result.box);
      await page.locator(".page-flow .text-flow-editor").first().focus();
      await unchanged(result.shape, result.draft, kind + " 選択解除");
      saved.push(result);
    }
    await reopen(page, 75, saved);
    for (const { shape, draft, label } of saved) await unchanged(shape, draft, label + " 再読込");
  });
});

test("グラフの軸ラベルの編集開始・入力・終了", async ({ page }) => {
  await blank(page);
  await place(page, "グラフ");
  const graph = page.locator(".graph-shape").first();
  const b = (await graph.boundingBox())!;
  await page.mouse.click(b.x + b.width * .3, b.y + b.height * .6);
  await page.mouse.click(b.x + b.width * .42, b.y + b.height * .48, { button: "right" });
  await page.getByRole("menuitem", { name: "グラフの設定…" }).click();
  const section = button(page, "座標軸と範囲");
  if (await section.getAttribute("aria-expanded") !== "true") await section.click();
  await page.getByTestId("overlay-graph-axis-label-x").check();
  await page.getByRole("dialog", { name: "グラフの設定" }).getByRole("button", { name: "閉じる", exact: true }).click();
  const label = page.locator(".overlay-shape-text");
  const editor = label.locator("[contenteditable=true]").first();
  const before = await glyphs(label, "x");
  const rect = (await label.boundingBox())!;
  await page.mouse.dblclick(rect.x + rect.width / 2, rect.y + rect.height / 2);
  await expect(editor).toBeFocused();
  await sameText(label, "x", before, "軸ラベルの編集開始");
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("u");
  const edited = await glyphs(label, "u");
  await leaveEditor(page);
  await expect(editor).toHaveCount(0);
  await sameText(label, "u", edited, "軸ラベルの確定");
});
