import { expect, test, type Page } from "@playwright/test";

import { QUICK_TOOLBAR } from "./ui-layout-chrome";
import { installDesktopRuntimeMock } from "./desktop-runtime-mock";
import { ensurePageLayout, type InlineNode, type ParagraphNode, type SigmaBlock, type SigmaDocument } from "@/features/document";

const MINCHO_FONT_VALUE = '"Hiragino Mincho ProN", "Yu Mincho", YuMincho, serif';

for (const region of ["body", "footer"] as const) {
  test(`selects small note sizes in the ${region} and keeps 8pt after saving and reopening`, async ({ page }) => {
    await page.setViewportSize({ width: 1400, height: 900 });
    const note = "(第1問は次ページに続く)";
    const source = ensurePageLayout(createDocument([{
      type: "paragraph", id: "format_target", children: [{ type: "text", text: note }],
    }]));
    if (region === "footer") {
      source.pageLayout!.footer = {
        enabled: true, heightMm: 15, offsetMm: 5, showOnFirstPage: true,
        blocks: source.content as ParagraphNode[],
      };
      source.content = [{ type: "paragraph", id: "body", children: [{ type: "text", text: "問題の本文" }] }];
    }
    await installDesktopRuntimeMock(page, source);
    await page.goto("/");
    await expect(page.locator(".startup-splash")).toBeHidden();
    if (region === "footer") await page.locator(".page-running-editor-band.footer").first().dblclick();
    const block = page.locator('.text-flow-editor [data-sigma-doc-id="format_target"]');
    await expect(block).toBeVisible();
    await selectTextRange(page, "format_target", 0, note.length);

    for (const size of [1, 2, 3, 4, 5, 6, 7, 9, 8]) {
      await page.locator(QUICK_TOOLBAR).getByRole("textbox", { name: "フォントサイズ", exact: true }).click();
      await page.locator(QUICK_TOOLBAR).getByRole("textbox", { name: "フォントサイズ", exact: true }).fill(String(size));
      await page.locator(QUICK_TOOLBAR).getByRole("textbox", { name: "フォントサイズ", exact: true }).press("Enter");
      await expect.poll(() => block.locator("[style*='font-size']").first()
        .evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize))).toBeCloseTo(size * 4 / 3, 3);
      await expect.poll(() => selectedText(page)).toBe(note);
      await expect.poll(() => block.evaluate((element, expected) =>
        Math.abs((element as HTMLElement).offsetHeight - expected), size * 4 / 3 * 1.78)).toBeLessThan(1);
    }
    await expect.poll(() => page.evaluate((targetRegion) => {
      const saved = JSON.parse(localStorage.getItem("sigma-studio:e2e-document") ?? "null") as SigmaDocument | null;
      const paragraph = targetRegion === "footer" ? saved?.pageLayout?.footer?.blocks[0] : saved?.content[0];
      return paragraph?.type === "paragraph" ? paragraph.children : null;
    }, region)).toEqual([{ type: "text", text: note, fontSize: 8 }]);
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("sigma-studio:e2e-document")!) as SigmaDocument);
    await installDesktopRuntimeMock(page, saved);
    await page.reload();
    if (region === "footer") await page.locator(".page-running-editor-band.footer").first().dblclick();
    await expect(block.locator("[style*='font-size']").first()).toHaveCSS("font-size", "10.6667px");
    await expect(block).toHaveText(note);
    await expect.poll(() => block.evaluate((element) =>
      Math.abs((element as HTMLElement).offsetHeight - 8 * 4 / 3 * 1.78))).toBeLessThan(1);
  });

  test(`enters custom sizes down to 1pt in the ${region} and preserves the selected range after reopening`, async ({ page }) => {
    await page.setViewportSize({ width: 1400, height: 900 });
    const source = ensurePageLayout(createDocument([{
      type: "paragraph", id: "format_target", children: [{ type: "text", text: "前 注記 後" }],
    }]));
    if (region === "footer") {
      source.pageLayout!.footer = {
        enabled: true, heightMm: 15, offsetMm: 5, showOnFirstPage: true,
        blocks: source.content as ParagraphNode[],
      };
      source.content = [{ type: "paragraph", id: "body", children: [{ type: "text", text: "本文" }] }];
    }
    await installDesktopRuntimeMock(page, source);
    await page.goto("/");
    await expect(page.locator(".startup-splash")).toBeHidden();
    if (region === "footer") await page.locator(".page-running-editor-band.footer").first().dblclick();
    const block = page.locator('.text-flow-editor [data-sigma-doc-id="format_target"]');
    await expect(block).toBeVisible();
    await selectTextRange(page, "format_target", 2, 4);
    const sizeButton = page.locator(QUICK_TOOLBAR).getByRole("textbox", { name: "フォントサイズ", exact: true });
    const sizeInput = page.locator(QUICK_TOOLBAR).getByRole("textbox", { name: "フォントサイズ", exact: true });
    await sizeButton.click();

    for (const value of ["0", "-1", ""]) {
      await sizeInput.fill(value);
      await sizeInput.press("Enter");
      await expect(sizeInput).toHaveValue("12");
      await expect(block.locator("[style*='font-size']")).toHaveCount(0);
    }
    // 常設の入力へフォーカスを移しても、本文の選択範囲だけに適用する。
    await sizeInput.fill("7.5");
    await sizeInput.press("Enter");
    await expect.poll(() => selectedText(page)).toBe("注記");
    await expect(block.locator("[style*='font-size']")).toHaveText("注記");
    await expect(block.locator("[style*='font-size']")).toHaveCSS("font-size", "10px");
    const savedChildren = () => page.evaluate((targetRegion) => {
      const saved = JSON.parse(localStorage.getItem("sigma-studio:e2e-document") ?? "null") as SigmaDocument | null;
      const paragraph = targetRegion === "footer" ? saved?.pageLayout?.footer?.blocks[0] : saved?.content[0];
      return paragraph?.type === "paragraph" ? paragraph.children : null;
    }, region);
    await expect.poll(savedChildren).toEqual([
      { type: "text", text: "前 " }, { type: "text", text: "注記", fontSize: 7.5 }, { type: "text", text: " 後" },
    ]);

    // 常設の入力欄でも Escape は未確定の値を破棄する。
    await sizeButton.focus();
    await expect(sizeInput).toBeFocused();
    await expect(sizeInput).toHaveValue("7.5");
    await sizeInput.fill("2");
    await sizeInput.press("Escape");
    await expect(sizeInput).toBeVisible();
    await expect(sizeInput).toHaveValue("7.5");
    await expect(block.locator("[style*='font-size']")).toHaveCSS("font-size", "10px");

    await sizeButton.focus();
    await expect(sizeInput).toHaveValue("7.5");
    await sizeInput.fill("1");
    await sizeInput.press("Enter");
    await expect.poll(() => selectedText(page)).toBe("注記");
    await expect.poll(savedChildren).toEqual([
      { type: "text", text: "前 " }, { type: "text", text: "注記", fontSize: 1 }, { type: "text", text: " 後" },
    ]);
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("sigma-studio:e2e-document")!) as SigmaDocument);
    await installDesktopRuntimeMock(page, saved);
    await page.reload();
    if (region === "footer") await page.locator(".page-running-editor-band.footer").first().dblclick();
    await expect(block).toHaveText("前 注記 後");
    await expect(block.locator("[style*='font-size']")).toHaveText("注記");
    await expect.poll(() => block.locator("[style*='font-size']")
      .evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize))).toBeCloseTo(4 / 3, 3);
  });
}

