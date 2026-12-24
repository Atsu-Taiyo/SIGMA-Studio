import os from "node:os";
import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";
import { testPort } from "../../../desktop/tests/helpers/test-port.js";
import { web } from "./own-build.mjs";

function resolvePlaywrightWorkers(): number {
  const rawOverride = process.env.SIGMA_NOTE_PLAYWRIGHT_WORKERS ?? process.env.SIGMA_PLAYWRIGHT_WORKERS;
  if (rawOverride !== undefined && rawOverride.trim() !== "") {
    const parsed = Number.parseInt(rawOverride, 10);
    if (Number.isInteger(parsed) && parsed >= 1) return parsed;
  }
  if (process.env.CI && process.env.CI !== "0" && process.env.CI !== "false") {
    return 6;
  }
  const cores = Math.max(1, typeof os.availableParallelism === "function" ? os.availableParallelism() : os.cpus().length);
  const load1m = os.loadavg()[0] ?? 0;
  if (Number.isFinite(load1m) && load1m >= Math.max(4, cores * 0.75)) {
    return 1;
  }
  return 2;
}

const slow = !!process.env.SIGMA_NOTE_TEST_SLOW;
const port = Number(process.env.SIGMA_NOTE_TEST_PORT ?? testPort(slow ? `${web}#slow` : web));
/** The files of tests which the pull request adds or changes (`ipad.yml`). */
const changed = (process.env.SIGMA_NOTE_TESTS_CHANGED ?? "").split(" ").filter(Boolean).map(file => "**/" + file);
/** The bundle runs in WebKit, the engine of the iPad app. Run build-web.mjs first. */
export default defineConfig({
  testDir: ".",
  outputDir: fileURLToPath(new URL("../../../../test-results/ipad-browser/", import.meta.url)),
  timeout: slow ? 150_000 : 40_000,
  expect: { timeout: 8_000 },
  fullyParallel: true,
  workers: resolvePlaywrightWorkers(),
  reporter: "list",
  // In the CI a test which falls is run once more, and is named in the summary (`unsteady.md` tells until when). A new or
  // changed one is not: it has to be steady before it comes in.
  projects: process.env.CI && !slow ? [{ testIgnore: changed, retries: 1 }, ...changed.length ? [{ testMatch: changed, retries: 0 }] : []] : undefined,
  use: {
    ...devices["iPad Pro 11"],
    baseURL: `http://127.0.0.1:${port}`,
    locale: "ja-JP",
    screenshot: "only-on-failure",
  },
  webServer: {
    command: `node serve.mjs ${port}${slow ? " slow" : ""}`,
    cwd: fileURLToPath(new URL("./", import.meta.url)),
    url: `http://127.0.0.1:${port}`,
    reuseExistingServer: true,
  },
  globalSetup: "./own-build.mjs",
});
