import { defineConfig } from "@playwright/test";

/**
 * The CLI's PDF check (`tests/cli`). It runs the built `dist-cli/sigma.cjs` with an installed
 * headless Chromium; no Next dev server and no Electron.
 *
 * Its page images are compared with the desktop app's own baselines, so a PDF from the CLI is held
 * to what the app saves (`tests/electron/pdf-output-regression.spec.ts-snapshots`). This check never
 * writes them: a change to how PDFs look is accepted in the app's check, and the CLI follows.
 */
export default defineConfig({
  testDir: "./tests/cli",
  timeout: 120_000,
  snapshotPathTemplate: "{testDir}/../electron/pdf-output-regression.spec.ts-snapshots/{arg}{ext}",
  updateSnapshots: "none",
  expect: {
    timeout: 15_000,
  },
  fullyParallel: false,
  workers: 1,
  reporter: "list",
});