test("shows inherited and mixed effective sizes and steps by 1pt", async ({ page }) => {
    await page.setViewportSize({ width: 1500, height: 1000 });
    const source = createDocument([
      { type: "paragraph", id: "empty_size", children: [] },
      { type: "heading", id: "heading_size", level: 2, children: [{ type: "text", text: "見出し" }] },
      { type: "paragraph", id: "inherited_size", children: [{ type: "text", text: "本文" }] },
      { type: "paragraph", id: "mixed_size", children: [
        { type: "text", text: "注記", fontSize: 7.54 }, { type: "text", text: "本文" },
      ] },
      { type: "paragraph", id: "math_size", children: [
        { type: "text", text: "前" },
        { type: "mathInline", id: "sized_math", tex: "x^2", display: "inline", semanticRole: "expression" },
        { type: "text", text: "後" },
      ] },
    ]);
    await installDesktopRuntimeMock(page, source);
    await page.goto("/");
    const toolbar = page.locator(QUICK_TOOLBAR);
    const sizeButton = toolbar.getByRole("textbox", { name: "フォントサイズ", exact: true });
    const up = toolbar.getByRole("button", { name: "フォントサイズを大きく", exact: true });
    const down = toolbar.getByRole("button", { name: "フォントサイズを小さく", exact: true });
    const block = (id: string) => page.locator(`.text-flow-editor [data-sigma-doc-id="${id}"]`);
    await expect(block("heading_size")).toBeVisible();
    await placeCaret(page, "heading_size", 1);
    await expect(sizeButton).toHaveValue("17");
    await expect(toolbar.locator(".toolbar-font-size-control")).toHaveAttribute("title", "17.04pt");
    await placeCaret(page, "inherited_size", 1);
    await expect(sizeButton).toHaveValue("12");
    await block("empty_size").click();
    await expect(sizeButton).toHaveValue("12");
    // Merely reading the control must not bake inheritance into saved runs.
    await expect(block("heading_size").locator("[style*='font-size']")).toHaveCount(0);
    await expect(block("inherited_size").locator("[style*='font-size']")).toHaveCount(0);

    await selectTextRange(page, "mixed_size", 0, 4);
    await expect(sizeButton).toHaveValue("7.5");
    // While sizes are mixed the control says so instead of naming one size; each run steps by itself.
    await expect(toolbar.locator(".toolbar-font-size-control")).toHaveAttribute("title", /サイズが混在しています/);
    const savedSizes = () => page.evaluate(() => {
      const saved = JSON.parse(localStorage.getItem("sigma-studio:e2e-document") ?? "null") as SigmaDocument | null;
      const mixed = saved?.content.find((item) => item.id === "mixed_size");
      return mixed?.type === "paragraph" ? mixed.children.map((node) => node.type === "text" ? [node.text, node.fontSize] : node.type) : null;
    });
    await up.click();
    await expect(sizeButton).toHaveValue("8.5");
    await expect.poll(savedSizes).toEqual([["注記", 8.54], ["本文", 13]]);
    await expect.poll(() => selectedText(page)).toBe("注記本文");
    await down.click();
    await expect(sizeButton).toHaveValue("7.5");
    await expect.poll(savedSizes).toEqual([["注記", 7.54], ["本文", 12]]);

    // Text selection including math uses the outer inline size, not KaTeX's scaled glyph size.
    await selectTextAcrossBlocks(page, "math_size", "math_size");
    await expect(sizeButton).toHaveValue("12");
    await up.click();
    await expect(sizeButton).toHaveValue("13");
    await expect(block("math_size").locator(".inline-math-node")).toHaveCSS("font-size", "17.3333px");

    await sizeButton.click();
    const input = page.locator(QUICK_TOOLBAR).getByRole("textbox", { name: "フォントサイズ", exact: true });
    await expect(page.getByRole("menuitemradio", { name: "自動", exact: true })).toHaveCount(0);
    await expect(page.getByRole("menu", { name: "フォントサイズ" })).toHaveCount(0);
    await input.fill("7.5");
    await input.press("ArrowUp");
    await expect(input).toHaveValue("8.5");
    await input.press("ArrowDown");
    await expect(input).toHaveValue("7.5");
    await input.fill("1");
    await input.press("Enter");
    await expect(down).toBeEnabled();
    await up.click();
    await expect(sizeButton).toHaveValue("2");
    await expect(down).toBeEnabled();

    // The pre-existing numeric input has no fixed upper limit; preserve that contract.
    await sizeButton.click();
    await input.fill("144.5");
    await input.press("Enter");
    await expect(sizeButton).toHaveValue("144.5");
    await down.click();
    await expect(sizeButton).toHaveValue("143.5");
    await expect.poll(() => page.evaluate(() => {
      const saved = JSON.parse(localStorage.getItem("sigma-studio:e2e-document")!) as SigmaDocument;
      return saved.content;
    })).toEqual(source.content.map((node) => {
      if (node.id === "mixed_size" && node.type === "paragraph") return { ...node, children: [{ type: "text", text: "注記", fontSize: 7.54 }, { type: "text", text: "本文", fontSize: 12 }] };
      if (node.id === "math_size" && node.type === "paragraph") return { ...node, children: node.children.map((child) => ({ ...child, fontSize: 143.5 })) };
      return node;
    }));
});

