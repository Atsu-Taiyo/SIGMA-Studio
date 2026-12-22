import { expect, test, type Page } from "@playwright/test";
import { button, line, pencil, ready, sample, text } from "./notebook";

const shots = process.env.SIGMA_ASK_SHOTS;
const alice = "00000000-0000-4000-8000-0000000000a1";
/** A tiny white picture: the native side makes the real one from the selection. */
const PICTURE = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";

/**
 * Both native bridges: `notebook` records what the page asks for, and `sigmaShared` answers like
 * `SigmaAIRelay.swift` over a gateway that is signed in and on Pro. Each answer arrives in pieces.
 */
async function open(page: Page, usage: object = { plan: "pro", included: true, weekly: { usedRatio: .1, resetsAt: null, reached: false } }) {
  await page.addInitScript(([actorId, usageBody]) => {
    const sent: Record<string, unknown>[] = [];
    const answer = ["この式は $x^2-5x+6=0$ の形なので、", "因数分解します。\n\n$$x^2-5x+6=(x-2)(x-3)$$\n\n", "**答え** $x=2,\\ 3$\n"];
    Object.assign(window, { sent, webkit: { messageHandlers: {
      notebook: { postMessage: (message: Record<string, unknown>) => sent.push(message) },
      sigmaShared: { postMessage: async (message: Record<string, unknown>) => {
        sent.push(message);
        if (message.method === "account") return { configured: true, ai: true, user: { actorId, email: "alice@example.test", displayName: "alice" } };
        if (message.method === "journalList") return [];
        if (message.method === "aiUsage") return { status: 200, body: usageBody };
        if (message.method === "aiAsk") {
          const request = message.request;
          answer.forEach((piece, index) => setTimeout(() => window.dispatchEvent(new CustomEvent("sigma-ai", { detail: { request, text: piece } })), 300 + index * 700));
          setTimeout(() => window.dispatchEvent(new CustomEvent("sigma-ai", { detail: { request, end: "done" } })), 300 + answer.length * 700);
        }
        return null;
      } },
    } } });
  }, [alice, JSON.stringify(usage)] as const);
  await page.goto("/");
  await page.waitForFunction(() => (window as unknown as { sent: { action: string }[] }).sent.some(m => m.action === "ready"));
  await page.evaluate(detail => window.dispatchEvent(new CustomEvent("sigma-open", { detail })),
    { json: JSON.stringify(sample([text("p_a", "二次方程式を解く。")], [], "2.1")), name: "ノート", session: "s" });
  await ready(page);
}
const sent = (page: Page, key: "action" | "method", value: string) => page.evaluate(([k, v]) =>
  (window as unknown as { sent: Record<string, unknown>[] }).sent.filter(m => m[k] === v), [key, value] as const);

/** Writes on the page, circles it with the lasso and asks: the app answers with the selection's picture. */
async function ask(page: Page) {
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
  await page.evaluate(image => window.dispatchEvent(new CustomEvent("sigma-question", { detail: { id: "selection-1", image, available: false } })), PICTURE);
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
