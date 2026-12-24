import type { Page } from "@playwright/test";
import type { At } from "./one-finger";

interface Inner { _connection: { toImpl(page: Page): { touchscreen: { _raw: { _pageProxySession: { send(method: string, what: object): Promise<unknown> } } } } } }
/** The mouse is the pointer 1, and it goes on being heard where it was left. */
const FIRST = 2;
/**
 * The touches of WebKit itself, and not events which a script has made. Playwright taps with them and offers no more.
 * This browser does not scroll by itself: the page takes a finger which iPadOS does not scroll with (`use-finger-scroll.ts`).
 */
export async function touch(page: Page, type: "touchStart" | "touchMove" | "touchEnd" | "touchCancel", ...at: At[]) {
  const session = (page as unknown as Inner)._connection.toImpl(page).touchscreen._raw._pageProxySession;
  await session.send("Input.dispatchTouchEvent", { type, touchPoints: at.map(([x, y], i) => ({ x: Math.round(x), y: Math.round(y), id: i + FIRST })) });
}
/** One finger, at the speed of a hand. It rests before it leaves, so that nothing goes on without it. */
export async function pull(page: Page, [x, y]: At, [byX, byY]: At, { steps = 12, rest = 100 } = {}) {
  await touch(page, "touchStart", [x, y]);
  for (let i = 1; i <= steps; i++) {
    await touch(page, "touchMove", [x + byX * i / steps, y + byY * i / steps]);
    await page.waitForTimeout(8);
  }
  await page.waitForTimeout(rest);
  await touch(page, "touchEnd", [x + byX, y + byY]);
}