test("fits each line to its runs while retaining math, blank lines, and paragraph spacing", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 1000 });
  await installDesktopRuntimeMock(page, createDocument([
    { type: "paragraph", id: "tiny", children: [{ type: "text", text: "小さい注記", fontSize: 7.5 }] },
    { type: "paragraph", id: "mixed", children: [
      { type: "text", text: "本文" }, { type: "text", text: "注記", fontSize: 1 },
    ] },
    { type: "paragraph", id: "lines", children: [
      { type: "text", text: "本文\n" }, { type: "text", text: "小さい行", fontSize: 1 },
    ] },
    { type: "paragraph", id: "wrapped", children: [
      { type: "text", text: "本文 " }, { type: "text", text: "小さい文字で折り返す行。".repeat(140), fontSize: 1 },
    ] },
    { type: "paragraph", id: "math", children: [
      { type: "text", text: "注記", fontSize: 1 }, { type: "mathInline", display: "inline", id: "fraction", tex: "\\dfrac{1}{\\dfrac{x}{y}}" },
    ] },
    { type: "paragraph", id: "space", lineHeight: "1.5", spaceAfterPx: 18, children: [{ type: "text", text: "余白つき", fontSize: 1 }] },
    { type: "paragraph", id: "blank", children: [] },
    { type: "paragraph", id: "breaks", children: [{ type: "text", text: "一行目\n\n三行目", fontSize: 1 }] },
    { type: "heading", id: "tiny_heading", level: 2, children: [{ type: "text", text: "小さい見出し", fontSize: 1 }] },
    { type: "paragraph", id: "following", children: [{ type: "text", text: "次の本文" }] },
  ]));
  await page.goto("/");
  await expect(page.locator(".startup-splash")).toBeHidden();
  await expect(page.locator('.text-flow-editor [data-sigma-doc-id="tiny"]')).toBeVisible();
  await selectTextRange(page, "tiny", 0, 5);
  await page.locator(QUICK_TOOLBAR).getByRole("textbox", { name: "フォントサイズ", exact: true }).click();
  await page.locator(QUICK_TOOLBAR).getByRole("textbox", { name: "フォントサイズ", exact: true }).fill("1");
  await page.locator(QUICK_TOOLBAR).getByRole("textbox", { name: "フォントサイズ", exact: true }).press("Enter");

  const checkLayout = async () => {
    await page.evaluate(() => document.fonts.ready);
    await expect.poll(() => page.evaluate(() => {
      const block = (id: string) => document.querySelector<HTMLElement>(`.text-flow-editor [data-sigma-doc-id="${id}"]`)!;
      const errors: string[] = [];
      const close = (id: string, expected: number) => {
        const actual = block(id).offsetHeight;
        if (Math.abs(actual - expected) > 1) errors.push(`${id}: ${actual} vs ${expected}`);
      };
      const ordinaryLine = 12 * 4 / 3 * 1.78;
      const tinyLine = 1 * 4 / 3 * 1.78;
      close("tiny", tinyLine);
      close("mixed", ordinaryLine);
      close("lines", ordinaryLine + tinyLine);
      close("space", 1 * 4 / 3 * 1.5 + 18);
      close("blank", ordinaryLine);
      close("breaks", tinyLine * 3);
      close("tiny_heading", 1 * 4 / 3 * 1.34);

      const normal = block("mixed").querySelector<HTMLElement>("[data-sigma-doc-inherited-font]")!;
      if (Math.abs(parseFloat(getComputedStyle(normal).fontSize) - 16) > 0.01) errors.push("inherited text resized");
      const math = block("math").querySelector<HTMLElement>(".inline-math-node")!;
      if (Math.abs(parseFloat(getComputedStyle(math).fontSize) - 16) > 0.01) errors.push("inherited math resized");
      if (block("math").offsetHeight < math.offsetHeight) errors.push("fraction exceeds its line");

      const wrapped = block("wrapped");
      const small = wrapped.querySelector<HTMLElement>("span[style*='font-size']")!;
      const range = document.createRange();
      range.selectNodeContents(small);
      const lineCount = new Set(Array.from(range.getClientRects())
        .filter((rect) => rect.width > 0 && rect.height > 0)
        .map((rect) => rect.top.toFixed(1))).size;
      if (lineCount < 2) errors.push("fixture did not wrap");
      close("wrapped", ordinaryLine + (lineCount - 1) * tinyLine);
      return errors;
    })).toEqual([]);
  };
  await checkLayout();
  await expect.poll(() => page.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem("sigma-studio:e2e-document") ?? "null") as SigmaDocument | null;
    const first = saved?.content[0];
    return first?.type === "paragraph" ? first.children[0]?.fontSize : null;
  })).toBe(1);
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("sigma-studio:e2e-document")!) as SigmaDocument);
  expect(JSON.stringify(saved)).not.toContain("sigma-doc-text-line-font-size");
  await installDesktopRuntimeMock(page, saved);
  await page.reload();
  await expect(page.locator('.text-flow-editor [data-sigma-doc-id="tiny"]')).toBeVisible();
  await checkLayout();
});

test("pastes copied text over a selection without splitting the paragraph", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await installDesktopRuntimeMock(page, createDocument([
    { type: "paragraph", id: "copy_source", children: [{ type: "text", text: "置換", fontSize: 8, marks: ["bold"] }] },
    { type: "paragraph", id: "format_target", children: [{ type: "text", text: "Alpha Beta Gamma" }] },
    { type: "paragraph", id: "following_blank", children: [] },
    { type: "paragraph", id: "following_text", children: [{ type: "text", text: "次の段落" }] },
  ]));
  await page.goto("/");
  await expect(page.locator(".startup-splash")).toBeHidden();
  await selectTextRange(page, "copy_source", 0, 2);
  await expect.poll(() => selectedText(page)).toBe("置換");
  await page.keyboard.press("ControlOrMeta+C");
  await selectTextRange(page, "format_target", 6, 10);
  await expect.poll(() => selectedText(page)).toBe("Beta");
  await page.keyboard.press("ControlOrMeta+V");

  const target = page.locator('.text-flow-editor [data-sigma-doc-id="format_target"]');
  await expect(target).toHaveText("Alpha 置換 Gamma");
  await page.keyboard.type("!");
  await expect(target).toHaveText("Alpha 置換! Gamma");
  await expect.poll(() => page.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem("sigma-studio:e2e-document") ?? "null") as SigmaDocument | null;
    return saved?.content.map((block) => ({
      id: block.id,
      text: block.type === "paragraph" ? block.children.map((node) => node.type === "text" ? node.text : "").join("") : null,
    }));
  })).toEqual([
    { id: "copy_source", text: "置換" },
    { id: "format_target", text: "Alpha 置換! Gamma" },
    { id: "following_blank", text: "" },
    { id: "following_text", text: "次の段落" },
  ]);
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("sigma-studio:e2e-document")!) as SigmaDocument);
  const pasted = saved.content[1];
  expect(pasted.type === "paragraph" && pasted.children).toContainEqual({ type: "text", text: "置換!", fontSize: 8, marks: ["bold"] });
  await installDesktopRuntimeMock(page, saved);
  await page.reload();
  await expect(target).toHaveText("Alpha 置換! Gamma");
  await expect(target.locator("strong")).toHaveText("置換!");
});

test("keeps the selected text range while applying font size and font family", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await installDesktopRuntimeMock(page, createDocument([
    {
      id: "format_target",
      type: "paragraph",
      children: [
        { type: "text", text: "Alpha " },
        { type: "text", text: "Beta", color: "#dc2626" },
        { type: "text", text: " " },
        { type: "text", text: "Gamma", backgroundColor: "#fff3c2" },
        { type: "text", text: " Delta" },
      ],
    },
  ]));

  await page.goto("/");
  await expect(page.locator('.text-flow-editor [data-sigma-doc-id="format_target"]')).toBeVisible();

  await selectTextRange(page, "format_target", 6, 16);
  await expect.poll(() => selectedText(page)).toBe("Beta Gamma");

  await page.locator(QUICK_TOOLBAR).getByRole("textbox", { name: "フォントサイズ", exact: true }).click();
  await page.locator(QUICK_TOOLBAR).getByRole("textbox", { name: "フォントサイズ", exact: true }).fill("15");
  await page.locator(QUICK_TOOLBAR).getByRole("textbox", { name: "フォントサイズ", exact: true }).press("Enter");
  await expect.poll(() => selectedText(page)).toBe("Beta Gamma");
  await expect.poll(() => textRangeStyleSummary(page)).toMatchObject({
    selectedAllStyled: true,
    prefixStyled: false,
    suffixStyled: false,
  });

  await page.locator(QUICK_TOOLBAR).getByRole("button", { name: /^フォント:/ }).click();
  await page.getByRole("searchbox", { name: "フォントを検索" }).fill("Hiragino Mincho");
  await page.getByRole("menuitemradio", { name: "Hiragino Mincho ProN", exact: true }).click();
  await expect.poll(() => selectedText(page)).toBe("Beta Gamma");
  await expect.poll(() => textRangeStyleSummary(page)).toMatchObject({
    selectedAllStyled: true,
    selectedAllFontFamily: true,
    prefixStyled: false,
    suffixStyled: false,
  });
});

