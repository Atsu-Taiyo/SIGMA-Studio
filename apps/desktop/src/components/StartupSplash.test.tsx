// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  APP_READY_EVENT,
  LogoReveal,
  SPLASH_FADE_OUT_MS,
  SPLASH_MARKER_ATTRIBUTE,
  SPLASH_MAX_VISIBLE_MS,
  StartupSplash,
  type SplashLogo,
} from "./StartupSplash";

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** 退くかどうかはこまの初めに決まる。 */
const FRAME_MS = 17;

const splash = () => document.querySelector<HTMLElement>(`[${SPLASH_MARKER_ATTRIBUTE}]`);
const isLeaving = () => splash()?.classList.contains("is-leaving") === true;

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function ready() {
  act(() => {
    window.dispatchEvent(new Event(APP_READY_EVENT));
  });
}

/** ロゴに「あと `ms` で描き終わるアニメーション」が 1 本ある状態にする。 */
function introRunning(ms: number) {
  const effect = { getComputedTiming: () => ({ endTime: ms }) };
  vi.spyOn(HTMLElement.prototype, "getAnimations").mockReturnValue([
    { ready: Promise.resolve(), startTime: performance.now(), effect } as unknown as Animation,
  ]);
}

function motionPreference(reduce: boolean) {
  vi.spyOn(window, "matchMedia").mockImplementation(
    (query) => ({ matches: reduce && query.includes("reduce"), media: query }) as MediaQueryList,
  );
}

async function mount(node = <StartupSplash />) {
  await act(async () => {
    root.render(node);
  });
}

/** 動きを渡す変数から読む、見た目の変わり目の時刻 (ms)。 */
function times(selector: string, variable: string) {
  const value = document.querySelector<HTMLElement>(selector)?.style.getPropertyValue(variable) ?? "";
  // 時間は長さの 1 つだけ。遅れ (animation-delay) で待つと、WebKit では main thread が空くまで動き始めない。
  expect(value).toMatch(/^\S+ \d+ms linear$/);
  const [name, duration] = value.split(" ");
  const rules = [...document.querySelectorAll("style")].flatMap((style) => style.textContent.split("\n"));
  const rule = rules.find((line) => line.startsWith(`@keyframes ${name} `)) ?? "";
  return [...rule.matchAll(/([\d.]+)%/g)].map(([, percent]) => Math.round((Number(percent) / 100) * Number.parseInt(duration, 10)));
}
const strokeTimes = () => ["first", "second", "third"].map((name) => times(`.startup-splash-stroke.is-${name}`, "--stroke"));

