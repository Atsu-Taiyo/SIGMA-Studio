import { describe, expect, it, vi } from "vitest";

import { createRendererCrashRecovery, REPEATED_CRASH_WINDOW_MS } from "./renderer-crash-recovery";

const EDITOR = "file:///app/out/index.html";
const NOTICE = "file:///app/out/recovery.html";
const flush = () => new Promise<void>(resolve => setTimeout(resolve));

function setup() {
  const state = { closing: false, now: 1_000 };
  const ports = {
    loadNotice: vi.fn(async () => undefined as unknown),
    showFallback: vi.fn(async () => true),
    reopen: vi.fn(async () => undefined as unknown),
    closeWindow: vi.fn(),
  };
  const recovery = createRendererCrashRecovery({
    ...ports,
    isClosing: () => state.closing,
    isNoticeUrl: url => url.startsWith(NOTICE),
    now: () => state.now,
    defer: run => run(),
  });
  return { state, recovery, ...ports };
}

describe("renderer crash recovery", () => {
  it("shows the notice and never reopens by itself", async () => {
    const { recovery, loadNotice, reopen, showFallback } = setup();
    recovery.processGone(EDITOR);
    recovery.navigated(NOTICE);
    await flush();
    expect(loadNotice).toHaveBeenCalledExactlyOnceWith({ repeated: false, crashedUrl: EDITOR });
    expect(recovery.isShowingNotice()).toBe(true);
    expect(reopen).not.toHaveBeenCalled();
    expect(showFallback).not.toHaveBeenCalled();
    recovery.navigated(EDITOR);
    expect(recovery.isShowingNotice()).toBe(false);
  });

  it("tells a crash right after reopening from a later one", () => {
    const { state, recovery, loadNotice } = setup();
    recovery.processGone(EDITOR);
    recovery.navigated(EDITOR);
    state.now += REPEATED_CRASH_WINDOW_MS - 1;
    recovery.processGone(EDITOR);
    expect(loadNotice).toHaveBeenLastCalledWith({ repeated: true, crashedUrl: EDITOR });
    recovery.navigated(EDITOR);
    state.now += REPEATED_CRASH_WINDOW_MS;
    recovery.processGone(EDITOR);
    expect(loadNotice).toHaveBeenLastCalledWith({ repeated: false, crashedUrl: EDITOR });
  });

  it("stays out of a window that is closing, also when closing starts before the notice loads", () => {
    const { state, recovery, loadNotice } = setup();
    state.closing = true;
    recovery.processGone(EDITOR);
    expect(loadNotice).not.toHaveBeenCalled();

    let run = () => {};
    const late = vi.fn(async () => undefined);
    let closing = false;
    createRendererCrashRecovery({
      isClosing: () => closing, isNoticeUrl: () => false, loadNotice: late, showFallback: async () => true,
      reopen: async () => undefined, closeWindow: () => {}, defer: deferred => { run = deferred; },
    }).processGone(EDITOR);
    closing = true;
    run();
    expect(late).not.toHaveBeenCalled();
  });

  it.each([
    ["the notice's own process is gone", (s: ReturnType<typeof setup>) => { s.recovery.processGone(EDITOR); s.recovery.processGone(NOTICE); }],
    ["the notice cannot be loaded", (s: ReturnType<typeof setup>) => { s.loadNotice.mockRejectedValueOnce(new Error("ERR_FAILED")); s.recovery.processGone(EDITOR); }],
  ])("asks once without a page when %s", async (_name, fail) => {
    const context = setup();
    fail(context);
    await flush();
    expect(context.loadNotice).toHaveBeenCalledTimes(1);
    expect(context.showFallback).toHaveBeenCalledTimes(1);
    expect(context.reopen).toHaveBeenCalledTimes(1);
    expect(context.recovery.isShowingNotice()).toBe(false);
    context.recovery.processGone(EDITOR);
    expect(context.loadNotice).toHaveBeenLastCalledWith({ repeated: true, crashedUrl: EDITOR });
  });

  it("closes the window when the fallback is declined", async () => {
    const { recovery, showFallback, reopen, closeWindow } = setup();
    showFallback.mockResolvedValue(false);
    recovery.processGone(EDITOR);
    recovery.processGone(NOTICE);
    await flush();
    expect(closeWindow).toHaveBeenCalledTimes(1);
    expect(reopen).not.toHaveBeenCalled();
  });
});