test("reflects the caret's inline marks on the toolbar buttons", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await installDesktopRuntimeMock(page, createDocument([
    {
      id: "format_target",
      type: "paragraph",
      children: [
        { type: "text", text: "Plain " },
        { type: "text", text: "Strong", marks: ["bold"] },
        { type: "text", text: " tail" },
      ],
    },
  ]));

  await page.goto("/");
  await expect(page.locator('.text-flow-editor [data-sigma-doc-id="format_target"]')).toBeVisible();

  const boldButton = page.getByRole("button", { name: "太字", exact: true });
  const italicButton = page.getByRole("button", { name: "斜体", exact: true });

  await placeCaret(page, "format_target", 3);
  await expect(boldButton).toHaveAttribute("aria-pressed", "false");

  await placeCaret(page, "format_target", 9);
  await expect(boldButton).toHaveAttribute("aria-pressed", "true");
  await expect(boldButton).toHaveClass(/\bactive\b/);
  await expect(italicButton).toHaveAttribute("aria-pressed", "false");

  await placeCaret(page, "format_target", 15);
  await expect(boldButton).toHaveAttribute("aria-pressed", "false");

  // Selecting the bold run and toggling from the toolbar must flip the button back
  // in the same interaction, without waiting for another caret move.
  await selectTextRange(page, "format_target", 6, 12);
  await expect(boldButton).toHaveAttribute("aria-pressed", "true");
  await boldButton.click();
  await expect(boldButton).toHaveAttribute("aria-pressed", "false");
});

test("toggles from the caret forward instead of formatting the whole block", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await installDesktopRuntimeMock(page, createDocument([
    {
      id: "format_target",
      type: "paragraph",
      children: [{ type: "text", text: "Alpha" }],
    },
  ]));

  await page.goto("/");
  await expect(page.locator('.text-flow-editor [data-sigma-doc-id="format_target"]')).toBeVisible();

  const boldButton = page.getByRole("button", { name: "太字", exact: true });

  // Caret at the end of the paragraph, nothing selected: bolding must arm the caret,
  // not repaint "Alpha".
  await placeCaret(page, "format_target", 5);
  await boldButton.click();
  await expect(boldButton).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => savedParagraphRuns(page)).toEqual([
    { text: "Alpha", bold: false },
  ]);

  await page.keyboard.type("Beta");
  await expect.poll(() => savedParagraphRuns(page)).toEqual([
    { text: "Alpha", bold: false },
    { text: "Beta", bold: true },
  ]);

  // Turning it back off from the same caret only affects what comes next.
  await boldButton.click();
  await page.keyboard.type("Gamma");
  await expect.poll(() => savedParagraphRuns(page)).toEqual([
    { text: "Alpha", bold: false },
    { text: "Beta", bold: true },
    { text: "Gamma", bold: false },
  ]);
});

test("inherits the previous inline formatting after Enter", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await installDesktopRuntimeMock(page, createDocument([
    {
      id: "format_target",
      type: "paragraph",
      children: [{
        type: "text",
        text: "書式付き本文",
        marks: ["bold"],
        color: "#1d4ed8",
        fontFamily: MINCHO_FONT_VALUE,
        fontSize: 18,
      }],
    },
  ]));

  await page.goto("/");
  await expect(page.locator('.text-flow-editor [data-sigma-doc-id="format_target"]')).toBeVisible();

  await placeCaret(page, "format_target", 6);
  await page.keyboard.press("Enter");
  await page.keyboard.type("継続");

  await expect.poll(() => page.evaluate(() => {
    const raw = window.localStorage.getItem("sigma-studio:e2e-document");
    const saved = raw ? JSON.parse(raw) as SigmaDocument : null;
    const continued = saved?.content
      .filter((block): block is ParagraphNode => block.type === "paragraph")
      .flatMap((block) => block.children)
      .find((node): node is Extract<InlineNode, { type: "text" }> => (
        node.type === "text" && node.text === "継続"
      ));
    return continued ? {
      bold: (continued.marks ?? []).includes("bold"),
      color: continued.color,
      fontFamily: continued.fontFamily,
      fontSize: continued.fontSize,
    } : null;
  })).toEqual({
    bold: true,
    color: "#1d4ed8",
    fontFamily: MINCHO_FONT_VALUE,
    fontSize: 18,
  });
});

test("shows the body menu instead of format controls when right-clicking selected text", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await installDesktopRuntimeMock(page, createDocument([
    {
      id: "format_target",
      type: "paragraph",
      children: [{ type: "text", text: "Alpha Beta Gamma Delta" }],
    },
  ]));

  await page.goto("/");
  const block = page.locator('.text-flow-editor [data-sigma-doc-id="format_target"]');
  await expect(block).toBeVisible();
  await selectTextRange(page, "format_target", 6, 16);

  await page.getByRole("button", { name: /^行間:/ }).click();
  const toolbarMenu = page.getByRole("dialog", { name: "行間" });
  await expect(toolbarMenu.locator(".line-height-stepper")).toHaveCount(0);
  await toolbarMenu.getByRole("button", { name: "数値で指定" }).click();
  await expect(toolbarMenu.locator(".line-height-stepper")).toBeVisible();
  await page.keyboard.press("Escape");

  await selectTextRange(page, "format_target", 6, 16);
  const rect = await block.boundingBox();
  if (!rect) throw new Error("Cannot find selected paragraph bounds");
  await block.dispatchEvent("contextmenu", { clientX: rect.x + 60, clientY: rect.y + 12 });

  const contextMenu = page.getByRole("menu", { name: "本文操作" });
  await expect(page.getByRole("dialog", { name: "選択した文章の書式" })).toHaveCount(0);
  await expect(contextMenu).toBeVisible();
  await expect(contextMenu.getByRole("combobox", { name: "フォント" })).toHaveCount(0);
  await expect(contextMenu.getByRole("combobox", { name: "行間" })).toHaveCount(0);
  await expect.poll(() => selectedText(page)).toBe("Beta Gamma");
});

test("offers block actions from the body menu for selected text", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await installDesktopRuntimeMock(page, createDocument([
    {
      id: "format_target",
      type: "paragraph",
      children: [{ type: "text", text: "選択範囲を段組にします。" }],
    },
  ]));

  await page.goto("/");
  const block = page.locator('.text-flow-editor [data-sigma-doc-id="format_target"]');
  await expect(block).toBeVisible();
  await selectTextRange(page, "format_target", 0, 8);
  const rect = await block.boundingBox();
  if (!rect) throw new Error("Cannot find selected paragraph bounds");
  await block.dispatchEvent("contextmenu", { clientX: rect.x + 60, clientY: rect.y + 12 });

  const contextMenu = page.getByRole("menu", { name: "本文操作" });
  await expect(contextMenu).toBeVisible();
  await expect(contextMenu.getByRole("menuitem", { name: "ここを段組にする", exact: true })).toBeVisible();
  await expect(contextMenu.getByRole("menuitem", { name: "素材に追加", exact: true })).toBeVisible();
  await contextMenu.getByRole("menuitem", { name: "ここを段組にする", exact: true }).hover();
  // サブメニューはメニューの外 (body) に開く。
  const submenu = page.locator(".page-context-menu-submenu-panel");
  await expect(submenu.getByRole("menuitem", { name: "2段組", exact: true })).toBeVisible();
  await expect(submenu.getByRole("menuitem", { name: "3段組", exact: true })).toBeVisible();
  await expect(submenu.getByRole("menuitem", { name: "4段組", exact: true })).toBeVisible();

  await submenu.getByRole("menuitem", { name: "4段組", exact: true }).click();
  await expect.poll(async () => page.evaluate(() => {
    const raw = window.localStorage.getItem("sigma-studio:e2e-document");
    const document = raw ? JSON.parse(raw) as SigmaDocument : null;
    const section = document?.content.find((block) => block.type === "layoutSection");
    return section?.type === "layoutSection" ? section.layout.columnCount : null;
  })).toBe(4);
});

