import { describe, expect, it, vi } from "vitest";
import {
  applyEarlyBackgroundLaunchSetup,
  applyReadyBackgroundLaunchSetup,
  mergeDisabledFeaturesSwitch,
  resolveBackgroundLaunchPolicy,
  suppressBackgroundWindowActivation,
  type BackgroundLaunchAppLike,
  type BackgroundWindowLike,
} from "./background-launch";

describe("resolveBackgroundLaunchPolicy", () => {
  it("keeps normal packaged launches visible and dock-enabled", () => {
    expect(resolveBackgroundLaunchPolicy({
      env: {},
      argv: ["/Applications/Sigma Studio.app/Contents/MacOS/Sigma Studio"],
      isPackaged: true,
      platform: "darwin",
    })).toEqual({
      background: false,
      openWindowsInactive: false,
      hideFromDock: false,
    });
  });

  it("keeps unpackaged interactive dev launches visible but non-focusing", () => {
    expect(resolveBackgroundLaunchPolicy({
      env: {},
      argv: ["electron", "."],
      isPackaged: false,
      platform: "darwin",
    })).toEqual({
      background: false,
      openWindowsInactive: true,
      hideFromDock: false,
    });
  });

  it.each([
    ["SIGMA_HEADLESS=1", { SIGMA_HEADLESS: "1" }, []],
    ["SIGMA_BACKGROUND_TEST=1", { SIGMA_BACKGROUND_TEST: "1" }, []],
    ["SIGMA_STUDIO_LAUNCH_HIDDEN=1", { SIGMA_STUDIO_LAUNCH_HIDDEN: "1" }, []],
    ["--headless flag", {}, ["--headless"]],
    ["--background-test flag", {}, ["--background-test"]],
  ])("enables full background mode for packaged macOS builds via explicit SIGMA %s", (_label, env, argv) => {
    expect(resolveBackgroundLaunchPolicy({
      env,
      argv: ["/Applications/Sigma Studio.app/Contents/MacOS/Sigma Studio", ...argv],
      isPackaged: true,
      platform: "darwin",
    })).toEqual({
      background: true,
      openWindowsInactive: true,
      hideFromDock: true,
    });
  });

  it.each([
    ["PLAYWRIGHT=1", { PLAYWRIGHT: "1" }],
    ["NODE_ENV=test", { NODE_ENV: "test" }],
  ])("ignores generic %s for packaged builds so user apps stay visible", (_label, env) => {
    expect(resolveBackgroundLaunchPolicy({
      env,
      argv: ["/Applications/Sigma Studio.app/Contents/MacOS/Sigma Studio"],
      isPackaged: true,
      platform: "darwin",
    })).toEqual({
      background: false,
      openWindowsInactive: false,
      hideFromDock: false,
    });
  });

  it.each([
    ["PLAYWRIGHT=1", { PLAYWRIGHT: "1" }],
    ["NODE_ENV=test", { NODE_ENV: "test" }],
  ])("enables background mode via %s when unpackaged", (_label, env) => {
    expect(resolveBackgroundLaunchPolicy({
      env,
      argv: ["electron", "."],
      isPackaged: false,
      platform: "darwin",
    })).toEqual({
      background: true,
      openWindowsInactive: true,
      hideFromDock: true,
    });
  });

  it("enables background mode without macOS dock hiding on Linux and Windows", () => {
    expect(resolveBackgroundLaunchPolicy({
      env: { SIGMA_BACKGROUND_TEST: "1" },
      argv: ["electron", "."],
      isPackaged: false,
      platform: "linux",
    })).toEqual({
      background: true,
      openWindowsInactive: true,
      hideFromDock: false,
    });
  });

  it.each([
    ["SIGMA_SHOW_WINDOW=1", { SIGMA_HEADLESS: "1", SIGMA_SHOW_WINDOW: "1" }, ["--headless"]],
    ["SIGMA_STUDIO_LAUNCH_HIDDEN=0", { SIGMA_BACKGROUND_TEST: "1", SIGMA_STUDIO_LAUNCH_HIDDEN: "0" }, []],
    ["--show-window flag", { PLAYWRIGHT: "1" }, ["--show-window"]],
  ])("allows explicit visible override via %s", (_label, env, argv) => {
    expect(resolveBackgroundLaunchPolicy({
      env,
      argv: ["electron", ".", ...argv],
      isPackaged: false,
      platform: "darwin",
    })).toEqual({
      background: false,
      openWindowsInactive: true,
      hideFromDock: false,
    });
  });
});

