import { expect, test } from "@playwright/test";

import { sampleDocument } from "@/lib/sample-document";

import { installDesktopRuntimeMock } from "./desktop-runtime-mock";
import { expectUiSelectValue, selectUiOption } from "./ui-select";

test.beforeEach(async ({ page }) => {
  await installDesktopRuntimeMock(page, sampleDocument);
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto("/");
  await page.waitForSelector(".text-flow-editor", { timeout: 5_000 });
});

test("search dialog opens fully inside the viewport (not clipped)", async ({ page }) => {
  await page.getByRole("button", { name: "検索置換" }).first().click();

  const findWidget = page.locator(".find-widget");
  await expect(findWidget).toBeVisible();

  const box = await findWidget.boundingBox();
  const viewport = page.viewportSize()!;
  expect(box).not.toBeNull();
  // The whole widget must sit within the viewport on every side.
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width);
  expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height);

  // Closes when clicking outside.
  await page.mouse.click(viewport.width / 2, viewport.height - 40);
  await expect(findWidget).toHaveCount(0);

  // 右上の「手書きツール」の丸いボタンに隠れず、右端の「次を検索」まで押せる。Esc で閉じる。
  await page.getByRole("button", { name: "検索置換" }).first().click();
  await findWidget.getByRole("searchbox", { name: "検索", exact: true }).fill("の");
  await findWidget.getByRole("button", { name: "次を検索", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(findWidget).toHaveCount(0);
});

test("search frames the one it shows, also in a text box, and replaces only that one", async ({ page }) => {
  const line = (id: string, text: string) => ({ type: "paragraph" as const, id, children: [{ type: "text" as const, text }] });
  const doc = structuredClone(sampleDocument);
  doc.content = [line("p_first", "数列の極限を調べる。"), line("p_last", "極限はただ1つに決まる。")];
  doc.pageLayout = { ...doc.pageLayout!, overlay: { overlaySnapshot: { version: 1, assets: {}, shapes: [
    { id: "note", type: "text", x: 200, y: 500, props: { w: 160, h: 16, color: "#111111", size: "m", blocks: [line("in_note", "極限の例")] } },
  ] } } };
  await installDesktopRuntimeMock(page, doc);
  await page.goto("/");
  await page.locator(".startup-splash").waitFor({ state: "hidden", timeout: 10_000 });
  await page.keyboard.press("ControlOrMeta+f");
  const widget = page.locator(".find-widget"), found = widget.getByRole("status"), frame = page.locator(".notebook-found[data-now]");
  await widget.getByRole("searchbox", { name: "検索", exact: true }).fill("極限");
  await expect(found).toHaveText("3 件");
  await expect(frame).toHaveCount(0);
  for (const at of [1, 2, 3]) {
    await page.keyboard.press("Enter");
    await expect(found).toHaveText(`${at} / 3 件`);
    await expect(frame).toHaveCount(1);
  }
  // 3つ目は、本文より下にあるテキストボックスの中。
  const note = page.locator('[data-overlay-shape-id="note"]');
  await expect.poll(async () => {
    const box = (await note.boundingBox())!, words = (await frame.boundingBox())!, middle = words.y + words.height / 2;
    return words.x >= box.x - 1 && words.x + words.width < box.x + box.width / 2 && middle > box.y && middle < box.y + box.height;
  }).toBe(true);
  await widget.getByRole("button", { name: "置換を開く", exact: true }).click();
  await widget.getByRole("textbox", { name: "置換", exact: true }).fill("上限");
  await widget.getByRole("button", { name: "置換", exact: true }).click();
  await expect(note).toHaveText("上限の例");
  await expect(found).toHaveText("1 / 2 件");
  await expect.poll(() => page.evaluate(() => {
    const saved = JSON.parse(window.localStorage.getItem("sigma-studio:e2e-document") ?? "null");
    return [...saved.content, ...saved.pageLayout.overlay.overlaySnapshot.shapes[0].props.blocks].map((block: { children: { text: string }[] }) => block.children[0].text);
  })).toEqual(["数列の極限を調べる。", "極限はただ1つに決まる。", "上限の例"]);
});

test("text color button is not stuck in the selected state", async ({ page }) => {
  await page.locator(".startup-splash").waitFor({ state: "hidden", timeout: 10_000 });
  const paragraph = page.locator(".text-flow-editor p[data-sigma-doc-id]").filter({ hasText: /\S/ }).first();
  await expect(paragraph).toBeVisible();
  await paragraph.evaluate((element) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const text = walker.nextNode();
    if (!text || !text.textContent) {
      throw new Error("selectable paragraph text was not found");
    }
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, Math.min(4, text.textContent.length));
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
  });

  const colorButton = page.locator(".editor-menubar").getByRole("button", { name: "文字色" });
  await expect(colorButton).toBeVisible();
  await expect(colorButton).toBeEnabled();
  await expect(colorButton).not.toHaveClass(/active/);

  // Open the palette and pick a color; the popover should be portaled to <body>.
  await colorButton.click();
  const palette = page.locator(".color-popover .color-palette");
  await expect(palette).toBeVisible();
  await palette.locator(".color-palette-swatch").first().click();

  // After choosing a color the button must return to its resting (unselected) look.
  await expect(palette).toBeHidden();
  await expect(colorButton).toHaveAttribute("aria-expanded", "false");
  await expect(colorButton).not.toHaveClass(/active/);
  await colorButton.evaluate((element) => element.blur());
  await page.mouse.move(1390, 890);
  // Resting state has a transparent background (selected state uses --surface-muted).
  await expect.poll(async () => {
    const background = await colorButton.evaluate((element) => getComputedStyle(element).backgroundColor);
    return ["rgba(0, 0, 0, 0)", "transparent"].includes(background);
  }).toBe(true);
});