test("shows range actions in the body menu after a real multi-block right click", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await installDesktopRuntimeMock(page, createDocument([
    {
      id: "format_first",
      type: "paragraph",
      children: [{ type: "text", text: "最初の選択行です。" }],
    },
    {
      id: "format_second",
      type: "paragraph",
      children: [{ type: "text", text: "次の選択行です。" }],
    },
  ]));

  await page.goto("/");
  const firstBlock = page.locator('.text-flow-editor [data-sigma-doc-id="format_first"]');
  const secondBlock = page.locator('.text-flow-editor [data-sigma-doc-id="format_second"]');
  await expect(firstBlock).toBeVisible();
  await expect(secondBlock).toBeVisible();

  await selectTextAcrossBlocks(page, "format_first", "format_second");
  await expect.poll(() => selectedText(page)).toContain("最初の選択行です。");
  await expect.poll(() => selectedText(page)).toContain("次の選択行です。");
  await secondBlock.click({ button: "right", position: { x: 24, y: 10 } });

  const contextMenu = page.getByRole("menu", { name: "本文操作" });
  await expect(contextMenu).toBeVisible();
  await expect(contextMenu.getByRole("combobox", { name: "フォント" })).toHaveCount(0);
  await expect(contextMenu.getByRole("combobox", { name: "行間" })).toHaveCount(0);
  await expect(contextMenu.getByRole("menuitem", { name: "選択範囲を段組にする", exact: true })).toBeVisible();
  await expect(contextMenu.getByRole("menuitem", { name: "選択範囲を素材に追加", exact: true })).toBeVisible();
  await expect(contextMenu.getByRole("menuitem", { name: "選択範囲を削除", exact: true })).toBeVisible();

  await secondBlock.dispatchEvent("contextmenu", { clientX: 1370, clientY: 880 });
  const menuBounds = await contextMenu.boundingBox();
  if (!menuBounds) throw new Error("Cannot find body context menu bounds");
  expect(menuBounds.x + menuBounds.width).toBeLessThanOrEqual(1400);
  expect(menuBounds.y + menuBounds.height).toBeLessThanOrEqual(900);
});

test("wraps both selected paragraphs in a three-column layout section", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await installDesktopRuntimeMock(page, createDocument([
    { id: "wrap_first", type: "paragraph", children: [{ type: "text", text: "段組の先頭です。" }] },
    { id: "wrap_second", type: "paragraph", children: [{ type: "text", text: "段組の末尾です。" }] },
  ]));

  await page.goto("/");
  const secondBlock = page.locator('.text-flow-editor [data-sigma-doc-id="wrap_second"]');
  await expect(secondBlock).toBeVisible();
  await selectTextAcrossBlocks(page, "wrap_first", "wrap_second");
  await secondBlock.click({ button: "right", position: { x: 24, y: 10 } });

  const menu = page.getByRole("menu", { name: "本文操作" });
  await menu.getByRole("menuitem", { name: "選択範囲を段組にする", exact: true }).hover();
  await page.locator(".page-context-menu-submenu-panel").getByRole("menuitem", { name: "3段組", exact: true }).click();

  await expect.poll(async () => page.evaluate(() => {
    const raw = window.localStorage.getItem("sigma-studio:e2e-document");
    const document = raw ? JSON.parse(raw) as SigmaDocument : null;
    const section = document?.content.find((block) => block.type === "layoutSection");
    return section?.type === "layoutSection"
      ? { columnCount: section.layout.columnCount, children: section.children.map((child) => [child.id, child.type === "paragraph" && child.children.map((node) => node.type === "text" ? node.text : "").join("")]) }
      : null;
    // 段ごとに、始まりの段落が1つ要る。段より段落が少ないときは、空の段落が足される。
  })).toEqual({ columnCount: 3, children: [["wrap_first", "段組の先頭です。"], ["wrap_second", "段組の末尾です。"], [expect.any(String), ""]] });
});

test("deletes both paragraphs in the selected range", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await installDesktopRuntimeMock(page, createDocument([
    { id: "delete_first", type: "paragraph", children: [{ type: "text", text: "削除する先頭です。" }] },
    { id: "delete_second", type: "paragraph", children: [{ type: "text", text: "削除する末尾です。" }] },
    { id: "delete_keep", type: "paragraph", children: [{ type: "text", text: "残す段落です。" }] },
  ]));

  await page.goto("/");
  const secondBlock = page.locator('.text-flow-editor [data-sigma-doc-id="delete_second"]');
  await expect(secondBlock).toBeVisible();
  await selectTextAcrossBlocks(page, "delete_first", "delete_second");
  await secondBlock.click({ button: "right", position: { x: 24, y: 10 } });
  await page.getByRole("menu", { name: "本文操作" })
    .getByRole("menuitem", { name: "選択範囲を削除", exact: true })
    .click();

  await expect.poll(async () => page.evaluate(() => {
    const raw = window.localStorage.getItem("sigma-studio:e2e-document");
    const document = raw ? JSON.parse(raw) as SigmaDocument : null;
    return document?.content.map((block) => block.id) ?? [];
  })).toEqual(["delete_keep"]);
});

