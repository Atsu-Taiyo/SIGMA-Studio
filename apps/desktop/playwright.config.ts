import { defineConfig, devices } from "@playwright/test";
import { testPort } from "./tests/helpers/test-port";

const externalBaseURL = process.env.SIGMA_STUDIO_E2E_BASE_URL;
const port = testPort("dev");
const baseURL = externalBaseURL ?? `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: "./tests/e2e",
  timeout: 60_000,
  expect: {
    timeout: 10_000,
  },
  fullyParallel: false,
  workers: 1,
  reporter: "list",
  use: {
    baseURL,
    // 表示言語を日本語に固定する。ブラウザのロケールを固定しないと、OSロケールが
    // en の環境 (CI / Linux) でアプリが英語UIで起動し、日本語をアサートしている
    // 既存 spec が一斉に落ちる。
    locale: "ja-JP",
    trace: "on-first-retry",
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
    // Whose checkout a running server shows cannot be told. SIGMA_STUDIO_E2E_BASE_URL names the one to test.
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
