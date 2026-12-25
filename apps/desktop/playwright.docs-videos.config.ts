import { defineConfig } from "@playwright/test";
import "./tests/electron/launch-defaults";

/**
 * README の操作動画を撮り直す設定。検査ではなく動画の生成なので、`pnpm test` や CI の検査には入れない。
 * 撮る動画は `tests/docs-shots/videos.ts`、手順は `tests/docs-shots/README.md`。
 *
 * 実行前に `pnpm run electron:prepare` が要る (配布版と同じ静的ビルドを撮る)。
 * 動画はリポジトリ直下の `tmp/docs-videos/` に出る (git の対象外)。
 */
if (process.env.SIGMA_SHOW_WINDOW !== "1" && process.env.SIGMA_STUDIO_LAUNCH_HIDDEN !== "0") {
  process.env.SIGMA_BACKGROUND_TEST ??= "1";
  process.env.SIGMA_STUDIO_LAUNCH_HIDDEN ??= "1";
}

export default defineConfig({
  testDir: "./tests/docs-shots",
  testMatch: "*.videos.ts",
  timeout: 300_000,
  expect: { timeout: 15_000 },
  use: { trace: "retain-on-failure" },
  fullyParallel: false,
  workers: 1,
  reporter: "list",
});
