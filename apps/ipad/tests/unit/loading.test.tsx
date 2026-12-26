// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { APP_READY_EVENT, SPLASH_FADE_OUT_MS, SPLASH_MARKER_ATTRIBUTE, SPLASH_MAX_VISIBLE_MS } from "../../../desktop/src/components/StartupSplash";
import { AppLoading, Loading, LoadingPart, setOpening } from "../../Loading";

let root: Root;
const sent: object[] = [];
beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  sent.length = 0;
  Object.assign(window, { webkit: { messageHandlers: { notebook: { postMessage: (message: object) => sent.push(message) } } } });
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const show = (on: boolean, children?: ReactNode) => act(async () => root.render(<Loading on={on} late="長い">{children}</Loading>));
const tell = (name: string, detail?: unknown) => act(async () => { window.dispatchEvent(new CustomEvent(name, { detail })); });
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const cover = () => document.querySelector<HTMLElement>(".note-loading");
const reveal = () => cover()!.querySelector<HTMLElement>(".note-reveal");
const leaving = () => cover()!.classList.contains("is-leaving");
/** Whether a cover may go is seen in each frame. */
const FRAME_MS = 17;
/** The motion of the logo as WebKit tells of it, also when it is over: it began with the frame at `startTime`, if there has been one, and the logo is whole after 1930 ms. */
const moves = (startTime: number | null = performance.now()) => vi.spyOn(HTMLElement.prototype, "getAnimations").mockReturnValue(
  [{ startTime, effect: { getComputedTiming: () => ({ endTime: 1930 }) } } as unknown as Animation]);
/** A touch on the cover, as `start.js` marks it. */
const touch = (element: HTMLElement) => { element.dataset.touched = `${performance.now()}`; };

it("a load which is over within a second has shown nothing, and leaves nothing", async () => {
  await show(true);
  expect(cover()!.style.getPropertyValue("--quiet")).toBe("1000ms");
  await wait(790);
  await show(false);
  expect(cover()).toBeNull();
});

it("after that the pen writes the logo, without ∀, and it is seen for a second before it fades, also when the load is over long before", async () => {
  await show(true);
  moves();
  // The pen comes when the ground is there. What it takes until the logo is whole is told by `pen-motion.test.ts`.
  expect(reveal()!.style.animation).toContain("note-reveal-1000 1930ms");
  expect(cover()!.querySelector(".startup-splash-mark")).toBeNull();
  // The yellow line and the pen are there once in the finished logo, and once in what is written.
  expect([".startup-splash-logo", ".note-reveal"].map(part => cover()!.querySelectorAll(`${part} [fill="#FFDA45"]`).length)).toEqual([1, 1]);
  await wait(1001);
  await show(false);
  await wait(1930 + 1000 - 1001 - 1);
  expect(leaving()).toBe(false);
  await wait(1 + FRAME_MS);
  // The note under it can be touched already.
  expect(leaving()).toBe(true);
  await wait(SPLASH_FADE_OUT_MS);
  expect(cover()).toBeNull();
});

it("a load which has taken longer than that is over at once", async () => {
  await show(true);
  moves();
  await wait(2930);
  await show(false);
  expect(leaving()).toBe(true);
});

it("what counts is the motion which has been seen, not the time of a page which was too busy to show it", async () => {
  await show(true);
  moves(null);
  await wait(4000);
  await show(false);
  expect(cover()).toBeNull();

  // The first frame came late, and the load is over within a second of it: only the ground has begun to come.
  await show(true);
  moves(performance.now() + 2000);
  await wait(2900);
  await show(false);
  expect(leaving()).toBe(true);
});

it("who touches the logo does not wait for it, but a touch before anything was seen was not meant for it", async () => {
  await show(true);
  moves();
  await wait(700);
  touch(cover()!);
  await wait(500);
  await show(false);
  await wait(300);
  expect(leaving()).toBe(false);
  touch(cover()!);
  await wait(FRAME_MS);
  expect(leaving()).toBe(true);

  // Touched while it is loaded, it goes as soon as that is over.
  await show(true);
  moves();
  await wait(1100);
  touch(cover()!);
  await wait(100);
  expect(leaving()).toBe(false);
  await show(false);
  expect(leaving()).toBe(true);
});

it("what is loaded while the logo is still seen goes on with it, and no words come before that takes long", async () => {
  await show(true);
  moves();
  await wait(1500);
  const first = cover();
  await show(false);
  await wait(500);
  await show(true);
  await wait(SPLASH_MAX_VISIBLE_MS - 1);
  expect(cover()).toBe(first);
  expect(cover()!.textContent).toBe("");
  await wait(1);
  expect(cover()!.textContent).toBe("長い");
  await show(false);
  expect(leaving()).toBe(true);
});

