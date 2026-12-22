import { expect, test } from "@playwright/test";
import { button, line, pencil, stylusTap, text } from "./notebook";
import { alice, ask, DOT, open, PRO, sent } from "./ask-page";

const shots = process.env.SIGMA_ASK_SHOTS;
for (const [orientation, viewport] of [["landscape", { width: 1194, height: 834 }], ["portrait", { width: 834, height: 1194 }]] as const) {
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
    await expect(panel.getByText("囲んだ範囲の画像と質問を SIGMA AI に送ります。")).toBeVisible();
    if (shots) await page.screenshot({ path: `${shots}/${orientation}-1-open.png` });

    // The pencil presses what is in the panel, and leaves no ink and no new selection on the paper.
    const ink = page.locator(".editor-canvas [data-ink-brush]"), written = await ink.count();
    expect(written).toBeGreaterThan(0);
    await stylusTap(page, panel.getByRole("button", { name: "解き方を教えて" }));
    await expect(panel.getByRole("button", { name: "止める" })).toBeVisible();
    expect(await ink.count()).toBe(written);
    await expect(panel.locator(".tablet-ask-answer[aria-busy=true]")).toContainText("この式は");
    if (shots) await page.screenshot({ path: `${shots}/${orientation}-2-answering.png` });
    await expect(panel.locator(".tablet-ask-answer[aria-busy=false]")).toContainText("答え");
    await expect(panel.locator(".tablet-ask-answer .ML__latex").first()).toBeAttached();
    const [question] = await sent(page, "method", "aiAsk");
    expect(question).toMatchObject({ actorId: alice, selection: "selection-1", turns: [{ role: "user", text: "解き方を教えて" }] });
    expect(JSON.stringify(question)).not.toMatch(/data:image|Bearer|deepseek/);
    if (shots) await page.screenshot({ path: `${shots}/${orientation}-3-answer.png` });

    await panel.getByRole("textbox", { name: "続けて質問する…" }).fill("なぜ因数分解するの？");
    await panel.getByRole("button", { name: "送る" }).click();
    await expect(panel.locator(".tablet-ask-answer[aria-busy=false]")).toHaveCount(2);
    expect((await sent(page, "method", "aiAsk"))[1].turns).toHaveLength(3);

    await panel.getByRole("button", { name: "ノートに貼る" }).first().click();
    await expect(panel.getByRole("button", { name: "ノートに貼りました" })).toBeVisible();
    const pasted = page.locator(".ProseMirror p", { hasText: "因数分解します" });
    await expect(pasted).toBeVisible();
    // Editable text with math, under the selection.
    expect((await pasted.boundingBox())!.y).toBeGreaterThan(selection);
    expect((await pasted.boundingBox())!.y).toBeLessThan(selection + 80);
    await expect(page.locator(".ProseMirror p").filter({ hasText: "答え" }).locator(".ML__latex").first()).toBeAttached();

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

test("on ruled paper, each pasted line lies between two rules, and a fraction takes two", async ({ page }) => {
  await page.setViewportSize({ width: 1194, height: 834 });
  await open(page, PRO, { ruled: true });
  const panel = await ask(page);
  await panel.getByRole("button", { name: "解き方を教えて" }).click();
  await panel.getByRole("button", { name: "ノートに貼る" }).click();
  await expect(page.locator(".ProseMirror p", { hasText: "因数分解します" })).toBeVisible();
  // Where each pasted block starts and ends on its sheet, in the paper's own px; rules lie every 32px.
  const measure = () => page.evaluate(() => {
    const sheet = document.querySelector(".a4-page-sheet")!.getBoundingClientRect();
    const canvas = document.querySelector<HTMLElement>(".editor-canvas .page-canvas")!;
    const scale = canvas.getBoundingClientRect().width / canvas.offsetWidth;
    return Array.from(document.querySelectorAll(".ProseMirror > *")).slice(1).map(el => {
      const r = el.getBoundingClientRect();
      return { text: el.textContent ?? "", top: (r.top - sheet.top) / scale, height: (r.height) / scale,
        line: parseFloat(getComputedStyle(el).lineHeight) };
    });
  });
  const onRule = (y: number) => Math.abs(y - Math.round(y / 32) * 32) <= 2.5;
  await expect.poll(async () => (await measure()).filter(b => b.text && !b.text.includes("±")).every(b => onRule(b.top)),
    { timeout: 5000 }).toBe(true);
  const blocks = (await measure()).filter(b => b.text);
  expect(blocks.map(b => b.text.slice(0, 2))).toEqual(["この", "x2", "x=", "答え"]);
  // A line of text and a line of math are each one rule high. The fraction has two rules, and lies in their middle.
  expect(blocks[1].top - blocks[0].top).toBeCloseTo(32, -0.7);
  expect(blocks[3].top - blocks[1].top).toBeCloseTo(32 * 3, -0.7);
  const fraction = await page.locator(".ProseMirror > *", { hasText: "±" }).locator(".ML__latex").evaluate(el => {
    const sheet = document.querySelector(".a4-page-sheet")!.getBoundingClientRect();
    const canvas = document.querySelector<HTMLElement>(".editor-canvas .page-canvas")!;
    const scale = canvas.getBoundingClientRect().width / canvas.offsetWidth, r = el.getBoundingClientRect();
    return { top: (r.top - sheet.top) / scale, bottom: (r.bottom - sheet.top) / scale };
  });
  expect(fraction.top).toBeGreaterThan(blocks[1].top + 32 + 1);
  expect(fraction.bottom).toBeLessThan(blocks[3].top - 1);
  expect(Math.abs((fraction.top + fraction.bottom) / 2 - (blocks[1].top + 64))).toBeLessThanOrEqual(3);
  if (shots) await page.screenshot({ path: `${shots}/ruled.png` });
  // One undo takes the whole answer away, with the space under it.
  const before = await page.locator(".ProseMirror > *").count();
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("sigma-undo")));
  await expect(page.locator(".ProseMirror p", { hasText: "因数分解します" })).toHaveCount(0);
  expect(await page.locator(".ProseMirror > *").count()).toBeLessThan(before);
  await expect(page.locator(".ProseMirror > *")).toHaveCount(1);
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
  await panel.getByRole("button", { name: "送る" }).click();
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
  const moved = (await page.locator(".editor-canvas .overlay-shape-graph2dShape").last().boundingBox())!;
  expect(moved.x - box.x).toBeCloseTo(60, -1);
  expect(moved.y - box.y).toBeCloseTo(40, -1);
});

