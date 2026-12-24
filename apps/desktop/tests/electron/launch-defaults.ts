import { _electron } from "@playwright/test";

/** What every app of the desktop tests is started with. Loaded by `playwright.electron.config.ts`. */
const launch = _electron.launch.bind(_electron);

_electron.launch = (options) => {
  const args = options?.args ?? [];
  return launch({
    ...options,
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
};
