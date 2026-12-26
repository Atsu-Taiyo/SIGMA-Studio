import { expect, test, type Locator } from "@playwright/test";
import { atRest, button, glyph, line, pencil, stylusTap, text, writeAt } from "./notebook";
import { alice, ask, askChosen, DOT, lassoLines, open, PRO, sent } from "./ask-page";
import { island, select, selected } from "./writing-aids";

const shots = process.env.SIGMA_ASK_SHOTS;
for (const [orientation, viewport] of [["landscape", { width: 1194, height: 834 }], ["portrait", { width: 834, height: 1194 }]] as const) {
  test(`the buttons which ask SIGMA AI are true circles (${orientation})`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await open(page);
    /** The face of a button: what it paints is as wide as it is high, and round. */
    const face = (at: Locator) => at.evaluate(el => {
      const { width, height } = el.getBoundingClientRect(), style = getComputedStyle(el), inside = style.backgroundClip === "content-box" ? 2 * parseFloat(style.paddingLeft) : 0;
      return { press: [width, height], painted: [width - inside, height - inside].map(Math.round), round: parseFloat(style.borderRadius) >= width / 2, color: style.backgroundColor };
    });
    await lassoLines(page);
    const row = page.locator(".notebook-actions").getByRole("button");
    expect(await face(row.first())).toEqual({ press: [44, 44], painted: [40, 40], round: true, color: "rgb(17, 17, 17)" });
    const panel = await askChosen(page);
    await panel.getByRole("textbox").fill("この式は？");
    expect(await face(panel.getByRole("button", { name: "送信" }))).toEqual({ press: [44, 44], painted: [44, 44], round: true, color: "rgb(17, 17, 17)" });
    // Everything in the panel can be pressed with a finger, and no button with a picture alone is an ellipse.
    const small = await panel.getByRole("button").evaluateAll(all => all.map(el => ({ name: el.getAttribute("aria-label") ?? el.textContent, box: el.getBoundingClientRect(), alone: el.getAttribute("data-icon-only") === "true" }))
      .filter(({ box, alone }) => box.height < 44 || box.width < 44 || alone && box.width !== box.height).map(({ name, box }) => `${name} ${box.width}×${box.height}`));
    expect(small).toEqual([]);
    if (shots) await page.screenshot({ path: `${shots}/${orientation}-0-circles.png` });
  });

  test(`asks SIGMA AI beside the page (${orientation}), and pastes the answer as text and math`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await open(page);
    const panel = await ask(page);
    await expect(panel).toBeVisible();
    const box = (await panel.boundingBox())!;
    if (orientation === "landscape") {
      expect(box.x).toBeGreaterThan(viewport.width / 2);
      expect(box.height).toBeGreaterThan(viewport.height * .8);
    } else {
      expect(box.y).toBeGreaterThan(viewport.height / 3);
      expect(box.width).toBeGreaterThan(viewport.width * .9);
    }
    // The selected area stays in view, above or beside the panel.
    const selection = 480; // the foot of the lasso drawn by `ask`, on the screen
    expect(orientation === "landscape" ? box.x > 390 : box.y > selection).toBe(true);
    await expect(panel.getByText("選んだ範囲の画像と質問を SIGMA AI に送ります。")).toBeVisible();
    if (shots) await page.screenshot({ path: `${shots}/${orientation}-1-open.png` });

    // The pencil presses what is in the panel, and leaves no ink and no new selection on the paper.
    const ink = page.locator(".editor-canvas [data-ink-brush]"), written = await ink.count();
    expect(written).toBeGreaterThan(0);
    await stylusTap(page, panel.getByRole("button", { name: "解き方を教えて" }));
    await expect(panel.getByRole("button", { name: "生成を中止" })).toBeVisible();
    expect(await ink.count()).toBe(written);
    await expect(panel.locator(".tablet-ask-answer[aria-busy=true]")).toContainText("この式は");
    if (shots) await page.screenshot({ path: `${shots}/${orientation}-2-answering.png` });
    await expect(panel.locator(".tablet-ask-answer[aria-busy=false]")).toContainText("答え");
    await expect(panel.locator(".tablet-ask-answer .ML__latex").first()).toBeAttached();
    const [question] = await sent(page, "method", "aiAsk");
    expect(question).toMatchObject({ actorId: alice, selection: "selection-1", turns: [{ role: "user", text: "解き方を教えて" }] });
    expect(JSON.stringify(question)).not.toMatch(/data:image|Bearer|deepseek/);
    if (shots) await page.screenshot({ path: `${shots}/${orientation}-3-answer.png` });

    const more = panel.getByRole("textbox", { name: "続けて質問する…" });
    await more.fill("なぜ因数分解するの？");
    // The Enter which ends a conversion comes after it here, with the code of a key which the input method took. Only the next one sends.
    await more.dispatchEvent("keydown", { key: "Enter", keyCode: 229, bubbles: true, cancelable: true });
    await expect(more).toHaveValue("なぜ因数分解するの？");
    expect(await sent(page, "method", "aiAsk")).toHaveLength(1);
    await more.press("Enter");
    await expect(panel.locator(".tablet-ask-answer[aria-busy=false]")).toHaveCount(2);
    expect((await sent(page, "method", "aiAsk"))[1].turns).toHaveLength(3);

    await panel.getByRole("button", { name: "ノートに貼る" }).first().click();
    await expect(panel.getByRole("button", { name: "ノートに貼りました" })).toBeVisible();
    // One text box of editable text with math, under the selection. The body is left as it was.
    const pasted = page.locator(".editor-canvas .page-canvas [data-overlay-shape-id]", { hasText: "因数分解します" });
    await expect(pasted).toHaveCount(1);
    await expect(pasted).toBeVisible();
    expect((await pasted.boundingBox())!.y).toBeGreaterThan(selection);
    expect((await pasted.boundingBox())!.y).toBeLessThan(selection + 80);
    await expect(pasted.filter({ hasText: "答え" }).locator(".ML__latex").first()).toBeAttached();
    await expect(page.locator(".page-flow .ProseMirror p", { hasText: "因数分解します" })).toHaveCount(0);

    await stylusTap(page, panel.getByRole("button", { name: "閉じる" }));
    await expect(panel).toBeHidden();
    expect((await sent(page, "action", "questionAction")).at(-1)).toMatchObject({ operation: "close", id: "selection-1" });
  });
}

