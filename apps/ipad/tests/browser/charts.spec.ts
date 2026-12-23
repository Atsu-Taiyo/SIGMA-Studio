import { expect, test, type Page } from "@playwright/test";
import { createTableShapeProps } from "../../../desktop/src/components/editor/overlay-canvas/shapes/table";
import { getChartBoundsForTable } from "../../../desktop/src/components/editor/overlay-canvas/shapes/chart";
import { action, apart, item, kept, library, tap, touch, type Kept } from "./material";
import { button, shape } from "./notebook";

/** A chart of a table, made and set as in the editor of the material: it follows its table, and keeps the last data. */
const SCORES = [["", "数学", "理科"], ["A", "10", "70"], ["B", "50", "20"]];
function scores(id: string, x: number, y: number) {
  const { w, h, table } = createTableShapeProps("plain", 300, 120);
  const [column] = table.columns, [first] = table.rows, [cell] = table.cells;
  const columns = SCORES[0].map((_, i) => ({ ...column, id: "c" + i })), rows = SCORES.map((_, i) => ({ ...first, id: "r" + i }));
  const cells = SCORES.flatMap((texts, r) => texts.map((text, c) => ({ ...cell, id: `${r}-${c}`, rowId: "r" + r, columnId: "c" + c,
    content: [{ type: "paragraph", id: `p${r}${c}`, children: text ? [{ type: "text", text }] : [] }] })));
  return { id, type: "tableShape", x, y, rotation: 0, props: { w, h, table: { ...table, columns, rows, cells } } };
}
type Chart = Kept & { props: { w: number; h: number; sourceTableShapeId: string; spec: { kind: string; title?: string; legend: boolean; seriesColors: Record<string, string> }; dataSnapshot: { labels: string[]; series: { name: string; values: (number | null)[] }[] } } };
const charts = async (page: Page) => (await kept(page)).filter(s => s.type === "chartShape") as Chart[];
const settings = (page: Page) => page.getByRole("dialog", { name: "グラフ設定" });
const drawn = (page: Page, id: string) => page.locator(`.editor-canvas .page-canvas [data-overlay-shape-id="${id}"]`).first();
const menu = async (page: Page, name: string) => { await action(page, "その他").tap(); await item(page, name).tap(); };
const cells = (page: Page) => page.locator(".notebook-shape-editor td");
async function write(page: Page, cell: number, text: string) {
  await cells(page).nth(cell).tap();
  const written = cells(page).nth(cell).locator("[contenteditable=true]");
  await expect(written).toBeFocused();
  // Without a key: the app has those of an iPad, where Ctrl+A, which a test on Linux would press, goes to the start of the line.
  await written.selectText();
  await page.keyboard.insertText(text);
}

test("表からグラフを作ると、表の下にPCと同じ大きさで置かれ、設定をPCと同じ画面で変えられる", async ({ page }, info) => {
  const table = scores("table", 200, 300), lib = await library(page, info, [table]);
  await tap(page, "table");
  await menu(page, "グラフを作成");
  await expect.poll(async () => (await charts(page)).length).toBe(1);
  const [{ id, x, y, props }] = await charts(page);
  expect({ x, y, w: props.w, h: props.h }).toEqual(getChartBoundsForTable({ x: 200, y: 300, w: 300, h: 120 }));
  expect(props).toMatchObject({ sourceTableShapeId: "table", spec: { kind: "bar" }, dataSnapshot: { labels: ["A", "B"], series: [{ name: "数学", values: [10, 50] }, { name: "理科", values: [70, 20] }] } });
  // The chart is chosen instead of the table, and its settings open as those of a graph.
  const frame = (await page.locator(".notebook-selection").boundingBox())!, box = await shape(page, id);
  expect(Math.abs(frame.y - box.y)).toBeLessThan(12);
  await expect(settings(page)).toHaveCount(0);
  await action(page, "グラフ設定").tap();
  await expect(settings(page)).toBeVisible();
  expect(apart((await settings(page).boundingBox())!, box)).toBe(true);
  const small = await settings(page).locator("button:visible, label:has(input):visible, input[type=text]:visible").evaluateAll(list =>
    list.map(el => ({ name: el.textContent || el.getAttribute("aria-label"), ...el.getBoundingClientRect().toJSON() })).filter(r => r.width < 44 || r.height < 44));
  expect(small).toEqual([]);

  await settings(page).getByRole("radio", { name: "折れ線" }).tap();
  await expect.poll(async () => (await charts(page))[0].props.spec.kind).toBe("line");
  await settings(page).getByLabel("タイトル").fill("点数");
  await settings(page).getByRole("button", { name: "系列の色" }).first().tap();
  const swatch = page.locator(".color-palette").getByRole("option", { name: "#e60000" });
  expect((await swatch.boundingBox())!.width).toBeGreaterThan(28);
  await swatch.tap();
  await settings(page).getByRole("button", { name: "閉じる" }).tap();
  await expect(drawn(page, id)).toContainText("点数");
  const changed = (await charts(page))[0].props.spec;
  expect(changed).toMatchObject({ kind: "line", title: "点数" });
  expect(changed.seriesColors).not.toEqual(props.spec.seriesColors);
  // All of the settings are one step back, and the chart is another.
  await button(page, "取り消す").tap();
  expect((await charts(page))[0].props.spec).toEqual(props.spec);
  await button(page, "取り消す").tap();
  expect(await kept(page)).toMatchObject([{ id: "table" }]);
  await button(page, "やり直す").tap(); await button(page, "やり直す").tap();
  const own = await lib.roundTrip();
  expect(own.find(s => s.id === id)!.props).toMatchObject({ spec: { kind: "line", title: "点数" } });
});

test("表を直すとグラフと覚えている値も変わり、表を消した後は最後の値で描かれる", async ({ page }, info) => {
  const lib = await library(page, info, [scores("table", 200, 300)]);
  await tap(page, "table");
  await action(page, "編集").tap();
  // The menu of the cells has it as well.
  await cells(page).nth(4).tap();
  await button(page, "行と列の操作").tap();
  await item(page, "グラフを作成").tap();
  await expect(cells(page)).toHaveCount(0);
  await expect.poll(async () => (await charts(page)).length).toBe(1);
  const [{ id }] = await charts(page), before = await drawn(page, id).innerHTML();

  // The bar of the chart lies on the table until the chart is let go.
  await touch(page, 700, 900);
  await expect(page.locator(".notebook-selection")).toHaveCount(0);
  await tap(page, "table");
  await action(page, "編集").tap();
  await write(page, 4, "30");
  await button(page, "閉じる").tap();
  await expect.poll(async () => (await charts(page))[0].props.dataSnapshot.series[0].values).toEqual([30, 50]);
  await expect.poll(() => drawn(page, id).innerHTML()).not.toBe(before);
  const shown = await drawn(page, id).innerHTML();

  await action(page, "削除").tap();
  await expect.poll(async () => (await kept(page)).map(s => s.id)).toEqual([id]);
  expect(await drawn(page, id).innerHTML()).toBe(shown);
  await tap(page, id);
  await action(page, "グラフ設定").tap();
  await expect(settings(page).getByTestId("chart-settings-source")).toContainText("元の表が見つかりません");
  await settings(page).getByRole("button", { name: "閉じる" }).tap();
  const [chart] = await lib.roundTrip() as Chart[];
  expect(chart.props.dataSnapshot.series[0]).toMatchObject({ name: "数学", values: [30, 50] });
});
