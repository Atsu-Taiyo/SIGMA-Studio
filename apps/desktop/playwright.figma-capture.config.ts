import { defineConfig } from "@playwright/test";
import "./tests/electron/launch-defaults";

/**
 * 画面を Figma へ取り込むための層の記録を作る設定。検査ではないので `pnpm test` や CI には入れない。
 * 手順は `tests/figma-capture/README.md`。実行前に `pnpm run electron:prepare` が要る。
 * 記録はリポジトリ直下の `tmp/figma-capture/` に出る (git の対象外)。
 */
if (process.env.SIGMA_SHOW_WINDOW !== "1" && process.env.SIGMA_STUDIO_LAUNCH_HIDDEN !== "0") {
  process.env.SIGMA_BACKGROUND_TEST ??= "1";
  process.env.SIGMA_STUDIO_LAUNCH_HIDDEN ??= "1";
}

export default defineConfig({
  testDir: "./tests/figma-capture",
  testMatch: "*.capture.ts",
  timeout: 600_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  reporter: "list",
});