test("in portrait, the button that puts the part into the note is in sight once the part is made", async ({ page }) => {
  await page.setViewportSize({ width: 834, height: 1194 });
  await open(page, PRO, { tool: "graph" });
  const panel = await ask(page);
  await panel.getByRole("button", { name: "解き方を教えて" }).click();
  const insert = panel.getByRole("button", { name: "ノートに入れる" });
  await expect(insert).toBeVisible();
  await expect.poll(() => insert.evaluate(el => {
    const box = el.getBoundingClientRect(), body = el.closest(".tablet-ask-body")!.getBoundingClientRect();
    return box.top >= body.top && box.bottom <= body.bottom + 1;
  })).toBe(true);
});

test("above the keyboard of the screen the field stays whole in the low panel, with one line and with many", async ({ page }) => {
  await page.setViewportSize({ width: 1194, height: 834 });
  await open(page);
  const panel = await ask(page), field = panel.getByRole("textbox");
  await field.click();
  // The app makes the page as high as the keyboard leaves it (`App.swift`).
  await page.setViewportSize({ width: 1194, height: 375 });
  const whole = () => field.evaluate(el => {
    const [frame, panel, head] = [el.parentElement!, el.closest(".tablet-ask")!, el.closest(".tablet-ask")!.querySelector("header")!].map(part => part.getBoundingClientRect());
    return [frame.top >= head.bottom, frame.bottom < panel.bottom];
  });
  await expect.poll(whole).toEqual([true, true]);
  for (let line = 1; line <= 7; line++) {
    await field.pressSequentially(`${line} 行目`);
    await field.press("Shift+Enter");
    expect(await whole()).toEqual([true, true]);
  }
  await expect(field).toBeFocused();
});

