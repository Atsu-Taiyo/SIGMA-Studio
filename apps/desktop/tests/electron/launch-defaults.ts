import { _electron, type ElectronApplication, type Page } from "@playwright/test";

/**
 * Shared Electron launch defaults for Playwright test suites.
 * Loaded by `playwright.electron.config.ts`, `playwright.config.ts`, and capture/audit configs.
 *
 * - On a Mac the app starts in the background, so it never shows a window or a Dock icon and never takes the focus from
 *   the user's work (pass `SIGMA_SHOW_WINDOW=1` or `SIGMA_STUDIO_LAUNCH_HIDDEN=0` to show the window). Only on a Mac: on
 *   Linux and Windows a hidden window draws several times more slowly, and the tests of CI ran out of time.
 * - Enables Chromium CDP `Emulation.setFocusEmulationEnabled` on every window of a hidden app so DOM focus
 *   (`document.hasFocus()`, `:focus`, focus events) works identically without OS window activation.
 */
const INSTALLED_KEY = Symbol.for("sigma.electron.launchDefaultsInstalled");

function startsInBackground(optionsEnv?: Record<string, string>): boolean {
  return process.platform === "darwin"
    && [optionsEnv, process.env].every((env) => env?.SIGMA_SHOW_WINDOW !== "1" && env?.SIGMA_STUDIO_LAUNCH_HIDDEN !== "0");
}

// Also for an app which a test starts without `_electron.launch`: it takes the environment of the test.
if (startsInBackground()) {
  process.env.SIGMA_BACKGROUND_TEST ??= "1";
  process.env.SIGMA_STUDIO_LAUNCH_HIDDEN ??= "1";
}

function buildLaunchEnv(optionsEnv: Record<string, string> | undefined, background: boolean): Record<string, string> {
  const env: Record<string, string> = optionsEnv
    ? { ...optionsEnv }
    : Object.fromEntries(
      Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
    );
  if (background) {
    env.SIGMA_HEADLESS ??= "1";
    env.SIGMA_BACKGROUND_TEST ??= "1";
    env.SIGMA_STUDIO_LAUNCH_HIDDEN ??= "1";
    env.PLAYWRIGHT ??= "1";
  }
  return env;
}

function attachBackgroundFocusEmulation(app: ElectronApplication): void {
  const emulatedPages = new WeakSet<Page>();
  const pendingEmulations = new WeakMap<Page, Promise<void>>();

  const ensureFocusEmulation = (page: Page): Promise<void> => {
    const existing = pendingEmulations.get(page);
    if (existing) return existing;
    if (emulatedPages.has(page)) return Promise.resolve();
    emulatedPages.add(page);

    const task = (async () => {
      try {
        const cdp = await page.context().newCDPSession(page);
        const applyFocus = () => cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {});
        await applyFocus();
        page.on("framenavigated", (frame) => {
          if (frame === page.mainFrame()) void applyFocus();
        });
        // Prevent tests calling `page.bringToFront()` from raising the hidden OS window on macOS;
        // re-assert Chromium focus emulation instead so DOM focus stays active in the background.
        page.bringToFront = async () => {
          await applyFocus();
        };
        page.once("close", () => {
          void cdp.detach().catch(() => {});
        });
      } catch {
        // Page closed before CDP attached or target does not expose Emulation domain.
      }
    })();

    pendingEmulations.set(page, task);
    return task;
  };

  for (const page of app.windows()) {
    void ensureFocusEmulation(page);
  }
  app.on("window", (page) => {
    void ensureFocusEmulation(page);
  });

  const origFirstWindow = app.firstWindow.bind(app);
  app.firstWindow = async (...args) => {
    const page = await origFirstWindow(...args);
    await ensureFocusEmulation(page);
    return page;
  };

  const origWaitForEvent = app.waitForEvent.bind(app);
  app.waitForEvent = (async (event: string, optionsOrPredicate?: unknown) => {
    const result = await (origWaitForEvent as (name: string, opts?: unknown) => Promise<unknown>)(event, optionsOrPredicate);
    if (event === "window" && result && typeof result === "object" && "context" in result) {
      await ensureFocusEmulation(result as Page);
    }
    return result;
  }) as typeof app.waitForEvent;
}

const launcherRecord = _electron as unknown as Record<symbol, boolean>;
if (!launcherRecord[INSTALLED_KEY]) {
  launcherRecord[INSTALLED_KEY] = true;
  const launch = _electron.launch.bind(_electron);

  _electron.launch = async (options) => {
    const args = options?.args ?? [];
    const background = startsInBackground(options?.env);
    const app = await launch({
      ...options,
      env: buildLaunchEnv(options?.env, background),
      args: [
        // First, because a test may start a small program of its own that reads its arguments by their place.
        ...args,
        // The tests read Japanese. With a new profile the app takes the language of the machine, so a test written on a
        // Japanese Mac passes there and finds no button on the CI machines, which are English. A test about the language
        // passes `--lang` itself.
        ...(args.some((arg) => arg.startsWith("--lang=")) ? [] : ["--lang=ja"]),
        // 3D figures need WebGL, and the Linux machines of CI have no graphics card. Playwright passes this switch itself,
        // but not when a test names the program to start, as those that need the real key storage of Linux do.
        ...(process.platform === "linux" ? ["--enable-unsafe-swiftshader"] : []),
      ],
    });
    if (background) {
      attachBackgroundFocusEmulation(app);
    }
    return app;
  };
}
