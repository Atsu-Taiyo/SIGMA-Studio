// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { onlyThePage } from "./only-the-page";

vi.mock("../region-capture/region-capture-client", () => ({ waitForNextPaint: async () => {} }));

/** Whether the marks and the bars are out of sight. */
const away = () => document.documentElement.hasAttribute("data-notebook-picture");
const taken = () => { window.dispatchEvent(new CustomEvent("sigma-picture-taken")); };

describe("only the page is seen while the app takes a picture of it", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { taken(); vi.useRealTimers(); });

  it("until the app has taken it", async () => {
    await onlyThePage();
    expect(away()).toBe(true);
    taken();
    expect(away()).toBe(false);
  });

  it("until some seconds have passed, should the app never say so", async () => {
    await onlyThePage();
    vi.advanceTimersByTime(4900);
    expect(away()).toBe(true);
    vi.advanceTimersByTime(200);
    expect(away()).toBe(false);
  });

  it("for as long as the next picture takes, also when that begins soon after one", async () => {
    await onlyThePage();
    vi.advanceTimersByTime(1000);
    taken();
    vi.advanceTimersByTime(3500);
    await onlyThePage();
    // By now the app would have left the first one unanswered.
    vi.advanceTimersByTime(1000);
    expect(away()).toBe(true);
    taken();
    expect(away()).toBe(false);
  });
});