test("on ruled paper too, the answer is one box, and one undo takes it away", async ({ page }) => {
  await page.setViewportSize({ width: 1194, height: 834 });
  await open(page, PRO, { ruled: true });
  const body = await page.locator(".page-flow .ProseMirror > *").count();
  const panel = await ask(page);
  await panel.getByRole("button", { name: "解き方を教えて" }).click();
  await panel.getByRole("button", { name: "ノートに貼る" }).click();
  const pasted = page.locator(".editor-canvas .page-canvas [data-overlay-shape-id]", { hasText: "因数分解します" });
  await expect(pasted).toHaveCount(1);
  await expect(pasted.locator(".ML__latex").first()).toBeAttached();
  expect(await page.locator(".page-flow .ProseMirror > *").count()).toBe(body);
  if (shots) await page.screenshot({ path: `${shots}/ruled.png` });
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("sigma-undo")));
  await expect(pasted).toHaveCount(0);
  expect(await page.locator(".page-flow .ProseMirror > *").count()).toBe(body);
});

test("offers the requests that fit what was written, and puts a graph near it, where nothing is written", async ({ page }) => {
  await page.setViewportSize({ width: 1194, height: 834 });
  await open(page, PRO, { tool: "graph" });
  const panel = await ask(page);
  // The text is read on the device after the panel has opened.
  await expect(panel.locator(".tablet-ask-prompts button").first()).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("sigma-question-text", { detail: { id: "selection-1", text: "y=x²-2x" } })));
  const chips = panel.locator(".tablet-ask-prompts button");
  await expect(chips).toHaveText(["解き方を教えて", "グラフにする", "きれいな数式にする", "ヒントだけほしい"]);
  await panel.getByRole("button", { name: "グラフにする" }).click();
  const part = panel.getByRole("figure", { name: "ノートに入れるもの" });
  await expect(part).toBeVisible();
  // What was read, typeset as the answer is: no program expression such as x^2-2*x.
  await expect(part.locator(".tablet-ask-part-reading .ML__latex")).toHaveCount(2);
  await expect(part.locator("figcaption")).not.toContainText("*");
  await expect(part.locator("figcaption")).not.toContainText("^");
  await expect(part.getByRole("img", { name: "ノートに入れるものの見本" })).toBeVisible();
  const [question] = await sent(page, "method", "aiAsk");
  expect((question.tools as { function: { name: string } }[]).map(tool => tool.function.name)).toEqual(["insert_content", "insert_shape", "insert_table", "insert_graph"]);
  expect(String(question.system)).toContain("推測して作らず");
  // Nothing is in the note until the button is pressed.
  await expect(page.locator(".editor-canvas [data-overlay-shape-id^='ai_']")).toHaveCount(0);
  if (shots) await page.screenshot({ path: `${shots}/graph-1-preview.png` });
  // The strokes written by `ask`: the only figures on the paper so far.
  const strokes = await page.locator(".editor-canvas [data-overlay-shape-id]").evaluateAll(els => els.map(el => el.getBoundingClientRect().toJSON()));
  expect(strokes).toHaveLength(2);
  await part.getByRole("button", { name: "ノートに入れる" }).click();
  await expect(part.getByRole("button", { name: "ノートに入れました" })).toBeDisabled();
  const graph = page.locator(".editor-canvas [data-overlay-shape-id^='ai_graph']");
  await expect(graph).toHaveCount(1);
  const box = (await graph.boundingBox())!;
  // Near the selection (its foot is at 480 on the screen), and on none of the strokes.
  expect(box.y).toBeGreaterThan(470);
  expect(box.y).toBeLessThan(700);
  for (const stroke of strokes) expect(box.x < stroke.right && stroke.left < box.x + box.width && box.y < stroke.bottom && stroke.top < box.y + box.height).toBe(false);
  if (shots) await page.screenshot({ path: `${shots}/graph-2-inserted.png` });
  // As a textbook draws it: O, the top (1, -1), and the intercept 2, beside the curve.
  const words = () => page.locator(".editor-canvas [data-overlay-shape-id^='ai_'] .ML__latex").evaluateAll(els => els.map(el => el.textContent!.replace(/\s|\u200b/g, "")));
  await expect.poll(words).toEqual(expect.arrayContaining(["O", "2", "(1,−1)"]));
  // A follow-up tells SIGMA AI that it was added.
  await panel.getByRole("textbox", { name: "続けて質問する…" }).fill("頂点は？");
  await panel.getByRole("button", { name: "送信" }).click();
  await expect.poll(async () => (await sent(page, "method", "aiAsk")).length).toBe(2);
  const turns = (await sent(page, "method", "aiAsk"))[1].turns as { calls?: unknown[]; results?: { text: string }[] }[];
  expect(turns[1]).toMatchObject({ calls: [{ id: "call_1", name: "insert_graph" }], results: [{ id: "call_1", text: "Added to the note by the person." }] });
  // One undo takes it away; redo brings it back.
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("sigma-undo")));
  await expect(graph).toHaveCount(0);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("sigma-redo")));
  await expect(graph).toHaveCount(1);
  // It is a figure of the note like any other: with the text tool, it can be moved.
  await panel.getByRole("button", { name: "閉じる" }).click();
  await button(page, "テキスト・数式").click();
  // Held on the plot, away from the names written on it (O, the top, the intercept), which are parts of their own.
  const start = { x: box.x + box.width * .3, y: box.y + box.height * .25 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 60, start.y + 40, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => {
    const moved = (await page.locator(".editor-canvas .overlay-shape-graph2dShape").last().boundingBox())!;
    return [moved.x - box.x, moved.y - box.y];
  }).toEqual([expect.closeTo(60, -1), expect.closeTo(40, -1)]);
});

