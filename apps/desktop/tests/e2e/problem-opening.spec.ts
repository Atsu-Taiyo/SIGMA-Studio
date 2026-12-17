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
    const first = page.locator('.ProseMirror > [data-sigma-doc-id="perf_prob_0_prompt_0"]').first();
    await first.waitFor({ timeout: 30_000 });
    const last = page.locator('.ProseMirror > [data-sigma-doc-id="opening-last"]').first();
    await expect(last).toHaveCount(0);
    await first.evaluate(el => {
      el.closest<HTMLElement>(".ProseMirror")!.focus();
      window.getSelection()!.collapse(el, 0);
    });
    await page.keyboard.insertText("甲");
    await expect(first).toContainText("甲");
    if (command === "search") {
      await page.keyboard.press("ControlOrMeta+f");
      const input = page.locator(".find-input").first();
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
