// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";

const screen = (width: number, height: number, seen = height) => {
  Object.assign(window, { innerWidth: width, innerHeight: height });
  Object.defineProperty(window, "visualViewport", { value: { offsetTop: 0, height: seen }, configurable: true });
  window.dispatchEvent(new Event("resize"));
};
const write = (on: boolean) => { document.body.innerHTML = "<input>"; if (on) document.querySelector("input")!.focus(); };

describe("the keyboard of the iPad", () => {
  beforeEach(() => { vi.resetModules(); write(false); });
  it("makes the page of the app lower, and is told from a bar over an attached keyboard", async () => {
    screen(834, 1194);
    const { keyboardOnScreen, seenBottom } = await import("./screen-keyboard");
    expect(keyboardOnScreen()).toBe(false);
    write(true);
    screen(834, 1125);
    expect(keyboardOnScreen(), "the bar").toBe(false);
    screen(834, 860);
    expect([keyboardOnScreen(), seenBottom()]).toEqual([true, 860]);
    screen(834, 1194);
    expect(keyboardOnScreen()).toBe(false);
  });
  it("lies over the page elsewhere", async () => {
    screen(834, 1194);
    const { keyboardOnScreen, seenBottom } = await import("./screen-keyboard");
    write(true);
    screen(834, 1194, 860);
    expect([keyboardOnScreen(), seenBottom()]).toEqual([true, 860]);
  });
  it("is not taken for a window which someone made lower, or which is turned", async () => {
    screen(834, 1194);
    const { keyboardOnScreen } = await import("./screen-keyboard");
    screen(834, 800);
    screen(1194, 834);
    write(true);
    expect(keyboardOnScreen()).toBe(false);
    screen(834, 800);
    expect(keyboardOnScreen()).toBe(false);
    screen(834, 500);
    expect(keyboardOnScreen()).toBe(true);
  });
});
