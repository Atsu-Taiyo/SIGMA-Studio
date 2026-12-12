import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";
import config from "./playwright.config.mjs";

/**
 * viewer の流す形の HTML (`@sigma-studio/viewer/server`) と紙面 (`SigmaDocViewer`) を Chromium・WebKit・Firefox で
 * 開く検査。手元の Mac で流す (CI の `test:public-browser` は同じ spec を Chromium でだけ流す)。紙面は見本のページで
 * 開くので、`playwright.config.mts` と同じ見本のサーバーを立てる。先に `pnpm run editor:example:build` が要る。
 */
export default defineConfig({
  testDir: ".",
  testMatch: ["**/flow-*.spec.ts", "**/paper-*.spec.ts"],
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "webkit", use: { ...devices["Desktop Safari"] } },
    { name: "firefox", use: { ...devices["Desktop Firefox"] } },
  ],
  outputDir: fileURLToPath(new URL("../../test-results/public-browser-engines/", import.meta.url)),
  timeout: 60_000,
  expect: { timeout: 10_000 },
  workers: 1,
  reporter: "list",
  use: {
    baseURL: config.use?.baseURL,
    locale: "ja-JP",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: config.webServer,
});