for (const tool of ["figure", "table", "formula"] as const) test(`makes a ${tool} as an editable part, shown before it is added`, async ({ page }) => {
  await page.setViewportSize({ width: 1194, height: 834 });
  await open(page, PRO, { tool });
  const panel = await ask(page);
  await panel.getByRole("button", { name: "解き方を教えて" }).click();
  const part = panel.getByRole("figure", { name: "ノートに入れるもの" });
  await expect(part.getByRole("button", { name: "ノートに入れる" })).toBeVisible();
  const before = await page.locator(".ProseMirror > *").count();
  if (shots) await page.screenshot({ path: `${shots}/${tool}-1-preview.png` });
  await part.getByRole("button", { name: "ノートに入れる" }).click();
  if (tool === "formula") {
    await expect(page.locator(".ProseMirror .ML__latex").first()).toBeAttached();
    expect(await page.locator(".ProseMirror > *").count()).toBeGreaterThan(before);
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

test("shows the selection's picture, but not a dot", async ({ page }) => {
  await open(page);
  const panel = await ask(page);
  const picture = panel.getByRole("img", { name: "囲んだ範囲" });
  await expect(picture).toBeVisible();
  expect((await picture.boundingBox())!.height).toBeGreaterThanOrEqual(48);
});

test("leaves out the picture of a lasso that is only a dot", async ({ page }) => {
  await open(page);
  const dotted = await ask(page, DOT);
  await expect(dotted.getByText("囲んだ範囲の画像と質問を SIGMA AI に送ります。")).toBeVisible();
  await expect(dotted.getByRole("img", { name: "囲んだ範囲" })).toHaveCount(0);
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
