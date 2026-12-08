import { defineConfig } from "@playwright/test";

/**
 * The CLI's PDF check (`tests/cli`). It runs the built `dist-cli/sigma.cjs` with an installed
 * headless Chromium; no Next dev server and no Electron.
 *
 * Its PDFs are compared with the desktop app's editor screen for the same materials
 * (`tests/cli/pdf-reference`), which the app's own PDF is held to as well. This check never
 * writes them: they are captured from the app (`tests/electron/cli-pdf-reference.spec.ts`).
 */
export default defineConfig({
  testDir: "./tests/cli",
  timeout: 120_000,
  expect: {
    timeout: 15_000,
  },
  fullyParallel: false,
  workers: 1,
  reporter: "list",
});