test("preserves the text selection after closing the body menu before changing line height", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await installDesktopRuntimeMock(page, createDocument([
    {
      id: "format_target",
      type: "paragraph",
      children: [{ type: "text", text: "Alpha Beta Gamma Delta" }],
    },
  ]));

  await page.goto("/");
  const block = page.locator('.text-flow-editor [data-sigma-doc-id="format_target"]');
  await expect(block).toBeVisible();
  await selectTextRange(page, "format_target", 6, 16);
  await block.click({ button: "right", position: { x: 60, y: 12 } });
  await expect(page.getByRole("menu", { name: "本文操作" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect.poll(() => selectedText(page)).toBe("Beta Gamma");

  await page.getByRole("button", { name: /^行間:/ }).click();
  await page.getByRole("dialog", { name: "行間" }).getByRole("button", { name: "2行", exact: true }).click();
  await expect.poll(() => paragraphFormatSummary(page)).toEqual({
    lineHeight: "2",
    selectedAllFontFamily: false,
  });
});

/**
 * The 太字/斜体/下線 buttons used to be rendered without an `active` prop at all, so the toolbar
 * looked identical whether or not the selection already carried the mark — you could not tell
 * bold text from plain text, and clicking the button was the only way to find out. The state now
 * rides on TEXT_FORMAT_STATE_EVENT alongside the boxed/font state that already worked.
 */
test("reflects the selected range's inline marks and colour in the toolbar", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await installDesktopRuntimeMock(page, createDocument([
    {
      id: "format_target",
      type: "paragraph",
      children: [
        { type: "text", text: "Plain " },
        { type: "text", text: "Strong", marks: ["bold"] },
        { type: "text", text: " " },
        { type: "text", text: "Slanted", marks: ["italic"] },
        { type: "text", text: " " },
        { type: "text", text: "Ruled", marks: ["underline"] },
        { type: "text", text: " " },
        { type: "text", text: "Crimson", color: "#dc2626" },
      ],
    },
  ]));

  await page.goto("/");
  await expect(page.locator('.text-flow-editor [data-sigma-doc-id="format_target"]')).toBeVisible();

  const bold = page.getByRole("button", { name: "太字", exact: true });
  const italic = page.getByRole("button", { name: "斜体", exact: true });
  const underline = page.getByRole("button", { name: "下線", exact: true });

  await selectTextRange(page, "format_target", 0, 5); // "Plain"
  await expect.poll(() => selectedText(page)).toBe("Plain");
  await expect(bold).toHaveAttribute("aria-pressed", "false");
  await expect(italic).toHaveAttribute("aria-pressed", "false");
  await expect(underline).toHaveAttribute("aria-pressed", "false");

  await selectTextRange(page, "format_target", 6, 12); // "Strong"
  await expect.poll(() => selectedText(page)).toBe("Strong");
  await expect(bold).toHaveAttribute("aria-pressed", "true");
  await expect(bold).toHaveClass(/active/);
  await expect(italic).toHaveAttribute("aria-pressed", "false");
  await expect(underline).toHaveAttribute("aria-pressed", "false");

  await selectTextRange(page, "format_target", 13, 20); // "Slanted"
  await expect.poll(() => selectedText(page)).toBe("Slanted");
  await expect(italic).toHaveAttribute("aria-pressed", "true");
  await expect(bold).toHaveAttribute("aria-pressed", "false");

  await selectTextRange(page, "format_target", 21, 26); // "Ruled"
  await expect.poll(() => selectedText(page)).toBe("Ruled");
  await expect(underline).toHaveAttribute("aria-pressed", "true");
  await expect(italic).toHaveAttribute("aria-pressed", "false");

  // The 文字色 swatch reads back the selection's colour, then falls back to the default.
  const swatchColor = () => page.locator(".toolbar-icon-color .toolbar-icon-color-stripe")
    .first()
    .evaluate((element) => window.getComputedStyle(element).backgroundColor);
  await selectTextRange(page, "format_target", 27, 34); // "Crimson"
  await expect.poll(() => selectedText(page)).toBe("Crimson");
  await expect.poll(swatchColor).toBe("rgb(220, 38, 38)");

  await selectTextRange(page, "format_target", 0, 5);
  await expect.poll(() => selectedText(page)).toBe("Plain");
  await expect.poll(swatchColor).toBe("rgb(17, 17, 17)");
});

async function placeCaret(page: Page, blockId: string, offset: number): Promise<void> {
  await selectTextRange(page, blockId, offset, offset);
}

async function savedParagraphRuns(page: Page): Promise<Array<{ bold: boolean; text: string }>> {
  return page.evaluate(() => {
    const raw = window.localStorage.getItem("sigma-studio:e2e-document");
    const saved = raw ? JSON.parse(raw) as SigmaDocument : null;
    const paragraph = saved?.content.find((block): block is ParagraphNode => (
      block.type === "paragraph" && block.id === "format_target"
    ));
    return (paragraph?.children ?? [])
      .filter((node): node is Extract<InlineNode, { type: "text" }> => node.type === "text")
      .map((node) => ({ bold: (node.marks ?? []).includes("bold"), text: node.text }));
  });
}

async function selectTextRange(page: Page, blockId: string, startOffset: number, endOffset: number): Promise<void> {
  await page.evaluate(({ targetBlockId, from, to }) => {
    const block = document.querySelector<HTMLElement>(`.text-flow-editor [data-sigma-doc-id="${targetBlockId}"]`);
    const editor = block?.closest<HTMLElement>(".text-flow-editor");
    const selection = window.getSelection();
    if (!block || !editor || !selection) {
      throw new Error(`Cannot select text in ${targetBlockId}`);
    }

    editor.focus({ preventScroll: true });
    selection.removeAllRanges();

    const textNodes: Text[] = [];
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    let current = walker.nextNode();
    while (current) {
      if (current.textContent) {
        textNodes.push(current as Text);
      }
      current = walker.nextNode();
    }

    const positionForOffset = (offset: number) => {
      let cursor = 0;
      for (const node of textNodes) {
        const length = node.textContent?.length ?? 0;
        if (length === 0) {
          continue;
        }
        if (offset >= cursor && offset <= cursor + length) {
          return { node, offset: offset - cursor };
        }
        cursor += length;
      }
      throw new Error(`Offset ${offset} is outside ${targetBlockId}`);
    };

    const start = positionForOffset(from);
    const end = positionForOffset(to);
    const range = document.createRange();
    range.setStart(start.node, start.offset);
    range.setEnd(end.node, end.offset);
    selection.addRange(range);
    document.dispatchEvent(new Event("selectionchange", { bubbles: true }));
  }, { targetBlockId: blockId, from: startOffset, to: endOffset });
}

async function selectTextAcrossBlocks(page: Page, startBlockId: string, endBlockId: string): Promise<void> {
  await page.evaluate(({ firstId, lastId }) => {
    const firstBlock = document.querySelector<HTMLElement>(`.text-flow-editor [data-sigma-doc-id="${firstId}"]`);
    const lastBlock = document.querySelector<HTMLElement>(`.text-flow-editor [data-sigma-doc-id="${lastId}"]`);
    const editor = firstBlock?.closest<HTMLElement>(".text-flow-editor");
    const selection = window.getSelection();
    if (!firstBlock || !lastBlock || !editor || !selection) {
      throw new Error("Cannot select text across blocks");
    }

    const firstText = document.createTreeWalker(firstBlock, NodeFilter.SHOW_TEXT).nextNode();
    const lastWalker = document.createTreeWalker(lastBlock, NodeFilter.SHOW_TEXT);
    let lastText = lastWalker.nextNode();
    while (lastText) {
      const next = lastWalker.nextNode();
      if (!next) break;
      lastText = next;
    }
    if (!(firstText instanceof Text) || !(lastText instanceof Text)) {
      throw new Error("Cannot find selectable text across blocks");
    }

    editor.focus({ preventScroll: true });
    selection.removeAllRanges();
    const range = document.createRange();
    range.setStart(firstText, 0);
    range.setEnd(lastText, lastText.textContent?.length ?? 0);
    selection.addRange(range);
    document.dispatchEvent(new Event("selectionchange", { bubbles: true }));
  }, { firstId: startBlockId, lastId: endBlockId });
}

async function selectedText(page: Page): Promise<string> {
  return page.evaluate(() => window.getSelection()?.toString() ?? "");
}

async function textRangeStyleSummary(page: Page): Promise<{
  prefixStyled: boolean;
  selectedAllFontFamily: boolean;
  selectedAllStyled: boolean;
  suffixStyled: boolean;
}> {
  return page.evaluate((fontFamily) => {
    const raw = window.localStorage.getItem("sigma-studio:e2e-document");
    if (!raw) {
      return {
        prefixStyled: false,
        selectedAllFontFamily: false,
        selectedAllStyled: false,
        suffixStyled: false,
      };
    }

    const document = JSON.parse(raw) as SigmaDocument;
    const paragraph = document.content.find((block): block is ParagraphNode => block.type === "paragraph" && block.id === "format_target");
    const chunks: Array<{ end: number; node: Extract<InlineNode, { type: "text" }>; start: number }> = [];
    let offset = 0;
    for (const node of paragraph?.children ?? []) {
      if (node.type !== "text") {
        continue;
      }
      const start = offset;
      const end = start + node.text.length;
      chunks.push({ end, node, start });
      offset = end;
    }

    const selectedChunks = chunks.filter((chunk) => chunk.start < 16 && chunk.end > 6);
    const prefixChunks = chunks.filter((chunk) => chunk.end <= 6);
    const suffixChunks = chunks.filter((chunk) => chunk.start >= 16);
    const hasFontStyle = (node: Extract<InlineNode, { type: "text" }>) => node.fontSize === 15 || node.fontFamily === fontFamily;

    return {
      prefixStyled: prefixChunks.some((chunk) => hasFontStyle(chunk.node)),
      selectedAllFontFamily: selectedChunks.length > 0 && selectedChunks.every((chunk) => chunk.node.fontFamily === fontFamily),
      selectedAllStyled: selectedChunks.length > 0 && selectedChunks.every((chunk) => chunk.node.fontSize === 15),
      suffixStyled: suffixChunks.some((chunk) => hasFontStyle(chunk.node)),
    };
  }, MINCHO_FONT_VALUE);
}

async function paragraphFormatSummary(page: Page): Promise<{
  lineHeight: string | null;
  selectedAllFontFamily: boolean;
}> {
  return page.evaluate((fontFamily) => {
    const raw = window.localStorage.getItem("sigma-studio:e2e-document");
    const document = raw ? JSON.parse(raw) as SigmaDocument : null;
    const paragraph = document?.content.find((block): block is ParagraphNode => (
      block.type === "paragraph" && block.id === "format_target"
    ));
    const selectedTextNodes = (paragraph?.children ?? []).filter((node) => (
      node.type === "text" && /Beta|Gamma/u.test(node.text)
    ));
    return {
      lineHeight: paragraph?.lineHeight ?? null,
      selectedAllFontFamily: selectedTextNodes.length > 0 && selectedTextNodes.every((node) => (
        node.type === "text" && node.fontFamily === fontFamily
      )),
    };
  }, MINCHO_FONT_VALUE);
}

function createDocument(content: SigmaBlock[]): SigmaDocument {
  return {
    version: "2.0",
    docId: "text_format_selection_e2e_doc",
    metadata: { title: "文字選択書式 E2E" },
    content,
    outputProfiles: {
      answerBook: {},
      student: {},
      teacher: {},
    },
  };
}

/**
 * ツールバーのフォント表示は「その位置で実際に描かれる書体」でなければならない。
 *
 * 直していたのは、選択が空のときに「ユーザーが最後にドロップダウンで選んだ書体 (設定値)」へ
 * フォールバックしていたこと。設定値と実際に描かれる書体は、ユーザーが手で指定していない位置に
 * キャレットが移った瞬間に別物になる。
 */
const TOOLBAR_FONT = 'button[aria-label^="フォント:"] .toolbar-font-select-label';

async function toolbarFontLabel(page: Page): Promise<string> {
  return (await page.locator(TOOLBAR_FONT).first().textContent())?.trim() ?? "";
}

function mixedFontDocument(): SigmaDocument {
  return createDocument([
    {
      id: "font_display_target",
      type: "paragraph",
      children: [
        { type: "text", text: "みんちょう", fontFamily: MINCHO_FONT_VALUE },
        { type: "text", text: "きほん" },
      ],
    },
    {
      id: "font_display_plain",
      type: "paragraph",
      children: [{ type: "text", text: "指定なしの段落" }],
    },
  ]);
}

async function pickMinchoForSelection(page: Page): Promise<void> {
  await page.getByRole("button", { name: /^フォント:/ }).click();
  await page.getByRole("searchbox", { name: "フォントを検索" }).fill("Hiragino Mincho");
  await page.getByRole("menuitemradio", { name: "Hiragino Mincho ProN", exact: true }).click();
  await expect.poll(() => toolbarFontLabel(page)).toBe("Hiragino Mincho ProN");
}

test("shows the font actually drawn at the caret, not the last one picked", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await installDesktopRuntimeMock(page, mixedFontDocument());
  await page.goto("/");
  await expect(page.locator('.text-flow-editor [data-sigma-doc-id="font_display_target"]')).toBeVisible();

  await placeCaret(page, "font_display_plain", 3);
  const documentFontLabel = await toolbarFontLabel(page);
  expect(documentFontLabel).not.toBe("");

  // 一度ドロップダウンから明朝を選ぶ。ここで「最後に選んだ書体」の設定値が既定と食い違う。
  await selectTextRange(page, "font_display_plain", 0, 6);
  await pickMinchoForSelection(page);

  // 明朝のランの中では明朝
  await placeCaret(page, "font_display_target", 2);
  await expect.poll(() => toolbarFontLabel(page)).toBe("Hiragino Mincho ProN");

  // 同じ段落の未指定ラン: 設定値ではなく、その位置で実際に描かれる書体 (文書既定) に戻る
  await placeCaret(page, "font_display_target", 7);
  await expect.poll(() => toolbarFontLabel(page)).toBe(documentFontLabel);
});

