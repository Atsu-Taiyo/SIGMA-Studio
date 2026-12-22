import { expect, test, type Page } from "@playwright/test";
import { button, line, pencil, ready, sample, text } from "./notebook";

const shots = process.env.SIGMA_ASK_SHOTS;
const alice = "00000000-0000-4000-8000-0000000000a1";
/** A 1×1 picture: what the native side sends when the lasso is only a dot. */
const DOT = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";

/**
 * Both native bridges: `notebook` records what the page asks for, and `sigmaShared` answers like
 * `SigmaAIRelay.swift` over a gateway that is signed in and on Pro. Each answer arrives in pieces.
 */
const PRO = { plan: "pro", included: true, weekly: { usedRatio: .1, resetsAt: null, reached: false } };
/** Answers that make a part for the note: a few words, then one tool call. */
const CALLS: Record<string, { text: string; name: string; arguments: object }> = {
  graph: { text: "読み取った式: $y=x^2-2x$。グラフにします。", name: "insert_graph",
    arguments: { curves: [{ id: "f", expr: "x^2-2*x" }], graphViewBox: { xMin: "-1", xMax: "3", yMin: "-2", yMax: "4" } } },
  figure: { text: "直角三角形 ABC を図にします。", name: "insert_shape",
    arguments: { kind: "polyline", closed: true, points: [{ x: 0, y: 0 }, { x: 0, y: 114 }, { x: 152, y: 114 }] } },
  table: { text: "増減表にします。", name: "insert_table",
    arguments: { kind: "variation", criticalPoints: ["1"], intervalSigns: ["-", "+"], trends: ["down", "up"], criticalValues: ["-1"] } },
  formula: { text: "数式にします。", name: "insert_content", arguments: { markdown: "$$x=\\frac{-b\\pm\\sqrt{b^2-4ac}}{2a}$$" } },
};
async function open(page: Page, usage: object = PRO, { ruled = false, tool }: { ruled?: boolean; tool?: string } = {}) {
  await page.addInitScript(([actorId, usageBody, call]) => {
    const sent: Record<string, unknown>[] = [];
    const answer = ["この式は $x^2-5x+6=0$ の形なので、", "因数分解します。\n\n$$x^2-5x+6=(x-2)(x-3)$$\n\n$$x=\\frac{5\\pm 1}{2}$$\n\n", "**答え** $x=2,\\ 3$\n"];
    Object.assign(window, { sent, webkit: { messageHandlers: {
      notebook: { postMessage: (message: Record<string, unknown>) => sent.push(message) },
      sigmaShared: { postMessage: async (message: Record<string, unknown>) => {
        sent.push(message);
        if (message.method === "account") return { configured: true, ai: true, user: { actorId, email: "alice@example.test", displayName: "alice" } };
        if (message.method === "journalList") return [];
        if (message.method === "aiUsage") return { status: 200, body: usageBody };
        if (message.method === "aiAsk" && call && !(message.turns as { calls?: unknown }[]).some(turn => turn.calls)) {
          const request = message.request, made = JSON.parse(call) as { text: string; name: string; arguments: object };
          const send = (detail: object, at: number) => setTimeout(() => window.dispatchEvent(new CustomEvent("sigma-ai", { detail: { request, ...detail } })), at);
          send({ text: made.text }, 200);
          send({ building: true }, 400);
          send({ calls: [{ id: "call_1", name: made.name, arguments: JSON.stringify(made.arguments) }] }, 900);
          send({ end: "done" }, 950);
          return null;
        }
        if (message.method === "aiAsk") {
          const request = message.request;
          answer.forEach((piece, index) => setTimeout(() => window.dispatchEvent(new CustomEvent("sigma-ai", { detail: { request, text: piece } })), 300 + index * 700));
          setTimeout(() => window.dispatchEvent(new CustomEvent("sigma-ai", { detail: { request, end: "done" } })), 300 + answer.length * 700);
        }
        return null;
      } },
    } } });
  }, [alice, JSON.stringify(usage), tool ? JSON.stringify(CALLS[tool]) : ""] as const);
  await page.goto("/");
  await page.waitForFunction(() => (window as unknown as { sent: { action: string }[] }).sent.some(m => m.action === "ready"));
  await page.evaluate(detail => window.dispatchEvent(new CustomEvent("sigma-open", { detail })),
    { json: JSON.stringify(paper(sample([text("p_a", "二次方程式を解く。")], [], "2.1"), ruled)), name: "ノート", session: "s" });
  await ready(page);
}
/** A4 paper, ruled or plain. */
function paper(doc: ReturnType<typeof sample>, ruled: boolean) {
  return { ...doc, pageLayout: { preset: "A4", orientation: "portrait", pageSize: { widthMm: 210, heightMm: 297 },
    marginsMm: { top: 18, right: 17, bottom: 18, left: 17 }, flow: { type: "columns", columnCount: 1, columnGapMm: 8 },
    ...(ruled && { background: "lines" }) } };
}
const sent = (page: Page, key: "action" | "method", value: string) => page.evaluate(([k, v]) =>
  (window as unknown as { sent: Record<string, unknown>[] }).sent.filter(m => m[k] === v), [key, value] as const);

