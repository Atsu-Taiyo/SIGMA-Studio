import { defineConfig } from "@playwright/test";
import "./tests/electron/launch-defaults";

export default defineConfig({
  testDir: "./tests/layout-audit",
  testMatch: "*.audit.ts",
  timeout: 1_800_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  reporter: "list",
});