test("blanks the toolbar font for a selection that spans two fonts", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await installDesktopRuntimeMock(page, mixedFontDocument());
  await page.goto("/");
  await expect(page.locator('.text-flow-editor [data-sigma-doc-id="font_display_target"]')).toBeVisible();

  await selectTextRange(page, "font_display_target", 0, 5);
  await expect.poll(() => toolbarFontLabel(page)).toBe("Hiragino Mincho ProN");

  // 明朝ランと未指定ランをまたぐ
  await selectTextRange(page, "font_display_target", 0, 8);
  await expect.poll(() => toolbarFontLabel(page)).toBe("");

  // 単一フォントの範囲に戻せば名前が戻る
  await selectTextRange(page, "font_display_target", 1, 4);
  await expect.poll(() => toolbarFontLabel(page)).toBe("Hiragino Mincho ProN");
});

/**
 * 境界そのもの。ProseMirror はキャレットが 2 つのランの継ぎ目にあるとき左のランのマークを継ぐので、
 * 表示も左のランの書体になる ——「表示中の書体で次の文字が入る」を成立させるための挙動。
 */
test("resolves the caret at a font boundary the way the next keystroke will", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await installDesktopRuntimeMock(page, mixedFontDocument());
  await page.goto("/");
  await expect(page.locator('.text-flow-editor [data-sigma-doc-id="font_display_target"]')).toBeVisible();

  // 先にドロップダウンで書体を選び、設定値と実際の描画を食い違わせておく。
  await selectTextRange(page, "font_display_plain", 0, 6);
  await pickMinchoForSelection(page);

  // 明朝ランの内側
  await placeCaret(page, "font_display_target", 4);
  await expect.poll(() => toolbarFontLabel(page)).toBe("Hiragino Mincho ProN");

  // 継ぎ目ちょうど: 左 (明朝) を継ぐ
  await placeCaret(page, "font_display_target", 5);
  await expect.poll(() => toolbarFontLabel(page)).toBe("Hiragino Mincho ProN");

  // 未指定ランの内側では文書既定へ戻る
  await placeCaret(page, "font_display_target", 6);
  await expect.poll(() => toolbarFontLabel(page)).not.toBe("Hiragino Mincho ProN");

  // 段落の末尾
  await placeCaret(page, "font_display_target", 8);
  await expect.poll(() => toolbarFontLabel(page)).not.toBe("Hiragino Mincho ProN");
});