/** Writes on the page, circles it with the lasso and asks: the app answers with the selection's picture. */
async function ask(page: Page, picture?: string) {
  await pencil(page, line(200, 420, 360, 420));
  await pencil(page, line(200, 450, 330, 450));
  await button(page, "なげなわ").click();
  await page.evaluate(points => {
    const target = document.elementFromPoint(points[0][0], points[0][1])!;
    Element.prototype.setPointerCapture = () => {};
    const send = (name: string, [clientX, clientY]: number[]) => target.dispatchEvent(new PointerEvent(name,
      { pointerId: 31, pointerType: "pen", clientX, clientY, bubbles: true, cancelable: true, isPrimary: true, button: 0, buttons: 1, pressure: .5 }));
    send("pointerdown", points[0]);
    for (const p of points.slice(1)) send("pointermove", p);
    send("pointerup", points.at(-1)!);
  }, [[180, 390], [390, 390], [390, 480], [180, 480], [180, 392]]);
  await button(page, "AIに質問").click();
  await expect.poll(async () => (await sent(page, "action", "question")).length).toBe(1);
  await page.evaluate(image => {
    if (!image) {
      // Like the native picture of the selection: the two strokes on white, at the screen's scale.
      const canvas = Object.assign(document.createElement("canvas"), { width: 420, height: 180 });
      const g = canvas.getContext("2d")!;
      g.fillStyle = "#fff"; g.fillRect(0, 0, 420, 180);
      g.strokeStyle = "#1e293b"; g.lineWidth = 6; g.lineCap = "round";
      g.beginPath(); g.moveTo(40, 60); g.lineTo(360, 60); g.moveTo(40, 120); g.lineTo(300, 120); g.stroke();
      image = canvas.toDataURL("image/png");
    }
    window.dispatchEvent(new CustomEvent("sigma-question", { detail: { id: "selection-1", image, available: false } }));
  }, picture);
  return page.getByRole("dialog", { name: "SIGMA AI に質問" });
}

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
    // While it is open, the pencil works the panel (buttons, and handwriting into the box), not the ink.
    await expect.poll(async () => (await sent(page, "action", "tool")).at(-1)?.brush).toBe("off");
    await expect(panel.getByText("囲んだ範囲の画像と質問を SIGMA AI に送ります。")).toBeVisible();
    if (shots) await page.screenshot({ path: `${shots}/${orientation}-1-open.png` });

    await panel.getByRole("button", { name: "解き方を教えて" }).click();
    await expect(panel.getByRole("button", { name: "止める" })).toBeVisible();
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

    await panel.getByRole("button", { name: "閉じる" }).click();
    await expect(panel).toBeHidden();
    expect((await sent(page, "action", "questionAction")).at(-1)).toMatchObject({ operation: "close", id: "selection-1" });
  });
}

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
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("sigma-question-text", { detail: { id: "selection-1", text: "y=x²-2x" } })));
  const chips = panel.locator(".tablet-ask-prompts button");
  await expect(chips).toHaveText(["解き方を教えて", "グラフにする", "きれいな数式にする", "ヒントだけほしい"]);
  await panel.getByRole("button", { name: "グラフにする" }).click();
  const part = panel.getByRole("figure", { name: "ノートに入れるもの" });
  await expect(part).toBeVisible();
  await expect(part).toContainText("y = x^2-2*x");
  await expect(part).toContainText("-1 ≦ x ≦ 3, -2 ≦ y ≦ 4");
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
  const start = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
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
