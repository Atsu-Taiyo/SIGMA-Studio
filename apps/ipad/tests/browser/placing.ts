import { expect, type Page } from "@playwright/test";
import { pull } from "./fingers";
import { button, line, onScreen, stylus, type At } from "./notebook";

/** The parts of "挿入" which go to the paper in steps, and what is said while the area of each is asked for. */
export const PARTS = {
  グラフ: "ドラッグでグラフ領域を指定し、続けて原点をタップ", "3D教材": "ドラッグで3D教材を配置",
  表: "タップで2行 × 2列を配置、ドラッグで行・列を追加", 増減表: "タップで増減表を配置、ドラッグで大きさを指定",
};
export type Part = keyof typeof PARTS;
export const ORIGIN = "グラフ上をタップして原点を指定";
/** With what someone does it. */
export type Hand = "finger" | "pencil";

/** The words over the paper which ask for the next step. */
export const asked = (page: Page, words: string) => page.locator("[data-toast]").filter({ hasText: words });
export const idle = (page: Page) => expect(page.locator("[data-toast]")).toHaveCount(0);

/** Chooses an entry of "挿入". */
export async function choose(page: Page, entry: string) {
  await button(page, "挿入").tap();
  await page.locator(".notebook-pop[data-menu=insert]").getByRole("button", { name: entry, exact: true }).tap();
}
/** Takes a part from there. The paper waits for its area then. */
export async function take(page: Page, part: Part) {
  await choose(page, part);
  await expect(asked(page, PARTS[part])).toBeVisible();
}
/** Pulls the area from one corner to the other, which are places of the paper. */
export async function area(page: Page, from: At, to: At, by: Hand = "finger") {
  const [a, b] = await onScreen(page, [from, to]);
  if (by === "finger") await pull(page, a, [b[0] - a[0], b[1] - a[1]], { rest: 0 }); else await stylus(page, line(...a, ...b));
}
/** Presses that place of the paper once. A finger right after the pencil is the hand which writes. */
export async function press(page: Page, at: At, by: Hand = "finger") {
  const [place] = await onScreen(page, [at]);
  if (by === "finger") await page.touchscreen.tap(...place); else await stylus(page, [place]);
}
/** The graph waits for its origin, and has it at that place of the paper then. */
export async function pickOrigin(page: Page, at: At, by: Hand = "finger") {
  await expect(asked(page, ORIGIN)).toBeVisible();
  await press(page, at, by);
  await idle(page);
}
/** All steps by hand. Without an origin the graph waits for it. */
export async function put(page: Page, part: Part, from: At, to: At, origin?: At, by: Hand = "finger") {
  await take(page, part);
  await area(page, from, to, by);
  if (origin) await pickOrigin(page, origin, by);
  else if (part === "グラフ") await expect(asked(page, ORIGIN)).toBeVisible();
  else await idle(page);
}
