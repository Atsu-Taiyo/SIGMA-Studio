// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { keepWindowDrawing } from "./keep-window-drawing";

const keepDrawing = vi.fn<(keep: boolean) => Promise<void>>();
const asked = () => keepDrawing.mock.calls.map(([keep]) => keep);

beforeEach(() => {
  vi.useFakeTimers();
  keepDrawing.mockReset().mockResolvedValue(undefined);
  Object.assign(window, { desktopAPI: { app: { keepDrawing } } });
});

afterEach(() => {
  vi.runAllTimers();
  Reflect.deleteProperty(window, "desktopAPI");
  vi.useRealTimers();
});

describe("keepWindowDrawing", () => {
  it("asks once for all who need it, and lets the window rest a moment after the last is done", () => {
    const first = keepWindowDrawing(), second = keepWindowDrawing();
    expect(asked()).toEqual([true]);
    first();
    vi.advanceTimersByTime(5_000);
    expect(asked()).toEqual([true]);
    second();
    // Pages read 0.35 s after they are ready may still be decorated until then.
    vi.advanceTimersByTime(500);
    expect(asked()).toEqual([true]);
    vi.advanceTimersByTime(1_000);
    expect(asked()).toEqual([true, false]);
  });

  it("does not switch back and forth when the work goes on at once", () => {
    keepWindowDrawing()();
    const again = keepWindowDrawing();
    vi.advanceTimersByTime(5_000);
    expect(asked()).toEqual([true]);
    again();
    vi.advanceTimersByTime(5_000);
    expect(asked()).toEqual([true, false]);
  });

  it("does nothing outside the desktop app", () => {
    Object.assign(window, { desktopAPI: { app: {} } });
    keepWindowDrawing()();
    Reflect.deleteProperty(window, "desktopAPI");
    keepWindowDrawing()();
    vi.advanceTimersByTime(5_000);
    expect(asked()).toEqual([]);
  });

  it("does not fail when the app refuses", async () => {
    // Not a mock: a mock handles the rejection itself, and an unhandled one is what fails this run.
    const refused: boolean[] = [];
    const refuse = (keep: boolean) => { refused.push(keep); return Promise.reject(new Error("TRUSTED_RENDERER_REQUIRED")); };
    Object.assign(window, { desktopAPI: { app: { keepDrawing: refuse } } });
    keepWindowDrawing()();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(refused).toEqual([true, false]);
  });
});
