// Makes the app's startup record late in every Electron spec, to check that a spec does not count on it:
//
//   NODE_OPTIONS="--require ./tests/electron/startup-delay/add-to-launch.cjs" \
//     pnpm exec playwright test -c playwright.electron.config.ts --retries=0 tests/electron/<name>.spec.ts
//
// Run it from apps/desktop. Set HOLD_STARTUP_SAVE_LOG=<file> to log what was held and for how long.
// hold-startup-save.cjs describes the delay. A spec that creates a material and reloads to show it fails
// here; one that opens it with openMaterial (open-material.ts) passes. Not part of any CI job.
//
// This file loads into the Playwright test process. Playwright drops NODE_OPTIONS when it starts Electron,
// so the delay goes in the way Playwright passes its own loader: `-r <file>`.
if (!process.versions.electron) {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- loaded with --require / -r, which takes CommonJS.
  const path = require("node:path");
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- loaded with --require / -r, which takes CommonJS.
  const Module = require("node:module");
  const hold = path.join(__dirname, "hold-startup-save.cjs");
  const load = Module._load;
  const patched = new WeakSet();
  Module._load = function (...args) {
    const exported = load.apply(this, args);
    const electron = exported && exported._electron;
    if (electron && typeof electron.launch === "function" && !patched.has(electron)) {
      patched.add(electron);
      const launch = electron.launch.bind(electron);
      electron.launch = (options = {}) => launch({ ...options, args: ["-r", hold, ...(options.args ?? [])] });
    }
    return exported;
  };
  // A test worker (Playwright forks it from workerProcessEntry.js) starts no more Playwright processes.
  // Take the delay out of NODE_OPTIONS there, so what a test starts itself (a second app instance, a
  // script) gets the environment it gets without the delay.
  if (/[\\/]workerProcessEntry\.js$/.test(process.argv[1] ?? "")) {
    const rest = (process.env.NODE_OPTIONS ?? "").replace(/--require[= ]+\S*add-to-launch\.cjs/, "").trim();
    if (rest) process.env.NODE_OPTIONS = rest;
    else delete process.env.NODE_OPTIONS;
  }
}
