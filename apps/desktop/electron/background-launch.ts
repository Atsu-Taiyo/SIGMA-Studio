export interface BackgroundLaunchInput {
  env?: Readonly<Record<string, string | undefined>>;
  argv?: readonly string[];
  isPackaged: boolean;
  platform?: NodeJS.Platform;
}

export interface BackgroundLaunchPolicy {
  /**
   * Automated test / headless verification mode (works for both unpackaged and packaged builds).
   * Keeps every window hidden (`show: false`), prevents OS focus/activation, hides macOS Dock
   * presence, and disables background rendering throttling so Playwright and screenshots work.
   */
  background: boolean;
  /**
   * Prevents windows from stealing OS focus on startup or re-activation.
   * Enabled in background mode and for unpackaged interactive dev launches (`electron:dev` / `electron:preview`).
   */
  openWindowsInactive: boolean;
  /**
   * macOS-only: switch activation policy to `accessory` and hide Dock presence in background mode.
   */
  hideFromDock: boolean;
}

export interface BackgroundLaunchAppLike {
  commandLine?: {
    appendSwitch(switchName: string, value?: string): void;
    getSwitchValue?(switchName: string): string;
  };
  setActivationPolicy?(policy: "regular" | "accessory" | "prohibited"): void;
  dock?: {
    hide?(): void;
  };
  on?(event: "browser-window-created", listener: (_event: unknown, window: BackgroundWindowLike) => void): void;
}

export interface BackgroundWindowLike {
  show?: () => void;
  showInactive?: () => void;
  focus?: () => void;
  restore?: () => void;
}

const DISABLED_FEATURE = "CalculateNativeWinOcclusion";

function hasArgFlag(argv: readonly string[], flag: string): boolean {
  return argv.some((arg) => arg === flag || arg === `${flag}=1` || arg === `${flag}=true`);
}

export function resolveBackgroundLaunchPolicy({
  env = process.env,
  argv = process.argv,
  isPackaged,
  platform = process.platform,
}: BackgroundLaunchInput): BackgroundLaunchPolicy {
  const explicitShow = env.SIGMA_SHOW_WINDOW === "1"
    || env.SIGMA_STUDIO_LAUNCH_HIDDEN === "0"
    || hasArgFlag(argv, "--show-window");

  const explicitSigmaBackground = env.SIGMA_HEADLESS === "1"
    || env.SIGMA_BACKGROUND_TEST === "1"
    || env.SIGMA_STUDIO_LAUNCH_HIDDEN === "1"
    || hasArgFlag(argv, "--headless")
    || hasArgFlag(argv, "--background-test");

  // Generic test-runner env vars (PLAYWRIGHT=1 / NODE_ENV=test) only activate background mode for
  // unpackaged builds so an installed user app is never hidden unexpectedly when those vars exist
  // in the user's shell environment.
  const unpackagedTestEnv = !isPackaged && (
    env.PLAYWRIGHT === "1"
    || env.NODE_ENV === "test"
  );

  const requestedBackground = !explicitShow && (explicitSigmaBackground || unpackagedTestEnv);

  return {
    background: requestedBackground,
    openWindowsInactive: requestedBackground || !isPackaged,
    hideFromDock: requestedBackground && platform === "darwin",
  };
}

/**
 * Merges `CalculateNativeWinOcclusion` into Chromium's `disable-features` switch without clobbering
 * any existing feature flags already passed on the command line.
 */
export function mergeDisabledFeaturesSwitch(existing: string | undefined): string {
  const features = (existing ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (!features.includes(DISABLED_FEATURE)) {
    features.push(DISABLED_FEATURE);
  }
  return features.join(",");
}

/**
 * Prevents a BrowserWindow created in background test mode from revealing itself or stealing OS focus
 * even if an IPC handler, protocol handler, or test calls `show()` / `focus()` / `restore()`.
 */
export function suppressBackgroundWindowActivation(window: BackgroundWindowLike): void {
  const noop = () => {};
  for (const method of ["show", "showInactive", "focus", "restore"] as const) {
    try {
      Object.defineProperty(window, method, { value: noop, configurable: true, writable: true });
    } catch {
      // Best-effort guard; main.ts already avoids calling these methods in background mode.
    }
  }
}

/**
 * Must be called synchronously at top-level BEFORE `app.whenReady()` so macOS never instantiates a
 * regular Dock icon or steals foreground activation during launch, and Chromium switches take effect.
 */
export function applyEarlyBackgroundLaunchSetup(
  appLike: BackgroundLaunchAppLike,
  policy: BackgroundLaunchPolicy,
): void {
  if (!policy.background) return;

  if (appLike.commandLine) {
    appLike.commandLine.appendSwitch("disable-background-timer-throttling");
    appLike.commandLine.appendSwitch("disable-renderer-backgrounding");
    appLike.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
    const existingFeatures = appLike.commandLine.getSwitchValue?.("disable-features");
    appLike.commandLine.appendSwitch("disable-features", mergeDisabledFeaturesSwitch(existingFeatures));
  }

  if (policy.hideFromDock) {
    try {
      appLike.setActivationPolicy?.("accessory");
    } catch {
      // Ignore on runtimes where activation policy cannot be changed yet.
    }
    try {
      appLike.dock?.hide?.();
    } catch {
      // Ignore if dock is not initialized before ready; re-applied on ready.
    }
  }

  appLike.on?.("browser-window-created", (_event, window) => {
    suppressBackgroundWindowActivation(window);
  });
}

/**
 * Called inside `app.whenReady()` as belt-and-suspenders on macOS so Dock presence remains hidden.
 */
export function applyReadyBackgroundLaunchSetup(
  appLike: BackgroundLaunchAppLike,
  policy: BackgroundLaunchPolicy,
): void {
  if (!policy.hideFromDock) return;
  try {
    appLike.dock?.hide?.();
  } catch {
    // Best-effort.
  }
}