test("inserted body paragraph is focused and supports font controls", async ({ page }) => {
  await page.locator(".text-flow-editor").first().click();

  await page.getByRole("button", { name: "挿入", exact: true }).click();
  await page.getByRole("menuitem", { name: "本文", exact: true }).click();

  await expect.poll(async () => page.evaluate(() => (
    document.activeElement?.closest(".text-flow-editor") != null
  ))).toBe(true);
  await expect.poll(async () => page.evaluate(() => window.getSelection()?.toString() ?? "")).toBe("");
  await expect.poll(async () => page.evaluate(() => {
    const selection = window.getSelection();
    const node = selection?.focusNode instanceof Element
      ? selection.focusNode
      : selection?.focusNode?.parentElement;
    const paragraph = node?.closest("[data-sigma-doc-id]");
    return {
      placeholder: paragraph?.getAttribute("data-placeholder"),
      hasMark: Boolean(paragraph?.querySelector("[data-formatting-mark='paragraph']")),
      text: paragraph?.textContent?.replace(/\u200b/g, "").trim() ?? "",
    };
  })).toEqual({ placeholder: null, hasMark: true, text: "" });
  await page.keyboard.type("本文追加テスト");
  await expect(page.locator(".page-flow").getByText("本文を入力", { exact: true })).toHaveCount(0);
  await expect(page.locator(".page-flow").getByText("本文追加テスト", { exact: true })).toBeVisible();
  await page.evaluate(() => {
    const block = Array.from(document.querySelectorAll<HTMLElement>("[data-sigma-doc-id]"))
      .find((element) => element.textContent?.includes("本文追加テスト"));
    if (!block) throw new Error("inserted body paragraph was not found");
    const range = document.createRange();
    range.selectNodeContents(block);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
  });

  await page.locator('input[aria-label="フォントサイズ"]').click();
  await page.getByRole("textbox", { name: "フォントサイズ", exact: true }).fill("15");
  await page.getByRole("textbox", { name: "フォントサイズ", exact: true }).press("Enter");
  await page.locator(".editor-menubar").getByRole("button", { name: /^フォント:/ }).click();
  const fontMenu = page.getByRole("menu", { name: "フォント", exact: true });
  await expect(fontMenu).toBeVisible();
  await expect(fontMenu).toHaveCSS("overflow-y", /^(auto|scroll)$/);
  await page.getByRole("searchbox", { name: "フォントを検索" }).fill("BIZ");
  await expect(page.getByRole("menuitemradio", { name: /^BIZ/ })).toHaveText(["BIZ UDPゴシック", "BIZ UDP明朝"]);
  await page.getByRole("menuitemradio", { name: "BIZ UDP明朝", exact: true }).click();

  await expect.poll(async () => {
    return page.evaluate(() => {
      const block = Array.from(window.document.querySelectorAll("[data-sigma-doc-id]"))
        .find((element) => element.textContent?.includes("本文追加テスト"));
      return block?.outerHTML ?? "";
    });
  }).toContain("font-size: 15pt");
  await expect.poll(async () => {
    return page.evaluate(() => {
      const block = Array.from(window.document.querySelectorAll("[data-sigma-doc-id]"))
        .find((element) => element.textContent?.includes("本文追加テスト"));
      return block?.outerHTML ?? "";
    });
  }).toContain("BIZ UDPMincho");
  await expect.poll(async () => page.evaluate(() => {
    const raw = localStorage.getItem("sigma-studio:e2e-document");
    return raw ?? "";
  })).toContain("BIZ UDPMincho");
});

test("main editor omits the overview grid and zoom stops at the 10 percent minimum", async ({ page }) => {
  await expect(page.getByRole("button", { name: "グリッド表示", exact: true })).toHaveCount(0);

  const zoomSelect = page.getByRole("combobox", { name: "ズーム", exact: true });
  await selectUiOption(zoomSelect, "10");
  await expectUiSelectValue(zoomSelect, "10");
  await page.getByRole("button", { name: "縮小", exact: true }).click();
  await expectUiSelectValue(zoomSelect, "10");
});

test("page settings dialog closes when its backdrop is pressed", async ({ page }) => {
  await page.getByRole("button", { name: "設定", exact: true }).click();
  await page.getByRole("menuitem", { name: "ページ設定", exact: true }).click();

  const dialog = page.getByRole("dialog", { name: "ページ設定", exact: true });
  await expect(dialog).toBeVisible();
  await page.locator(".page-settings-backdrop").click({ position: { x: 8, y: 8 } });
  await expect(dialog).toHaveCount(0);
});

test("table can be inserted directly from the editing toolbar", async ({ page }) => {
  const insertMenuButton = page.getByRole("button", { name: "挿入", exact: true });
  await insertMenuButton.click();
  await expect(page.getByRole("menuitem", { name: "表", exact: true })).toHaveCount(0);
  await insertMenuButton.click();

  const tableButton = page.getByRole("button", { name: "表", exact: true }).first();
  await expect(tableButton).toBeVisible();
  await tableButton.click();

  await expect(page.getByRole("dialog", { name: "表を挿入" })).toHaveCount(0);
  const canvas = page.locator(".overlay-canvas-editor").first();
  await expect(canvas).toHaveAttribute("data-overlay-insert-command", "table");
  await page.keyboard.press("Escape");
  await expect(page.locator(".overlay-insert-preview-shape")).toHaveCount(0);
  await tableButton.click();
  const bounds = await canvas.boundingBox();
  await page.mouse.click(bounds!.x + 100, bounds!.y + 200);
  const tableShape = page.locator(".overlay-shape-tableShape");
  await expect(tableShape).toHaveCount(1);
  await expect(tableShape.locator("td")).toHaveCount(4);
});