describe("StartupSplash", () => {
  it("shows Turn A and the Sigma Studio logo on top of each other under the startup marker", async () => {
    await mount();

    const element = splash();
    expect(element).not.toBeNull();
    expect(element?.querySelector("svg.startup-splash-mark path")).not.toBeNull();
    expect(element?.querySelector("img.startup-splash-logo")?.getAttribute("src")).toBe(
      "./brand/sigma-studio-splash.png",
    );
    // 筆は上・中・下の 3 本で、順番は CSS の `.is-*` が向き (左→右、右→左、左→右) と遅れを決める。
    const strokes = [...(element?.querySelectorAll(".startup-splash-stroke") ?? [])];
    expect(strokes.map((stroke) => stroke.className)).toEqual([
      "startup-splash-stroke is-first",
      "startup-splash-stroke is-second",
      "startup-splash-stroke is-third",
    ]);
    for (const stroke of strokes) {
      expect(stroke.querySelector(".startup-splash-sweep img")?.getAttribute("src")).toBe(
        "./brand/sigma-studio-splash.png",
      );
    }
    expect(element?.style.getPropertyValue("--splash-fade-out")).toBe(`${SPLASH_FADE_OUT_MS}ms`);
  });

  it("shows Turn A first, then three strokes of their own length turn it into the logo", async () => {
    await mount();

    // ざっ・ざっ・ざっ の拍が機械的にならないよう、長さは 3 本とも違い (340・420・300)、始まりは順に遅れる。
    expect(strokeTimes()).toEqual([[0, 560, 900], [0, 800, 1220], [0, 1060, 1360]]);
    // ∀ は現れて止まり、2 本目の筆が通る間に消える。
    expect(times(".startup-splash-stage", "--mark-in-out")).toEqual([0, 260, 800, 1220]);
    // 全面のロゴは、最後の筆が終わる少し前から現れる。
    expect(times(".startup-splash-stage", "--logo-in")).toEqual([0, 1280, 1480]);
  });

  it("shows the logo of another app with the same strokes, and at once without Turn A", async () => {
    await mount(<StartupSplash logo={({ className }) => <b className={className}>N</b>} turnA={false} />);

    expect(splash()?.querySelector(".startup-splash-mark")).toBeNull();
    expect(splash()?.querySelector("img")).toBeNull();
    expect(splash()?.querySelectorAll("b.startup-splash-logo, .startup-splash-sweep > b")).toHaveLength(4);
    expect(strokeTimes()).toEqual([[0, 0, 340], [0, 240, 660], [0, 500, 800]]);
    expect(times(".startup-splash-stage", "--logo-in")).toEqual([0, 720, 920]);
  });

  it("lets a logo say what each stroke draws, and how far up it passes", async () => {
    const Logo: SplashLogo = ({ className, stroke = "whole" }) => <b className={className}>{stroke}</b>;
    Logo.lifts = { third: 0.08 };
    await mount(<StartupSplash logo={Logo} />);

    expect([...document.querySelectorAll("b")].map((part) => part.textContent)).toEqual(["whole", "first", "second", "third"]);
    expect([...document.querySelectorAll<HTMLElement>(".startup-splash-stroke")].map((stroke) => stroke.style.getPropertyValue("--lift"))).toEqual(["", "", "0.08"]);
  });

  it("can wait before the first stroke", async () => {
    await mount(<LogoReveal afterMs={700} />);

    expect(strokeTimes()).toEqual([[0, 700, 1040], [0, 940, 1360], [0, 1200, 1500]]);
  });

  it("stays until the strokes are done even when the app is already ready, then leaves once the logo has settled", async () => {
    motionPreference(false);
    introRunning(1480);
    await mount();
    ready();

    await advance(1480);
    // 描き終わった直後はロゴを少し残す。
    expect(isLeaving()).toBe(false);
    await advance(210);
    expect(isLeaving()).toBe(false);
    await advance(10 + FRAME_MS);
    expect(isLeaving()).toBe(true);

    await advance(SPLASH_FADE_OUT_MS);
    expect(splash()).toBeNull();
  });

  it("waits for the app after the strokes have finished", async () => {
    motionPreference(false);
    introRunning(1480);
    await mount();

    await advance(2500);
    expect(isLeaving()).toBe(false);

    ready();
    await advance(FRAME_MS);
    expect(isLeaving()).toBe(true);
  });

  it("leaves in the first frame after opening kept the page busy, without holding the logo once more", async () => {
    motionPreference(false);
    introRunning(1480);
    await mount();
    await advance(1000);
    ready();

    // 描き終わりも残す時間も、こまもタイマーも来ないうちに過ぎた。
    vi.spyOn(performance, "now").mockReturnValue(2600);
    await advance(FRAME_MS);
    expect(isLeaving()).toBe(true);
  });

  it("does not hold someone in a hurry until the strokes are done, but still waits for the app", async () => {
    motionPreference(false);
    introRunning(1480);
    await mount(<StartupSplash hurried={() => true} />);

    await advance(500);
    expect(isLeaving()).toBe(false);
    ready();
    await advance(FRAME_MS);
    expect(isLeaving()).toBe(true);
    await advance(SPLASH_FADE_OUT_MS);
    expect(splash()).toBeNull();
  });

  it("leaves in the middle of the strokes when someone gets in a hurry after the app was ready", async () => {
    motionPreference(false);
    introRunning(1480);
    let hurried = false;
    await mount(<StartupSplash hurried={() => hurried} />);
    ready();

    await advance(500);
    expect(isLeaving()).toBe(false);
    hurried = true;
    await advance(FRAME_MS);
    expect(isLeaving()).toBe(true);
  });

  it("gives up waiting at the maximum even if neither the strokes nor the app ever finish", async () => {
    motionPreference(false);
    introRunning(Infinity);
    await mount();

    await advance(SPLASH_MAX_VISIBLE_MS - 1);
    expect(isLeaving()).toBe(false);
    await advance(1);
    expect(isLeaving()).toBe(true);
    await advance(SPLASH_FADE_OUT_MS);
    expect(splash()).toBeNull();
  });

  it("with reduced motion shows only the logo, for a short fixed time, instead of waiting for strokes", async () => {
    motionPreference(true);
    vi.spyOn(HTMLElement.prototype, "getAnimations").mockReturnValue([]);
    await mount();
    ready();

    await advance(600);
    expect(isLeaving()).toBe(false);
    await advance(200);
    expect(isLeaving()).toBe(true);
  });

  it("does not hold strokes that finished before the page was interactive", async () => {
    motionPreference(false);
    vi.spyOn(HTMLElement.prototype, "getAnimations").mockReturnValue([]);
    await mount();
    await advance(0);

    expect(isLeaving()).toBe(false);
    ready();
    await advance(FRAME_MS);
    expect(isLeaving()).toBe(true);
  });
});
