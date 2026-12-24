import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";

const configDir = fileURLToPath(new URL(".", import.meta.url));
export function publicBrowserPort(server: string): number {
  return 20_000 + createHash("sha256").update(`${configDir}\n${server}`).digest().readUInt32BE() % 10_000;
}

const port = Number(process.env.SIGMA_PUBLIC_BROWSER_PORT ?? publicBrowserPort("public-browser-react19"));
const baseURL = `http://127.0.0.1:${port}`;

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
    baseURL,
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
    url: baseURL,
    reuseExistingServer: false,
    timeout: 30_000,
  },
});
