// @ts-nocheck
import { expect, test } from "@playwright/test";
import type { SigmaDocument } from "@/types/sigma-doc";
import { installDesktopRuntimeMock } from "./desktop-runtime-mock";
import { openSpotOnShape, visibleSpotOf } from "./hit-testing";
import { exerciseFormulaLabels, expectFormulaOnCanvas, savedFormula } from "../helpers/graph-formula-labels";

const GRAPH_E2E_DOCUMENT: SigmaDocument = {
  version: "2.0",
  docId: "doc_e2e_graph2d_blank",
  metadata: { title: "グラフ e2e" },
  content: [
    {
      type: "paragraph",
      id: "p_e2e_graph_intro",
      children: [{ type: "text", text: "グラフ編集の確認" }],
    },
  ],
  outputProfiles: {
    student: {},
    teacher: { showSolutions: true, showHints: true },
    answerBook: { includeAnswers: true, onlySolutions: true },
  },
};

test.beforeEach(async ({ page }) => {
  await installDesktopRuntimeMock(page, GRAPH_E2E_DOCUMENT);
});

test("trial: right click right after turning a graph", async ({ page }) => {
  test.slow();
  await page.goto(appUrl("/"), { waitUntil: "domcontentloaded" });
  await expect(page.getByText("準備完了")).toBeVisible();
  await expect(page.locator(".startup-splash")).toBeHidden({ timeout: 20_000 });

  await expect(page.getByTestId("overlay-graph2d")).toHaveCount(0);

  await chooseInsert(page, "グラフ");

  const overlayGraphs = page.locator(".graph-shape");
  await expect(overlayGraphs).toHaveCount(1);
  await expect(page.getByTestId("overlay-graph-expr-input")).toHaveCount(0);
  await expect(page.locator('[data-testid="graph2d-curve"]')).toHaveCount(0);
  await expect(page.getByRole("dialog", { name: "グラフの設定" })).toHaveCount(0);
  await expect(page.locator('[aria-label="詳細"]')).toHaveCount(0);
  await expect(page.locator(".graph2d-ticks")).toHaveCount(0);
  await expect(page.locator(".graph2d-grid")).toHaveCount(0);
  await expect(page.locator(".overlay-shape.selected .graph2d-axes line")).toHaveCount(0);
  await expect(page.locator(".overlay-shape-dimension-label")).toHaveCount(0);
  await expect(page.locator(".overlay-selection-box")).toHaveCount(0);
  await expect(page.locator(".overlay-anchor-handle")).toHaveCount(0);
  await expect(overlayGraphs.first()).toHaveCSS("outline-style", "none");
  await expect(page.locator(".overlay-text-shape")).toHaveCount(0);
  await expect(page.locator(".graph-shape .graph2d-axis-label-tex")).toHaveCount(0);

  const originBox = await overlayGraphs.first().boundingBox();
  expect(originBox).not.toBeNull();
  const originPickX = originBox!.x + originBox!.width * 0.28;
  const originPickY = originBox!.y + originBox!.height * 0.35;
  await page.mouse.move(originPickX, originPickY);
  const originPreview = page.getByTestId("overlay-graph-origin-preview");
  await expect(originPreview).toBeVisible();
  await expect(page.getByTestId("overlay-graph-origin-preview-target")).toBeVisible();
  await expect(page.locator(".graph-origin-preview-graph .graph2d-axes line")).toHaveCount(2);
  await expect(page.locator(".graph-origin-preview-graph [data-testid='graph2d-curve']")).toHaveCount(0);
  await page.mouse.click(originPickX, originPickY);
  await expect(originPreview).toHaveCount(0);
  await openGraphSettingsFromContextMenu(page, overlayGraphs.first());
  await expect(page.locator(".graph-tool-row").getByRole("button", { name: "原点をクリックで指定" })).toBeVisible();
  await expect(page.getByRole("button", { name: "関数を追加" })).toBeVisible();
  await expandGraphDisclosure(page, "座標軸と範囲");
  await expect(page.getByLabel("目盛", { exact: true })).not.toBeChecked();
  await expect(page.getByLabel("グリッド", { exact: true })).not.toBeChecked();
  await expect(page.locator(".overlay-shape.selected .graph2d-axes line")).toHaveCount(2);
  await expectPlotSelectionToMatch(page);

  const originButton = page.locator(".graph-tool-row").getByRole("button", { name: "原点をクリックで指定" });
  await originButton.click();
  // 非モーダルパネルはモード開始で閉じない。押下状態と次の操作案内をその場で見せる。
  await expect(page.getByRole("dialog", { name: "グラフの設定" })).toBeVisible();
  await expect(originButton).toHaveAttribute("aria-pressed", "true");
  await expect(overlayGraphs.first()).toHaveCSS("outline-style", "none");
  await expect(page.getByTestId("overlay-graph-mode-status")).toContainText("グラフ上をクリックして原点を指定");
  await expectGraphSettingsPanelClearOfGraph(page, overlayGraphs.first());
  await expect(page.locator(".overlay-shape.selected .graph2d-axes line")).toHaveCount(2);
  const nextOriginPick = await openSpotOnShape(page, overlayGraphs.first(), { x: 0.36, y: 0.46 });
  await page.mouse.move(nextOriginPick.x, nextOriginPick.y);
  await expect(page.locator(".graph-origin-preview-graph .graph2d-axes line")).toHaveCount(2);
  await page.mouse.click(nextOriginPick.x, nextOriginPick.y);
  await expect(page.getByRole("dialog", { name: "グラフの設定" })).toBeVisible();
  await expect(originButton).toHaveAttribute("aria-pressed", "false");
  await closeGraphSettingsPanel(page);

  const beforeDrag = await overlayGraphs.first().boundingBox();
  expect(beforeDrag).not.toBeNull();
  await page.keyboard.down("Shift");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.up("Shift");
  await expect
    .poll(async () => {
      const afterMove = await overlayGraphs.first().boundingBox();
      return afterMove?.x ?? beforeDrag!.x;
    })
    .toBeGreaterThan(beforeDrag!.x + 20);

  await openGraphSettingsFromContextMenu(page, overlayGraphs.first());
  await page.getByRole("button", { name: "関数を追加" }).click();
  await expect(page.getByTestId("overlay-graph-expr-input")).toBeVisible();
  await setMathFieldValue(page, "overlay-graph-expr-input", "\\cos(x)");
  expect(await readMathFieldValue(page, "overlay-graph-expr-input")).toContain("\\cos");
  await expect(page.locator('[data-testid="graph2d-curve"]').last()).toBeVisible();

  const firstCurveLabelToggle = page.getByTestId("overlay-graph-formula-label");
  await expect(firstCurveLabelToggle).not.toBeChecked();
  await firstCurveLabelToggle.check();
  await expect(firstCurveLabelToggle).toBeChecked();
  await expect(page.locator(".overlay-text-shape")).toHaveCount(1);
  await firstCurveLabelToggle.uncheck();
  await expect(page.locator(".overlay-text-shape")).toHaveCount(0);

  await expandGraphDisclosure(page, "座標軸と範囲");
  await page.getByTestId("overlay-graph-axis-label-x").check();
  await page.getByTestId("overlay-graph-axis-label-y").check();
  await page.getByTestId("overlay-graph-axis-label-origin").check();
  await expect(page.locator(".overlay-text-shape")).toHaveCount(3);
  await expect(page.locator(".graph-shape .graph2d-axis-label-tex")).toHaveCount(0);
  await page.getByTestId("overlay-graph-axis-label-y").uncheck();
  await expect(page.locator(".overlay-text-shape")).toHaveCount(2);
  await expect(page.locator(".graph-shape .graph2d-axis-label-tex")).toHaveCount(0);
  await expect(page.getByTestId("overlay-graph-axis-label-y")).not.toBeChecked();
  await page.getByTestId("overlay-graph-axis-label-y").check();
  await expect(page.locator(".overlay-text-shape")).toHaveCount(3);
  const xAxisLabelShape = page.locator(".overlay-shape-text").first();
  const xAxisLabelText = xAxisLabelShape.locator(".overlay-text-shape");
  const staticAxisLabelFontSize = await xAxisLabelText.evaluate((element) => getComputedStyle(element).fontSize);
  expect(Number.parseFloat(staticAxisLabelFontSize)).toBeCloseTo(10 * (96 / 72), 1);
  const xAxisLabelBox = await xAxisLabelShape.boundingBox();
  expect(xAxisLabelBox).not.toBeNull();
  await closeGraphSettingsPanel(page);
  await page.mouse.dblclick(xAxisLabelBox!.x + xAxisLabelBox!.width / 2, xAxisLabelBox!.y + xAxisLabelBox!.height / 2);
  const xAxisLabelEditor = xAxisLabelShape.locator(".overlay-text-shape-content");
  await expect(xAxisLabelEditor).toBeFocused();
  await expect(page.locator(".editor-menubar").getByRole("textbox", { name: "フォントサイズ", exact: true })).toHaveValue("10");
  await expect.poll(async () => xAxisLabelText.evaluate((element) => getComputedStyle(element).fontSize)).toBe(staticAxisLabelFontSize);
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.type("u");
  await expect(xAxisLabelEditor).toContainText("u");
  await openGraphSettingsFromContextMenu(page, overlayGraphs.first());
  await expandGraphDisclosure(page, "座標軸と範囲");
  await expect(page.getByTestId("overlay-graph-axis-label-text-x")).toBeVisible();
  expect(await readMathFieldValue(page, "overlay-graph-axis-label-text-x")).toContain("u");

  await page.getByTestId("overlay-graph-crop-button").click();
  await expect(page.locator(".graph2d-container.cropping")).toHaveCount(1);
  await expect(page.locator(".overlay-resize-handle")).toHaveCount(0);
  const cropExitBox = await overlayGraphs.first().boundingBox();
  expect(cropExitBox).not.toBeNull();
  await page.mouse.click(cropExitBox!.x + 4, cropExitBox!.y + 4);
  await expect(page.locator(".graph2d-container.cropping")).toHaveCount(0);

  await openGraphSettingsFromContextMenu(page, overlayGraphs.first());
  await expandGraphDisclosure(page, "座標軸と範囲");
  await page.getByLabel("軸範囲と同じ").click();
  await setGraphRangeValue(page, "overlay-graph-display-x-range", "-1", "3");
  await setGraphRangeValue(page, "overlay-graph-display-y-range", "-1", "4");
  expect(await readGraphRangeValue(page, "overlay-graph-display-x-range")).toContain("-1");
  await expect(page.locator(".overlay-shape.selected .graph2d-axes line")).toHaveCount(2);
  await setGraphRangeValue(page, "overlay-graph-display-y-range", "1", "4");
  await expect(page.locator(".overlay-shape.selected .graph2d-axes line")).toHaveCount(1);
  await expect(page.locator(".overlay-text-shape")).toHaveCount(1);
  await setGraphRangeValue(page, "overlay-graph-display-y-range", "-1", "4");
  await expect(page.locator(".overlay-shape.selected .graph2d-axes line")).toHaveCount(2);
  await expect(page.locator(".overlay-text-shape")).toHaveCount(3);

  const firstCurveEditor = page.locator('.graph-curve-editor:has([data-testid="overlay-graph-expr-input"])').first();
  await firstCurveEditor.getByTestId("overlay-graph-mode-select").click();
  await page.getByRole("menuitemradio", { name: "x=f(y)", exact: true }).click();
  await setMathFieldValue(page, "overlay-graph-expr-input", "y^{2}");
  await setGraphRangeValue(page, "overlay-graph-domain-input", "0", "2");
  await chooseGraphMenuOption(page, "overlay-graph-dash-select", "点線");
  await chooseGraphMenuOption(page, "overlay-graph-stroke-width-select", "太");
  expect(await readMathFieldValue(page, "overlay-graph-expr-input")).toContain("y^");
  expect(await readGraphRangeValue(page, "overlay-graph-domain-input")).toContain("2");
  // 点線は butt cap なので「太さ 太さ×2.2」(graphCurveStrokeDasharray)。太 = 3.4。
  await expect(page.locator('[data-testid="graph2d-curve"]').first()).toHaveAttribute("stroke-dasharray", "3.4 7.48");
  await expect(page.locator('[data-testid="graph2d-curve"]').first()).toHaveAttribute("stroke-width", "3.4");

  await page.getByRole("button", { name: "関数を追加" }).click();
  await expect(page.locator('[data-testid="graph2d-curve"]')).toHaveCount(2);
  await chooseGraphPaletteColor(page, "overlay-graph-color-select", "#dc2626");
  await expect(page.locator('[data-testid="graph2d-curve"]').first()).toHaveAttribute("stroke", "#dc2626");

  await page.getByTestId("overlay-graph-tick-font-size").fill("10.5");
  await page.getByLabel("目盛", { exact: true }).click();
  await expect(page.locator(".graph2d-ticks")).toHaveCount(1);
  await expect.poll(async () => page.locator(".graph2d-tex-label > div").first().evaluate((element) => (
    Number.parseFloat(getComputedStyle(element).fontSize)
  ))).toBeCloseTo(10.5 * (96 / 72), 1);
  await page.getByLabel("目盛", { exact: true }).click();
  await expect(page.locator(".graph2d-ticks")).toHaveCount(0);
  await setMathFieldValue(page, "overlay-graph-x-tick-step", "\\pi");
  await setMathFieldValue(page, "overlay-graph-y-tick-step", "1");
  expect(await readMathFieldValue(page, "overlay-graph-x-tick-step")).toContain("\\pi");
  expect(await readMathFieldValue(page, "overlay-graph-y-tick-step")).toContain("1");

  await page.getByRole("checkbox", { name: "x軸" }).click();
  await page.getByRole("checkbox", { name: "y軸" }).click();
  await expect(page.locator(".graph2d-axes line")).toHaveCount(0);
  await closeGraphSettingsPanel(page);

  await chooseInsert(page, "グラフ");
  await expect(overlayGraphs).toHaveCount(2);
  await overlayGraphs.nth(1).scrollIntoViewIfNeeded();
  const secondOriginBox = await overlayGraphs.nth(1).boundingBox();
  expect(secondOriginBox).not.toBeNull();
  const secondOriginPickX = secondOriginBox!.x + secondOriginBox!.width * 0.42;
  const secondOriginPickY = secondOriginBox!.y + secondOriginBox!.height * 0.48;
  await page.mouse.move(secondOriginPickX, secondOriginPickY);
  await expect(page.getByTestId("overlay-graph-origin-preview")).toBeVisible();
  await page.mouse.click(secondOriginPickX, secondOriginPickY);
  await openGraphSettingsFromContextMenu(page, overlayGraphs.nth(1));
  await expect(page.locator(".graph-tool-row").getByRole("button", { name: "原点をクリックで指定" })).toBeVisible();
  await page.getByRole("button", { name: "関数を追加" }).click();
  await closeGraphSettingsPanel(page);
  const cdp = await page.context().newCDPSession(page);
  if (process.env.RATE) await cdp.send("Emulation.setCPUThrottlingRate", { rate: Number(process.env.RATE) });
  await rotateSelectedGraph(page, overlayGraphs.nth(1));
  await page.evaluate(() => {
    const log = (window.__log = []); const t0 = performance.now();
    const say = (w) => log.push(`${(performance.now() - t0).toFixed(0)} ${w}`);
    for (const type of ["pointerdown","mousedown","contextmenu","pointerup","mouseup","click","focusin","focusout","keydown","scroll","blur"]) window.addEventListener(type, (e) => say(`${type} b=${e.button} prevented=${e.defaultPrevented} on ${e.target?.nodeName}.${(e.target?.className?.baseVal ?? e.target?.className ?? "").toString().slice(0, 60)}`), true);
    window.addEventListener("contextmenu", (e) => say(`contextmenu(bubble) prevented=${e.defaultPrevented}`));
    new MutationObserver((list) => { for (const m of list) for (const n of [...m.addedNodes, ...m.removedNodes]) if (n instanceof Element && (n.querySelector?.(".overlay-shape-context-menu") || n.matches?.(".overlay-shape-context-menu"))) say(`${[...m.addedNodes].includes(n) ? "MENU ADD" : "MENU REMOVE"}`); }).observe(document.documentElement, { childList: true, subtree: true });
  });
  const secondGraphContextPoint = await graphLocalPointToScreen(page, overlayGraphs.nth(1), 0.64, 0.34);
  await page.mouse.click(secondGraphContextPoint.x, secondGraphContextPoint.y, { button: "right" });
  await page.waitForTimeout(700);
  const shown = await page.locator(".overlay-shape-context-menu").getByRole("menuitem", { name: "閉領域を塗りつぶす" }).count();
  console.log(shown ? "ok" : `BROKEN at ${JSON.stringify(secondGraphContextPoint)}`);
  if (!shown) {
    console.log((await page.evaluate(() => window.__log)).join("\n"));
    console.log("under the point: " + await page.evaluate(({ x, y }) => document.elementsFromPoint(x, y).slice(0, 6).map((e) => `${e.nodeName}.${(e.className?.baseVal ?? e.className ?? "").toString().slice(0, 60)}`).join(" | "), secondGraphContextPoint));
    console.log("rotation now: " + await overlayGraphs.nth(1).evaluate((e) => getComputedStyle(e).transform));
    await page.mouse.click(secondGraphContextPoint.x, secondGraphContextPoint.y, { button: "right" });
    await page.waitForTimeout(700);
    console.log("second try: " + await page.locator(".overlay-shape-context-menu").count());
  }
  expect(shown).toBe(1);
});