describe("mergeDisabledFeaturesSwitch", () => {
  it("appends CalculateNativeWinOcclusion without duplicating existing features", () => {
    expect(mergeDisabledFeaturesSwitch(undefined)).toBe("CalculateNativeWinOcclusion");
    expect(mergeDisabledFeaturesSwitch("Foo,Bar")).toBe("Foo,Bar,CalculateNativeWinOcclusion");
    expect(mergeDisabledFeaturesSwitch("Foo,CalculateNativeWinOcclusion,Bar")).toBe("Foo,CalculateNativeWinOcclusion,Bar");
  });
});

describe("applyEarlyBackgroundLaunchSetup", () => {
  it("configures Chromium switches, macOS accessory policy, dock hiding, and window guards", () => {
    const switches: Array<[string, string | undefined]> = [];
    const setActivationPolicy = vi.fn();
    const dockHide = vi.fn();
    let windowListener: ((_event: unknown, win: BackgroundWindowLike) => void) | undefined;

    const appLike: BackgroundLaunchAppLike = {
      commandLine: {
        appendSwitch: (name, value) => switches.push([name, value]),
        getSwitchValue: (name) => (name === "disable-features" ? "ExistingFeature" : ""),
      },
      setActivationPolicy,
      dock: { hide: dockHide },
      on: (_event, listener) => { windowListener = listener; },
    };

    const policy = resolveBackgroundLaunchPolicy({
      env: { SIGMA_HEADLESS: "1" },
      argv: [],
      isPackaged: true,
      platform: "darwin",
    });

    applyEarlyBackgroundLaunchSetup(appLike, policy);
    applyReadyBackgroundLaunchSetup(appLike, policy);

    expect(switches).toEqual([
      ["disable-background-timer-throttling", undefined],
      ["disable-renderer-backgrounding", undefined],
      ["disable-backgrounding-occluded-windows", undefined],
      ["disable-features", "ExistingFeature,CalculateNativeWinOcclusion"],
    ]);
    expect(setActivationPolicy).toHaveBeenCalledWith("accessory");
    expect(dockHide).toHaveBeenCalledTimes(2);

    const show = vi.fn();
    const showInactive = vi.fn();
    const focus = vi.fn();
    const restore = vi.fn();
    const win: BackgroundWindowLike = { show, showInactive, focus, restore };
    windowListener?.({}, win);
    win.show?.();
    win.showInactive?.();
    win.focus?.();
    win.restore?.();
    expect(show).not.toHaveBeenCalled();
    expect(showInactive).not.toHaveBeenCalled();
    expect(focus).not.toHaveBeenCalled();
    expect(restore).not.toHaveBeenCalled();
  });

  it("does nothing when background mode is inactive", () => {
    const appendSwitch = vi.fn();
    const setActivationPolicy = vi.fn();
    const dockHide = vi.fn();
    const on = vi.fn();
    const policy = resolveBackgroundLaunchPolicy({ env: {}, argv: [], isPackaged: false, platform: "darwin" });

    applyEarlyBackgroundLaunchSetup({
      commandLine: { appendSwitch },
      setActivationPolicy,
      dock: { hide: dockHide },
      on,
    }, policy);
    applyReadyBackgroundLaunchSetup({ dock: { hide: dockHide } }, policy);

    expect(appendSwitch).not.toHaveBeenCalled();
    expect(setActivationPolicy).not.toHaveBeenCalled();
    expect(dockHide).not.toHaveBeenCalled();
    expect(on).not.toHaveBeenCalled();
  });
});

describe("suppressBackgroundWindowActivation", () => {
  it("neutralizes show, showInactive, focus, and restore on a window", () => {
    const called: string[] = [];
    const win: BackgroundWindowLike = {
      show: () => called.push("show"),
      showInactive: () => called.push("showInactive"),
      focus: () => called.push("focus"),
      restore: () => called.push("restore"),
    };
    suppressBackgroundWindowActivation(win);
    win.show?.();
    win.showInactive?.();
    win.focus?.();
    win.restore?.();
    expect(called).toEqual([]);
  });
});