it("a second load begins anew while the first one is fading", async () => {
  await show(true);
  await wait(1500);
  const first = cover();
  await show(false);
  await wait(SPLASH_FADE_OUT_MS / 2);
  await show(true);
  expect(cover()).not.toBe(first);
  expect(leaving()).toBe(false);
  // The end of the first one does not take the second one away.
  await wait(SPLASH_FADE_OUT_MS);
  expect(cover()).not.toBeNull();
});

it("in a part of the screen the logo has the same time, and what is loaded comes in its place after it or after a tap", async () => {
  const part = () => document.querySelector<HTMLElement>(".note-wait"), load = (on: boolean) => act(async () => root.render(<LoadingPart on={on} words="処理中…">一覧</LoadingPart>));
  await load(true);
  expect(part()!.textContent).toBe("処理中…");
  await wait(790);
  await load(false);
  expect([part(), document.body.textContent]).toEqual([null, "一覧"]);

  for (const tapped of [false, true]) {
    await load(true);
    moves();
    await wait(1200);
    await load(false);
    expect(part()!.textContent).toBe("");
    await wait(1930 + 1000 - 1200 - 1);
    expect(part()).not.toBeNull();
    if (tapped) await act(async () => part()!.click());
    await wait(tapped ? FRAME_MS - 1 : FRAME_MS + 1);
    expect([part(), document.body.textContent]).toEqual([null, "一覧"]);
    await wait(SPLASH_FADE_OUT_MS);
  }
});

it("under the splash, which has shown the motion, the logo stands still from the beginning", async () => {
  const splash = document.createElement("div");
  splash.setAttribute(SPLASH_MARKER_ATTRIBUTE, "");
  document.body.append(splash);
  await show(true);
  expect(reveal()).toBeNull();
  expect(cover()!.querySelector(".startup-splash-logo")).not.toBeNull();
  expect(cover()!.style.getPropertyValue("--quiet")).toBe("");
});

it("a wait which has become long is told in words, and what is known of it is told at once", async () => {
  await show(true);
  await wait(SPLASH_MAX_VISIBLE_MS - 1);
  expect(cover()!.textContent).not.toContain("長い");
  await wait(1);
  expect(cover()!.textContent).toContain("長い");
  await show(true, "3 / 40 ページ");
  expect(cover()!.textContent).toContain("3 / 40 ページ");
  expect(cover()!.textContent).not.toContain("長い");
});

it("a note on its way covers the app until its editor is there, and what is around is not drawn again for it", async () => {
  const drawn = vi.fn(), giveUp = vi.fn();
  function Around() { drawn(); return <AppLoading visible shown giveUp={giveUp}/>; }
  await act(async () => root.render(<Around/>));
  expect(cover()).toBeNull();
  await act(async () => setOpening(true));
  await wait(1500);
  expect(cover()).not.toBeNull();
  await tell(APP_READY_EVENT);
  expect(cover()!.classList).toContain("is-leaving");
  await wait(SPLASH_FADE_OUT_MS);
  expect(cover()).toBeNull();
  expect(drawn).toHaveBeenCalledOnce();

  // It takes long: the person goes back instead.
  await act(async () => setOpening(true));
  await wait(SPLASH_MAX_VISIBLE_MS);
  expect(cover()!.textContent).toContain("ノートを開いています");
  await act(async () => cover()!.querySelector("button")!.click());
  expect(giveUp).toHaveBeenCalledOnce();
  expect(sent).toEqual([{ action: "workspace" }]);
  await wait(SPLASH_FADE_OUT_MS);
  expect(cover()).toBeNull();
});

it("an import is cancelled in the page and in the app, which has the file until it has arrived", async () => {
  const cancelled = vi.fn();
  window.addEventListener("sigma-import-cancel", cancelled, { once: true });
  await act(async () => root.render(<AppLoading visible shown giveUp={() => {}}/>));
  // How far it has come: not known until the pages are counted.
  const bar = () => ["aria-label", "aria-valuenow"].map(name => cover()!.querySelector("[role=progressbar]")!.getAttribute(name));
  await tell("sigma-import-progress", { name: "教科書" });
  expect(bar()).toEqual(["取り込み", null]);
  await tell("sigma-import-progress", { name: "教科書", done: 3, total: 40 });
  expect(bar()).toEqual(["取り込み", "8"]);
  expect(cover()!.textContent).toContain("教科書");
  expect(cover()!.textContent).toContain("3 / 40 ページ");
  await act(async () => cover()!.querySelector("button")!.click());
  expect(cancelled).toHaveBeenCalledOnce();
  expect(sent).toEqual([{ action: "open", operation: "stop" }]);
  expect(cover()!.querySelector("button")!.disabled).toBe(true);
});