for (const tool of ["figure", "table", "formula"] as const) test(`makes a ${tool} as an editable part, shown before it is added`, async ({ page }) => {
  await page.setViewportSize({ width: 1194, height: 834 });
  await open(page, PRO, { tool });
  const panel = await ask(page);
  await panel.getByRole("button", { name: "解き方を教えて" }).click();
  const part = panel.getByRole("figure", { name: "ノートに入れるもの" });
  await expect(part.getByRole("button", { name: "ノートに入れる" })).toBeVisible();
  const before = await page.locator(".page-flow .ProseMirror > *").count();
  if (shots) await page.screenshot({ path: `${shots}/${tool}-1-preview.png` });
  await part.getByRole("button", { name: "ノートに入れる" }).click();
  if (tool === "formula") {
    // Text and math go into a box; the body is left as it was.
    await expect(page.locator(".editor-canvas .page-canvas [data-overlay-shape-id] .ML__latex").first()).toBeAttached();
    expect(await page.locator(".page-flow .ProseMirror > *").count()).toBe(before);
  } else {
    await expect(page.locator(`.editor-canvas [data-overlay-shape-id^='${tool === "table" ? "ai_table" : "ai_shape"}']`).first()).toBeVisible();
  }
  // What was there is still there.
  await expect(page.locator(".ProseMirror p", { hasText: "二次方程式を解く。" })).toBeVisible();
  if (shots) await page.screenshot({ path: `${shots}/${tool}-2-inserted.png` });
  if (tool === "figure") {
    // The names, the lengths and the right angle of the problem are on the figure, each a part of its own.
    await expect(part.locator(".tablet-ask-part-reading")).toHaveCount(3);
    const words = () => page.locator(".editor-canvas [data-overlay-shape-id^='ai_'] .ML__latex").evaluateAll(els => els.map(el => el.textContent!.replace(/\s|\u200b/g, "")));
    await expect.poll(words).toEqual(expect.arrayContaining(["A", "B", "C", "3cm", "4cm"]));
    expect(await page.locator(".editor-canvas [data-overlay-shape-id^='ai_']").count()).toBeGreaterThanOrEqual(7);
  }
  if (tool === "table") {
    // Each formula lies inside its cell, with room on both sides: `f'(x)` is not cut at the label column's edge.
    const room = await page.evaluate(() => [...document.querySelectorAll(".editor-canvas [data-overlay-shape-id^='ai_table'] td .ML__latex")].map(el => {
      const r = el.getBoundingClientRect(), c = el.closest("td")!.getBoundingClientRect();
      return Math.min(r.left - c.left, c.right - r.right);
    }));
    expect(room.length).toBeGreaterThanOrEqual(8);
    expect(Math.min(...room)).toBeGreaterThan(4);
  }
});

