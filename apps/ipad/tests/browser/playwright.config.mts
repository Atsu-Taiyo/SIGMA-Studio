import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";
import { testPort } from "../../../desktop/tests/helpers/test-port.js";
import { web } from "./own-build.mjs";

const port = Number(process.env.SIGMA_NOTE_TEST_PORT ?? testPort(web));
/** The bundle runs in WebKit, the engine of the iPad app. Run build-web.mjs first. */
export default defineConfig({
  testDir: ".",
  outputDir: fileURLToPath(new URL("../../../../test-results/ipad-browser/", import.meta.url)),
  timeout: 40_000,
  expect: { timeout: 8_000 },
  fullyParallel: true,
  workers: 6,
  reporter: "list",
  use: {
    ...devices["iPad Pro 11"],
    baseURL: `http://127.0.0.1:${port}`,
    locale: "ja-JP",
    screenshot: "only-on-failure",
  },
  webServer: {
    command: `node serve.mjs ${port}`,
    cwd: fileURLToPath(new URL("./", import.meta.url)),
    url: `http://127.0.0.1:${port}`,
    reuseExistingServer: true,
  },
  globalSetup: "./own-build.mjs",
});