test("keeps the toolbar font correct through a font change and undo", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await installDesktopRuntimeMock(page, mixedFontDocument());
  await page.goto("/");
  await expect(page.locator('.text-flow-editor [data-sigma-doc-id="font_display_plain"]')).toBeVisible();

  await selectTextRange(page, "font_display_plain", 0, 6);
  const documentFontLabel = await toolbarFontLabel(page);

  await page.getByRole("button", { name: /^フォント:/ }).click();
  await page.getByRole("searchbox", { name: "フォントを検索" }).fill("Hiragino Mincho");
  await page.getByRole("menuitemradio", { name: "Hiragino Mincho ProN", exact: true }).click();
  await expect.poll(() => toolbarFontLabel(page)).toBe("Hiragino Mincho ProN");

  await page.keyboard.press("ControlOrMeta+Z");
  await expect.poll(() => toolbarFontLabel(page)).toBe(documentFontLabel);
});

// Real press → move → release exercises Chromium's common-ancestor click. DOM Range
// setup bypasses that click and cannot catch this regression.
for (const releaseAt of ["right margin", "below last line", "problem margin"] as const) {
  test(`keeps text formatting enabled after a body drag ends in the ${releaseAt}`, async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    const paragraph: ParagraphNode = {
      type: "paragraph", id: "drag_format_body",
      children: [{ type: "text", text: "本文を途中からドラッグして、編集面の外で離しても書式を変更できます。" }],
    };
    const source = ensurePageLayout(createDocument(releaseAt === "problem margin" ? [{
      type: "problem", id: "drag_problem", tags: [], lead: [], prompt: [paragraph], hints: [], solution: [],
      frame: { enabled: true, styleId: "fancybox" },
    }] : [paragraph]));
    await installDesktopRuntimeMock(page, source);
    await page.goto("/");
    await expect(page.locator(".startup-splash")).toBeHidden();
    const block = page.locator('.text-flow-editor [data-sigma-doc-id="drag_format_body"]').first();
    await expect(block).toBeVisible();
    await block.scrollIntoViewIfNeeded();
    const points = await block.evaluate((element, releaseAt) => {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      const text = walker.nextNode();
      if (!text) throw new Error("Missing drag text");
      const range = document.createRange();
      range.setStart(text, 5);
      range.setEnd(text, 6);
      const glyph = range.getBoundingClientRect();
      const shell = element.closest(".text-flow-shell")!.getBoundingClientRect();
      const start = { x: glyph.left + glyph.width / 2, y: glyph.top + glyph.height / 2 };
      let end = releaseAt === "below last line"
        ? { x: start.x + 20, y: shell.bottom + 24 }
        : { x: shell.right + 24, y: start.y };
      if (releaseAt === "problem margin") {
        const area = element.closest("[data-problem-area]");
        if (!area) throw new Error("Missing problem area for drag release");
        const bounds = area.getBoundingClientRect();
        const marker = area.querySelector(".problem-number-marker")?.getBoundingClientRect();
        // The number marker may be inside the text shell. Hit-test actual margins.
        const candidates = [
          { x: bounds.right - 3, y: start.y },
          { x: bounds.left + 3, y: start.y },
          { x: bounds.right - 3, y: bounds.bottom - 3 },
          { x: bounds.left + 3, y: bounds.bottom - 3 },
          { x: start.x + 40, y: bounds.bottom - 3 },
          { x: bounds.right - 3, y: bounds.top + 3 },
          { x: bounds.left + 3, y: bounds.top + 3 },
          { x: start.x + 40, y: bounds.top + 3 },
          ...(marker ? [
            { x: marker.left - 3, y: marker.top + marker.height / 2 },
            { x: marker.right + 3, y: marker.top + marker.height / 2 },
          ] : []),
        ];
        const margin = candidates.find(({ x, y }) => {
          // A vertical drag in a one-line paragraph can resolve to the starting column.
          if (Math.abs(x - start.x) < 20) return false;
          if (x <= bounds.left || x >= bounds.right || y <= bounds.top || y >= bounds.bottom) return false;
          const hit = document.elementFromPoint(x, y);
          return hit?.closest("[data-problem-area]") === area && !hit.closest(".text-flow-shell");
        });
        if (!margin) throw new Error("No drag release point inside the problem area and outside the text editor");
        end = margin;
      }
      if (document.elementFromPoint(end.x, end.y)?.closest(".text-flow-shell")) {
        throw new Error("Regression test must release outside the text editor");
      }
      if (releaseAt === "problem margin" && !document.elementFromPoint(end.x, end.y)?.closest("[data-problem-area]")) {
        throw new Error("Regression test must release inside the problem margin");
      }
      return { start, end };
    }, releaseAt);
    await page.mouse.move(points.start.x, points.start.y);
    await page.mouse.down();
    await page.mouse.move(points.end.x, points.end.y, { steps: 12 });
    await page.mouse.up();

    // 右の余白で離したら、押した所から行の終わりまで。枠の余白でも、上の行へは伸びない。
    expect(await selectedText(page), "Drag precondition: releasing in the margin must select body text")
      .toMatch(releaseAt === "below last line" ? /./ : /^か?らドラッグして、編集面の外で離しても書式を変更できます。$/);
    const sizeInput = page.getByRole("textbox", { name: "フォントサイズ", exact: true });
    await expect(sizeInput).toBeEnabled();
    await expect(sizeInput).toHaveValue(/^[0-9]+(?:\.[0-9]+)?$/);
    await expect(page.locator(QUICK_TOOLBAR).getByRole("button", { name: "太字", exact: true })).toBeEnabled();
    const selectionSize = page.locator(".selection-toolbar-size-value");
    await expect(selectionSize).toBeVisible();
    await expect(selectionSize).toHaveText(/^[0-9]+(?:\.[0-9]+)?$/);
    await expect(selectionSize).toBeEnabled();
    const selectionBar = page.locator(".selection-action-popover");
    await expect(selectionBar.getByRole("button", { name: "フォントサイズを小さく", exact: true })).toBeEnabled();

    // A subsequent plain margin click must still clear/select the container normally.
    // The selection card opens below the selected text, so the release point may be under it;
    // click the same column just below the card instead.
    const card = (await selectionBar.boundingBox())!;
    const coversEnd = points.end.x >= card.x && points.end.x <= card.x + card.width
      && points.end.y >= card.y && points.end.y <= card.y + card.height;
    await page.mouse.click(points.end.x, coversEnd ? card.y + card.height + 16 : points.end.y);
    await expect(sizeInput).toBeDisabled();
  });
}
