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
/**
 * When another finger lands, this browser tells of those which are there already that they land once more. iPadOS does not: what
 * the first of two has begun goes on, until the page calls it off. Called before the note is opened. What is made up, as the
 * pencil of the tests, is left alone.
 */
export const landOnce = (page: Page) => page.addInitScript(() => {
  const down = new Set<number>();
  window.addEventListener("pointerdown", e => { if (!e.isTrusted) return; if (down.has(e.pointerId)) e.stopImmediatePropagation(); else down.add(e.pointerId); }, true);
  for (const type of ["pointerup", "pointercancel"] as const) window.addEventListener(type, e => { if (e.isTrusted) down.delete(e.pointerId); }, true);
});
/** The hand beside the pencil touches the glass the moment after the pencil has left it, however long that touch takes to get here. */
export async function palm(page: Page, at: At) {
  await page.evaluate(() => {
    // The first event of a touch. The page has not judged it yet.
    const lands = (event: PointerEvent) => {
      if (event.pointerType !== "touch") return;
      window.removeEventListener("pointerover", lands, true);
      window.dispatchEvent(new CustomEvent("sigma-writing", { detail: false }));
    };
    window.addEventListener("pointerover", lands, true);
  });
  await page.touchscreen.tap(...at);
}
/**
 * A finger stops the paper, which glides by `by` with each frame. However far apart the frames are here, one of them comes the
 * moment before the finger lands. The next one takes the paper on, so `by` turns round when it has to stay under the finger.
 */
export async function stopPaper(page: Page, at: At, by: number, turns = false) {
  const paper = await page.evaluateHandle(([by, turns]) => {
    const view = document.querySelector(".editor-canvas")!, paper = { glides: true };
    const lands = () => {
      window.removeEventListener("pointerover", lands, true);
      view.dispatchEvent(new Event("scroll"));
    };
    window.addEventListener("pointerover", lands, true);
    const glide = () => { if (!paper.glides) return; view.scrollTop += by; if (turns) by = -by; requestAnimationFrame(glide); };
    glide();
    return paper;
  }, [by, turns] as [number, boolean]);
  await page.waitForTimeout(200);
  await page.touchscreen.tap(...at);
  await paper.evaluate(paper => { paper.glides = false; });
}
/** One finger, at the speed of a hand. It rests before it leaves, so that nothing goes on without it, or throws the page (`rest: 0`). */
export async function pull(page: Page, [x, y]: At, [byX, byY]: At, { steps = 12, rest = 100 } = {}) {
  const goes = (i: number) => touch(page, "touchMove", [x + byX * i / steps, y + byY * i / steps]);
  const leaves = () => touch(page, "touchEnd", [x + byX, y + byY]);
  await touch(page, "touchStart", [x, y]);
  if (!rest) {
    // Such a finger does not wait for what the page answers: on a busy machine it would seem to rest between two of its ways, and
    // to throw nothing. For the same reason it leaves together with the last one.
    const sent: Promise<void>[] = [];
    for (let i = 1; i < steps; i++) {
      sent.push(goes(i));
      await page.waitForTimeout(8);
    }
    await Promise.all([...sent, goes(steps), leaves()]);
    return;
  }
  for (let i = 1; i <= steps; i++) {
    await goes(i);
    await page.waitForTimeout(8);
  }
  await page.waitForTimeout(rest);
  await leaves();
}
/** Two fingers of the app zoom the page around the middle of the window. */
export const zoomed = (page: Page, scale: number) => page.evaluate(async scale => {
  const [x, y] = [innerWidth / 2, innerHeight / 2];
  for (const detail of [{ phase: "began", scale: 1, x, y }, { phase: "changed", scale, x, y }, { phase: "ended" }]) {
    window.dispatchEvent(new CustomEvent("sigma-pinch", { detail }));
    await new Promise(requestAnimationFrame);
  }
}, scale);
/** The tip of the pencil above the paper, which it does not touch. */
export const hover = (page: Page, [x, y]: At) => page.evaluate(([clientX, clientY]) => {
  document.elementFromPoint(clientX, clientY)!.dispatchEvent(new PointerEvent("pointermove", { pointerId: 21, pointerType: "pen", clientX, clientY, bubbles: true, cancelable: true, composed: true, buttons: 0, button: -1 }));
}, [x, y] as const);
