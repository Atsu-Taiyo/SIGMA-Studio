import { defineConfig, devices } from "@playwright/test";
import "./tests/electron/launch-defaults";
import { testPort } from "./tests/helpers/test-port";

if (process.env.SIGMA_SHOW_WINDOW !== "1" && process.env.SIGMA_STUDIO_LAUNCH_HIDDEN !== "0") {
  process.env.SIGMA_BACKGROUND_TEST ??= "1";
  process.env.SIGMA_STUDIO_LAUNCH_HIDDEN ??= "1";
}

const externalBaseURL = process.env.SIGMA_STUDIO_E2E_BASE_URL;
const port = Number(process.env.SIGMA_STUDIO_E2E_PORT ?? testPort("desktop-e2e"));
const baseURL = externalBaseURL ?? `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: "./tests/e2e",
  timeout: 60_000,
  expect: {
    timeout: 10_000,
  },
  // 手元で1件だけ流すための `test.only` が残っていると、ほかの試験が黙って流れない。
  forbidOnly: Boolean(process.env.CI),
  fullyParallel: false,
  workers: 1,
  reporter: "list",
  // CI は落ちた試験を1回だけ流し直す。通っても原因を追えるよう、落ちた回のフォルダだけを残す (tests/e2e/unsteady.md)。
  preserveOutput: process.env.CI ? "failures-only" : "always",
  use: {
    baseURL,
    // 表示言語を日本語に固定する。ブラウザのロケールを固定しないと、OSロケールが
    // en の環境 (CI / Linux) でアプリが英語UIで起動し、日本語をアサートしている
    // 既存 spec が一斉に落ちる。
    locale: "ja-JP",
    // CI では、流し直した回ではなく、落ちた1回目を記録する。動画は、全部の試験で撮ると重いので外す。
    // 手元は変えない。速さを測る試験の数に響く。
    trace: process.env.CI ? { mode: "retain-on-first-failure", screenshots: false } : "on-first-retry",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  webServer: externalBaseURL ? undefined : {
    command: `pnpm run dev --hostname 127.0.0.1 --port ${port}`,
    url: baseURL,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
