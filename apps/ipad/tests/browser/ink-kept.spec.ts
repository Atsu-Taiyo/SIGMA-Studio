import { expect, test } from "@playwright/test";
import { button, line, LONG, open, pencil, reopen, sample, saved, strokes, text } from "./notebook";

const box = (id: string, x: number, y: number) => ({ id, type: "geo", x, y, props: { geo: "rectangle", w: 40, h: 16, color: "#ce4751", labelColor: "black", fill: "none", dash: "solid", size: "m" } });

test("開いた直後から書き続けても、線は1本も消えない", async ({ page }) => {
  // Figures without an anchor are connected to the body a moment after opening, while the writing goes on.
  await open(page, sample([text("p_a", LONG), text("p_b", LONG)], [box("geo_1", 300, 120), box("geo_2", 400, 160)]));
  await page.reload();
  await expect(page.locator(".editor-canvas .page-canvas")).toBeVisible();
  await expect(button(page, "ペン")).toBeVisible();
  await expect.poll(async () => { await pencil(page, line(200, 500, 230, 510)); return (await strokes(page)).length; }).toBeGreaterThan(2);
  const first = (await strokes(page)).length;
  await page.evaluate(async () => {
    for (let i=0; i<60; i++) {
      const y = 520 + i*6;
      window.dispatchEvent(new CustomEvent("sigma-pencil", { detail: { points: [{ x: 200, y, pressure: .5, time: 0 }, { x: 240, y: y+2, pressure: .5, time: 30 }] } }));
      await new Promise(resolve => setTimeout(resolve, 40));
    }
  });
  await expect.poll(async () => (await strokes(page)).length).toBe(first+60);
});

test("本文を直した直後に書いても、線も本文も残る", async ({ page }) => {
  await open(page, sample([text("p_a", LONG), text("p_b", LONG)], [box("geo_1", 300, 150)]));
  await button(page, "テキスト・数式").click();
  await page.locator('.editor-canvas [data-sigma-doc-id="p_a"]').click();
  await page.keyboard.press("Home");
  await button(page, "ペン").click();
  await button(page, "テキスト・数式").click();
  await page.locator('.editor-canvas [data-sigma-doc-id="p_a"]').click();
  for (let i=0; i<8; i++) await page.keyboard.press("Enter");
  await button(page, "ペン").click();
  for (let i=0; i<8; i++) await pencil(page, line(200, 700+i*8, 260, 702+i*8));
  await expect.poll(async () => (await strokes(page)).length).toBe(9);
  expect((await saved(page)).content.length).toBe(10);
  await reopen(page);
  expect((await strokes(page)).length).toBe(9);
});

test("この版で開けないノートは、そう伝えて、中身を変えない", async ({ page }) => {
  const broken = sample([{ type: "ink-page", id: "p_1", strokes: [] }], [], "2.1");
  await page.addInitScript(json => { localStorage.setItem("sigma-ipad", json); }, JSON.stringify(broken));
  await page.goto("/");
  await expect(page.getByRole("alert")).toContainText("この版では開けません");
  await page.waitForTimeout(1200);
  expect(await saved(page)).toEqual(broken);

  // Leaving a note which is open for one that cannot be opened changes neither of them.
  const note = sample([text("p_a", LONG)], [], "2.1");
  await page.evaluate(([good, bad]) => {
    window.dispatchEvent(new CustomEvent("sigma-open", { detail: { session: "good", json: good } }));
    setTimeout(() => window.dispatchEvent(new CustomEvent("sigma-open", { detail: { session: "bad", json: bad } })), 1500);
  }, [JSON.stringify(note), JSON.stringify(broken)]);
  await expect(page.locator(".editor-canvas .page-canvas")).toBeVisible();
  await expect(page.getByRole("alert")).toContainText("この版では開けません");
  await page.waitForTimeout(800);
  expect(await saved(page)).toEqual(broken);
});
