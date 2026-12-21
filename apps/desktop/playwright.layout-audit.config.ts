import { defineConfig } from "@playwright/test";

process.env.SIGMA_STUDIO_LAUNCH_HIDDEN ??= "1";

export default defineConfig({
  testDir: "./tests/layout-audit",
  testMatch: "*.audit.ts",
  timeout: 1_800_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  reporter: "list",
});
