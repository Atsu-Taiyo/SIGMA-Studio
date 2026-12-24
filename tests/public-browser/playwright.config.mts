import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";
import { testPort } from "../../apps/desktop/tests/helpers/test-port.js";

const port = testPort("react19");

export default defineConfig({
  testDir: ".",
  projects: [{ name: "react19" }],
  outputDir: fileURLToPath(new URL("../../test-results/public-browser/", import.meta.url)),
  timeout: 60_000,
  expect: { timeout: 10_000 },
  workers: 1,
  reporter: "list",
  use: {
    ...devices["Desktop Chrome"],
    baseURL: `http://127.0.0.1:${port}`,
    locale: "ja-JP",
    viewport: { width: 1440, height: 1000 },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: {
    // Exercise the public packages and example's production output, including
    // React 19 and emitted assets. Build the example before running this suite.
    command: `pnpm --filter @sigma-studio/editor-react19-example exec vite preview --host 127.0.0.1 --port ${port} --strictPort`,
    cwd: fileURLToPath(new URL("../../", import.meta.url)),
    url: `http://127.0.0.1:${port}`,
    reuseExistingServer: false,
    timeout: 30_000,
  },
});
