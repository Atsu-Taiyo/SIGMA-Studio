import { expect, test, type Page } from "@playwright/test";
import { open, reopen, sample, strokes, text } from "./notebook";
// TEMPORARY: in which order a typed key and the press after it arrive.
const insertPart = async (page: Page, name: string) => {
  await page.getByRole("button", { name: "挿入", exact: true }).tap();
  await page.locator(".notebook-pop[data-menu=insert]").getByRole("button", { name, exact: true }).tap();
};
test("linux diag key", async ({ page }) => {
  await open(page, sample([text("p_a", "a"), text("p_b", "")], [], "2.1"));
  await insertPart(page, "数式");
  const field = page.locator(".notebook-shape-editor").locator("math-field, textarea.inline-math-tex-field");
  await expect(field).toBeFocused();
  await page.evaluate(() => {
    const log: string[] = [], zero = performance.now();
    (window as any).keyLog = log;
    for (const name of ["keydown", "input", "pointerdown", "touchstart", "blur", "click"]) window.addEventListener(name, event =>
      log.push(Math.round(performance.now() - zero) + " " + name + " " + ((event as KeyboardEvent).key ?? (event as InputEvent).data ?? "")
        + " @" + Math.round(event.timeStamp - zero) + " v=" + ((document.querySelector("math-field") as any)?.value ?? "-")), true);
  });
  await page.keyboard.type("x+2");
  const after = await field.evaluate(el => (el as HTMLInputElement).value).catch(() => "gone");
  await page.locator(".overlay-table-floating-toolbar").getByRole("button", { name: "閉じる" }).tap();
  await page.waitForTimeout(500);
  const log = await page.evaluate(() => (window as any).keyLog as string[]);
  await reopen(page);
  console.log("KEY " + JSON.stringify({ after, saved: (await strokes(page))[0]?.props.blocks[0].children[0]?.tex, log }));
});
