import { expect, test } from "@playwright/test";
import { EXAMPLES } from "../unit/insert-corpus";
import { ask, open, PRO } from "./ask-page";

/**
 * The previews of the high-school examples (`tests/unit/insert-corpus.ts`), each as SIGMA AI shows it before it is
 * put in the note. Only with SIGMA_CORPUS_SHOTS (a folder): it is for looking at them side by side, one picture each.
 */
const shots = process.env.SIGMA_CORPUS_SHOTS;
test.skip(!shots, "SIGMA_CORPUS_SHOTS is not set");

EXAMPLES.forEach((example, index) => test(`preview ${index + 1}: ${example.name}`, async ({ page }) => {
  await page.setViewportSize({ width: 1194, height: 834 });
  await open(page, PRO, { tool: { text: `${example.written} を${example.request.replace(/する$/, "します")}。`, name: example.tool, arguments: example.arguments } });
  const panel = await ask(page);
  await panel.getByRole("button", { name: "解き方を教えて" }).click();
  const part = panel.getByRole("figure", { name: "ノートに入れるもの" });
  await expect(part.getByRole("button", { name: "ノートに入れる" })).toBeVisible();
  await page.waitForTimeout(400);
  await part.screenshot({ path: `${shots}/${String(index + 1).padStart(2, "0")}.png` });
}));