type SavedGraphShape = {
  x: number;
  y: number;
  props: {
    w: number;
    h: number;
    spec: {
      width: number;
      height: number;
      parameters?: Array<{ value: number; name: string; animation?: { playOnPage?: boolean } }>;
      viewBox: { xMin: string; xMax: string; yMin: string; yMax: string };
      graphViewBox?: { xMin: string; xMax: string; yMin: string; yMax: string };
      points?: Array<{ x?: string; y?: string; xTex?: string; yTex?: string }>;
      fills?: Array<{ pattern?: string }>;
    };
  };
};
function panel(page: import("@playwright/test").Page) {
  return page.getByRole("dialog", { name: "グラフの設定" });
}
async function startGraphCrop(page: import("@playwright/test").Page) {
  await chooseInsert(page, "グラフ");
  const graph = page.locator(".graph-shape").first();
  const box = (await graph.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.locator(".graph2d-container.cropping")).toHaveCount(1);
  return { graph, box };
}
async function dragGraphCropHandle(
  page: import("@playwright/test").Page,
  handle: "l" | "r" | "t" | "b",
  dx: number,
  dy: number,
  options: { alt?: boolean } = {},
) {
  const order = ["tl", "tr", "bl", "br", "t", "b", "l", "r"];
  const { x, y } = await visibleSpotOf(
    page.locator(".graph2d-container.cropping circle[fill='transparent']").nth(order.indexOf(handle)),
  );
  if (options.alt) await page.keyboard.down("Alt");
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 10 });
  await page.mouse.up();
  if (options.alt) await page.keyboard.up("Alt");
}
async function finishGraphCropByClickingPage(
  page: import("@playwright/test").Page,
  box: { x: number; y: number; width: number; height: number },
) {
  await page.mouse.click(box.x + 20, box.y + box.height + 150);
  await expect(page.locator(".graph2d-container.cropping")).toHaveCount(0);
}
async function flushOverlay(page: import("@playwright/test").Page) {
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("sigma-studio:flush-overlay-changes")));
}
async function chooseInsert(page: import("@playwright/test").Page, label: string) {
  await expect(page.locator(".tiptap.ProseMirror").first()).toBeVisible();
  await page.getByRole("button", { name: "挿入", exact: true }).click();
  const insertMenu = page.getByRole("menu", { name: "挿入", exact: true });
  await expect(insertMenu).toBeVisible();
  // メニュ項目のaccessible nameには右端のショートカット表示も含まれる。
  await insertMenu.getByRole("menuitem", { name: label }).click();
  if (label !== "グラフ") {
    return;
  }

  const surface = page.locator(".overlay-canvas-editor.inserting").first();
  await expect(surface).toBeVisible();
  const surfaceBox = await surface.boundingBox();
  expect(surfaceBox).not.toBeNull();
  const graphIndex = await page.locator(".graph-shape").count();
  const startX = surfaceBox!.x + 120 + graphIndex * 36;
  const startY = surfaceBox!.y + 120 + graphIndex * 220;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + 300, startY + 170, { steps: 8 });
  await expect(page.locator(".overlay-insert-preview-shape .graph2d-axes line")).toHaveCount(0);
  await page.mouse.up();
}
async function closeGraphSettingsPanel(page: import("@playwright/test").Page) {
  const panel = page.getByRole("dialog", { name: "グラフの設定" });
  await panel.getByRole("button", { name: "閉じる" }).click();
  await expect(panel).toHaveCount(0);
}
async function openGraphItemActions(
  page: import("@playwright/test").Page,
  testId: string,
  menuLabel: string,
) {
  // `⋯` は hover で開く。中身は色・線種・濃さのフォーム部品なので role は dialog。
  const menu = page.getByRole("dialog", { name: menuLabel });
  if (await menu.count() === 0) {
    const trigger = page.getByTestId(testId);
    await page.locator(`.graph-curve-editor:has([data-testid="${testId}"])`).hover();
    await trigger.hover();
  }
  await expect(menu).toBeVisible();
}
async function expectGraphSettingsPanelClearOfGraph(
  page: import("@playwright/test").Page,
  graph: import("@playwright/test").Locator,
) {
  const panelBox = await page.getByRole("dialog", { name: "グラフの設定" }).boundingBox();
  const graphBox = await graph.boundingBox();
  expect(panelBox).not.toBeNull();
  expect(graphBox).not.toBeNull();
  expect(panelBox!.width).toBeLessThanOrEqual(620);
  const intersects =
    panelBox!.x < graphBox!.x + graphBox!.width &&
    graphBox!.x < panelBox!.x + panelBox!.width &&
    panelBox!.y < graphBox!.y + graphBox!.height &&
    graphBox!.y < panelBox!.y + panelBox!.height;
  expect(intersects).toBe(false);
}
async function openGraphSettingsFromContextMenu(
  page: import("@playwright/test").Page,
  graph: import("@playwright/test").Locator,
) {
  const spot = await openSpotOnShape(page, graph, { x: 0.42, y: 0.48 });
  await page.mouse.click(spot.x, spot.y, { button: "right" });
  await page.locator(".overlay-shape-context-menu").getByRole("menuitem", { name: "グラフの設定…" }).click();
  await expect(page.getByRole("dialog", { name: "グラフの設定" })).toBeVisible();
}
function appUrl(path: string): string {
  return process.env.SIGMA_STUDIO_E2E_BASE_URL ? new URL(path, process.env.SIGMA_STUDIO_E2E_BASE_URL).toString() : path;
}
async function chooseGraphMenuOption(
  page: import("@playwright/test").Page,
  testId: string,
  optionName: string,
) {
  await page.getByTestId(testId).locator("button").first().click();
  await page.getByRole("menuitemradio", { name: optionName, exact: true }).click();
}
async function chooseGraphPaletteColor(
  page: import("@playwright/test").Page,
  testId: string,
  color: string,
) {
  await page.getByTestId(testId).click();
  await page.locator(`.color-popover [role="option"][title="${color}"]`).first().click();
}
async function openMathField(
  page: import("@playwright/test").Page,
  testId: string,
) {
  await page.getByTestId(testId).click();
  const field = page.getByTestId(`${testId}-field`);
  await expect(field).toBeVisible();
  await field.evaluate(async () => {
    await customElements.whenDefined("math-field");
  });
  await expect
    .poll(() => field.evaluate((element) => (element as HTMLElement & { value?: string }).value !== undefined))
    .toBe(true);
  return field;
}
async function setMathFieldValue(
  page: import("@playwright/test").Page,
  testId: string,
  tex: string,
) {
  const field = await openMathField(page, testId);
  await field.evaluate((element, value) => {
    const mathField = element as HTMLElement & { value: string };
    mathField.value = value;
    element.dispatchEvent(new Event("input", { bubbles: true }));
  }, tex);
  await field.press("Enter");
  await expect(page.getByTestId(`${testId}-field`)).toHaveCount(0);
}
async function setGraphRangeValue(
  page: import("@playwright/test").Page,
  testId: string,
  minTex: string,
  maxTex: string,
) {
  await setMathFieldValue(page, `${testId}-min`, minTex);
  await setMathFieldValue(page, `${testId}-max`, maxTex);
}
async function readMathFieldValue(
  page: import("@playwright/test").Page,
  testId: string,
): Promise<string> {
  const field = await openMathField(page, testId);
  const value = await field.evaluate((element) => (element as HTMLElement & { value: string }).value);
  await field.press("Escape");
  await expect(page.getByTestId(`${testId}-field`)).toHaveCount(0);
  return value;
}
async function readGraphRangeValue(
  page: import("@playwright/test").Page,
  testId: string,
): Promise<string> {
  const min = await readMathFieldValue(page, `${testId}-min`);
  const max = await readMathFieldValue(page, `${testId}-max`);
  return `${min}..${max}`;
}
async function getSavedFirstGraph(page: import("@playwright/test").Page): Promise<SavedGraphShape | null> {
  return page.evaluate(() => {
    const raw = window.localStorage.getItem("sigma-studio:e2e-document");
    if (!raw) return null;
    const document = JSON.parse(raw);
    const currentShapes = document.pageLayout?.overlay?.overlaySnapshot?.shapes ?? [];
    const overlays = Object.values(document.pageLayout?.overlays ?? {}) as Array<{
      overlaySnapshot?: { shapes?: Array<{ type?: string }> };
    }>;
    const shapes = [...currentShapes, ...overlays.flatMap((overlay) => overlay.overlaySnapshot?.shapes ?? [])];
    return shapes.find((shape: { type?: string }) => shape.type === "graph2dShape") ?? null;
  }) as Promise<SavedGraphShape | null>;
}
async function getSavedFirstGraphPoint(page: import("@playwright/test").Page) {
  const graph = await getSavedFirstGraph(page);
  return graph?.props.spec.points?.[0] ?? null;
}
async function getSavedGraphFills(page: import("@playwright/test").Page, index: number) {
  return page.evaluate((graphIndex) => {
    const raw = window.localStorage.getItem("sigma-studio:e2e-document");
    if (!raw) return [];
    const document = JSON.parse(raw);
    const shapes = document.pageLayout?.overlay?.overlaySnapshot?.shapes ?? [];
    const graphs = shapes.filter((shape: { type?: string }) => shape.type === "graph2dShape");
    return graphs[graphIndex]?.props?.spec?.fills ?? [];
  }, index) as Promise<Array<{ pattern?: string }>>;
}
async function expandGraphDisclosure(page: import("@playwright/test").Page, name: string) {
  const trigger = page.getByRole("button", { name, exact: true });
  await expect(trigger).toBeVisible();
  if ((await trigger.getAttribute("aria-expanded")) !== "true") {
    await trigger.click();
  }
  await expect(trigger).toHaveAttribute("aria-expanded", "true");
}
async function clickSecondGraphPositiveSineRegion(
  page: import("@playwright/test").Page,
  overlayGraphs: import("@playwright/test").Locator,
) {
  const point = await graphLocalPointToScreen(page, overlayGraphs.nth(1), 0.64, 0.34);
  await page.mouse.click(point.x, point.y);
}
async function doubleClickSecondGraphPositiveSineRegion(
  page: import("@playwright/test").Page,
  overlayGraphs: import("@playwright/test").Locator,
) {
  const point = await graphLocalPointToScreen(page, overlayGraphs.nth(1), 0.64, 0.34);
  await page.mouse.dblclick(point.x, point.y);
}
async function rotateSelectedGraph(page: import("@playwright/test").Page, shape: import("@playwright/test").Locator) {
  const handle = page.locator(".overlay-rotate-handle").first();
  await expect(handle).toBeVisible();
  const handleBox = await handle.boundingBox();
  const shapeBox = await shape.boundingBox();
  expect(handleBox).not.toBeNull();
  expect(shapeBox).not.toBeNull();

  const centerX = shapeBox!.x + shapeBox!.width / 2;
  const centerY = shapeBox!.y + shapeBox!.height / 2;
  await page.mouse.move(handleBox!.x + handleBox!.width / 2, handleBox!.y + handleBox!.height / 2);
  await page.mouse.down();
  await page.mouse.move(centerX + shapeBox!.width / 2 + 40, centerY, { steps: 8 });
  await page.mouse.up();
}
async function graphLocalPointToScreen(
  page: import("@playwright/test").Page,
  graph: import("@playwright/test").Locator,
  ratioX: number,
  ratioY: number,
) {
  return graph.evaluate((element, ratios) => {
    const graphElement = element as HTMLElement;
    const parent = graphElement.offsetParent as HTMLElement | null;
    if (!parent) {
      throw new Error("Could not find graph offset parent");
    }

    const parentRect = parent.getBoundingClientRect();
    const scaleX = parentRect.width / parent.offsetWidth;
    const scaleY = parentRect.height / parent.offsetHeight;
    const width = graphElement.offsetWidth * scaleX;
    const height = graphElement.offsetHeight * scaleY;
    const centerX = parentRect.left + (graphElement.offsetLeft * scaleX) + width / 2;
    const centerY = parentRect.top + (graphElement.offsetTop * scaleY) + height / 2;
    const transform = getComputedStyle(graphElement).transform;
    const matrix = transform === "none" ? null : new DOMMatrixReadOnly(transform);
    const rotation = matrix ? Math.atan2(matrix.b, matrix.a) : 0;
    const localX = (ratios.ratioX - 0.5) * width;
    const localY = (ratios.ratioY - 0.5) * height;
    const cos = Math.cos(rotation);
    const sin = Math.sin(rotation);

    return {
      x: centerX + localX * cos - localY * sin,
      y: centerY + localX * sin + localY * cos,
    };
  }, { ratioX, ratioY });
}
async function expectPlotSelectionToMatch(page: import("@playwright/test").Page) {
  const selectionBox = await page.locator(".overlay-selection-box").boundingBox();
  const plotBox = await page.locator(".graph2d-plot-bg").first().boundingBox();

  expect(selectionBox).not.toBeNull();
  expect(plotBox).not.toBeNull();
  expect(Math.abs(selectionBox!.x - plotBox!.x)).toBeLessThan(2);
  expect(Math.abs(selectionBox!.y - plotBox!.y)).toBeLessThan(2);
  expect(Math.abs(selectionBox!.width - plotBox!.width)).toBeLessThan(2);
  expect(Math.abs(selectionBox!.height - plotBox!.height)).toBeLessThan(2);
}
async function getSavedGraphCount(page: import("@playwright/test").Page) {
  return page.evaluate(() => {
    const raw = window.localStorage.getItem("sigma-studio:e2e-document");
    if (!raw) return 0;
    const document = JSON.parse(raw);
    const currentShapes = document.pageLayout?.overlay?.overlaySnapshot?.shapes ?? [];
    const overlays = Object.values(document.pageLayout?.overlays ?? {}) as Array<{
      overlaySnapshot?: { shapes?: Array<{ type?: string }> };
    }>;
    return [...currentShapes, ...overlays.flatMap((overlay) => overlay.overlaySnapshot?.shapes ?? [])]
      .filter((shape) => shape.type === "graph2dShape").length;
  });
}
