import { expect, test } from "@playwright/test";
import { createScaledProblems } from "../fixtures/perf-problem-document";
import { installDesktopRuntimeMock } from "./desktop-runtime-mock";

test.skip(process.env.SIGMA_PERF_PROBE !== "1", "Run against a production renderer");

for (const command of ["search", "select all"]) {
  test(`opening a problem book supports ${command} across the loading boundary`, async ({ page }) => {
    test.setTimeout(120_000);
    const doc = createScaledProblems(40);
    doc.content.push({
      id: "opening-last", type: "paragraph",
      children: [{ type: "text", text: "末尾の確認語", fontFamily: "serif" }],
    });
    await installDesktopRuntimeMock(page, doc);
    await page.goto("/");
    const first = page.locator('.ProseMirror[contenteditable=true] > [data-sigma-doc-id="perf_prob_0_prompt_0"]').first();
    await first.waitFor({ timeout: 30_000 });
    const last = page.locator('.ProseMirror[contenteditable=true] > [data-sigma-doc-id="opening-last"]').first();
    await expect(last).toHaveCount(0);
    await first.evaluate(el => {
      el.closest<HTMLElement>(".ProseMirror")!.focus();
      window.getSelection()!.collapse(el, 0);
    });
    await page.keyboard.insertText("甲");
    await expect(first).toContainText("甲");
    if (command === "search") {
      await page.keyboard.press("ControlOrMeta+f");
      const input = page.locator(".find-widget").getByRole("searchbox");
      await input.fill("末尾の確認語", { timeout: 60_000 });
      await input.press("Enter");
      await expect(last).toBeInViewport({ timeout: 30_000 });
    } else {
      await page.keyboard.press("ControlOrMeta+a");
      await expect(page.locator('.ProseMirror[data-text-run-span] > [data-sigma-doc-id="opening-last"]'))
        .toHaveCount(1, { timeout: 60_000 });
    }
    await expect(last).toHaveText("末尾の確認語");
    await expect(first).toContainText("甲");
  });
}

test("jump to the last editor and back keeps edits without mounting the middle", async ({ page }) => {
  test.setTimeout(90_000);
  const doc = createScaledProblems(90);
  doc.content.push({
    id: "opening-last", type: "paragraph",
    children: [{ type: "text", text: "末尾", fontFamily: "serif" }],
  });
  await installDesktopRuntimeMock(page, doc);
  await page.goto("/");
  const block = (id: string) => page.locator(`.ProseMirror[contenteditable=true] > [data-sigma-doc-id="${id}"]`).first();
  const first = block("perf_prob_0_prompt_0");
  const last = block("opening-last");
  await first.waitFor({ timeout: 30_000 });
  await first.evaluate(el => {
    el.closest<HTMLElement>(".ProseMirror")!.focus();
    window.getSelection()!.collapse(el, 0);
  });
  await page.keyboard.insertText("甲");
  await expect(first).toContainText("甲");
  await page.keyboard.press("ControlOrMeta+End");
  await expect(last).toBeInViewport({ timeout: 20_000 });
  await expect(first).toHaveCount(0);
  await expect(block("perf_prob_45_prompt_0")).toHaveCount(0);
  await expect(page.locator('.ProseMirror:focus > [data-sigma-doc-id="opening-last"]')).toHaveCount(1);
  await page.keyboard.insertText("乙");
  await expect(last).toContainText("乙");
  await page.keyboard.press("ControlOrMeta+Home");
  await expect(first).toContainText("甲");
  await expect(last).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+End");
  await expect(last).toContainText("乙");
});
