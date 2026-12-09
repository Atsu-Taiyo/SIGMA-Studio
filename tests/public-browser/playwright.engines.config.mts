import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";

/**
 * 流す形の HTML (`@sigma-studio/viewer/server`) を Chromium・WebKit・Firefox で開く検査。手元の Mac で流す
 * (CI の `test:public-browser` は同じ spec を Chromium でだけ流す)。サーバーの HTML を `setContent` で
 * 読むだけなので、見本のサーバーは立てない。先に `pnpm run viewer:build` が要る。
 */
export default defineConfig({
  testDir: ".",
  testMatch: /flow-.*\.spec\.ts$/,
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
    locale: "ja-JP",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
});
