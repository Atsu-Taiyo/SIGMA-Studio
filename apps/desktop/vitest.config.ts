import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";
import { resolveVitestMaxWorkers, resolveVitestTestTimeout } from "../../scripts/test-concurrency.mjs";

export default defineConfig({
  test: {
    environment: "node",
    // DOM editors, parsers and real filesystem suites share the host. Bound
    // concurrency (and step down under high host load) so multiple local
    // worktrees do not thrash CPUs or turn the 5s timeout into noise.
    maxWorkers: resolveVitestMaxWorkers({ defaultMax: 4, busyMax: 2, overloadedMax: 1 }),
    testTimeout: resolveVitestTestTimeout({ defaultMs: 30_000 }),
    // Playwright の spec は vitest から見えてはいけない (test.describe が別実装で落ちる)。
    // tests/electron/** は Electron 実機スモーク (playwright.electron.config.ts)、
    // tests/cli/** は CLI の PDF 書き出し (playwright.cli.config.ts)。
    exclude: [...configDefaults.exclude, "tests/e2e/**", "tests/electron/**", "tests/cli/**"],
    globals: true,
    setupFiles: [fileURLToPath(new URL("./vitest.setup.ts", import.meta.url))],
  },
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  server: {
    fs: {
      allow: [fileURLToPath(new URL("../../", import.meta.url))],
    },
  },
});