test("asks about the letters which are selected in the text, from the card beside them", async ({ page }) => {
  await open(page);
  await button(page, "テキスト・数式").tap();
  const { x, y, width, height } = await glyph(page, "二次方程式を", 5);
  await writeAt(page, x + width, y + height / 2);
  await select(page, 3);
  expect(await selected(page)).toBe("程式を");
  // The card gets its last row, and goes to its place with it, a moment later. To press what still moves, Playwright scrolls the paper.
  await expect(island(page).getByRole("button", { name: "SIGMA AI に質問" })).toBeVisible();
  await atRest(page, () => island(page).boundingBox());
  const letters = await page.evaluate(() => getSelection()!.getRangeAt(0).getBoundingClientRect().toJSON() as DOMRect);
  // While the app takes the picture the keyboard stays, so that the paper does not move, but not the color of the iPad over the letters.
  const meanwhile = page.waitForFunction(() => {
    const text = document.activeElement as HTMLElement;
    return document.documentElement.hasAttribute("data-notebook-picture") && getSelection()!.isCollapsed && [text.isContentEditable, getComputedStyle(text).caretColor];
  });
  const panel = await askChosen(page);
  await expect(panel).toBeVisible();
  expect(await (await meanwhile).jsonValue()).toEqual([true, "rgba(0, 0, 0, 0)"]);
  // The picture is of them, with a little of the paper around.
  const [{ rect }] = await sent(page, "action", "question") as unknown as { rect: DOMRect }[];
  for (const [part, whole] of [[letters.x - rect.x, 0], [letters.y - rect.y, 0], [rect.width - letters.width, 0], [rect.height - letters.height, 0]]) {
    expect(part).toBeGreaterThan(whole);
    expect(part).toBeLessThan(16);
  }
  // Nothing is written any more: the keyboard goes, and the card with it.
  await expect(island(page)).toHaveCount(0);
  expect(await selected(page)).toBeNull();
});

test("shows the selection's picture, but not a dot", async ({ page }) => {
  await open(page);
  const panel = await ask(page);
  const picture = panel.getByRole("img", { name: "選んだ範囲" });
  await expect(picture).toBeVisible();
  expect((await picture.boundingBox())!.height).toBeGreaterThanOrEqual(48);
});

test("leaves out the picture of a lasso that is only a dot", async ({ page }) => {
  await open(page);
  const dotted = await ask(page, DOT);
  await expect(dotted.getByText("選んだ範囲の画像と質問を SIGMA AI に送ります。")).toBeVisible();
  await expect(dotted.getByRole("img", { name: "選んだ範囲" })).toHaveCount(0);
});

test("says why SIGMA AI cannot answer, and keeps the other ways", async ({ page }) => {
  await open(page, { plan: "free", included: false, weekly: null });
  const panel = await ask(page);
  await expect(panel.getByText("SIGMA AI は Pro で使えます")).toBeVisible();
  await expect(panel.getByRole("textbox")).toHaveCount(0);
  await expect(page.getByText(/購入|アップグレード|https?:/)).toHaveCount(0);
  await panel.getByRole("button", { name: "そのほかの方法" }).click();
  await page.getByRole("menuitem", { name: "ほかのAIアプリに渡す" }).click();
  expect((await sent(page, "action", "questionAction")).at(-1)).toMatchObject({ operation: "share", id: "selection-1" });
  if (shots) await page.screenshot({ path: `${shots}/pro-required.png` });
});
