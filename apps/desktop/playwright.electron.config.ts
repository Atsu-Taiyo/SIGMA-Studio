import { defineConfig } from "@playwright/test";
import "./tests/electron/closing-watch";
import { selectElectronTests } from "./tests/electron/groups";
import "./tests/electron/launch-defaults";

/**
 * Electron 実機スモーク専用の設定。**`playwright.config.ts` とは共有しない。**
 *
 * メニューの accelerator 所有権は **Electron を起動しないと 1 行も検証できない** —
 * Chromium 上の e2e はネイティブメニューが存在しないので、⌘Z を丸ごと奪われていても
 * 緑のままだった。それが今回のバグを長期化させた主因なので、検証手段を別に置く。
 *
 * `webServer` を持たないのが肝。ブラウザ側の設定は `next dev` を起こすが、Electron は
 * `out/index.html` を `file://` で読むので dev サーバは要らないし、起こすと port 3000 の
 * 取り合いになる。
 *
 * 実行前に `pnpm run electron:prepare` が要る (spec 側で存在確認して skip する)。
 * 既定の `pnpm test` / `pnpm run test:e2e` には**入れない** — 実ビルドを前提にするため。
 * CI に載せるなら Linux では `xvfb-run` が要る。
 *
 * 起動したアプリはバックグラウンド非表示 (`show: false` + macOS accessory policy + Dock 非表示) で
 * 始める。作業中のアプリの上に窓が出ず、フォーカスも奪わない。DOM フォーカスは CDP の
 * `Emulation.setFocusEmulationEnabled` で維持するため、操作とスクリーンショットはそのまま通る。
 * 様子を見たいときは `SIGMA_SHOW_WINDOW=1` または `SIGMA_STUDIO_LAUNCH_HIDDEN=0` で実行する。
 *
 * CI の組 (`tests/electron/groups.ts`) は `SIGMA_ELECTRON_GROUP` で選ぶ。無ければ、名前を付けたファイルを流す。
 */
if (process.env.SIGMA_SHOW_WINDOW !== "1" && process.env.SIGMA_STUDIO_LAUNCH_HIDDEN !== "0") {
  process.env.SIGMA_BACKGROUND_TEST ??= "1";
  process.env.SIGMA_STUDIO_LAUNCH_HIDDEN ??= "1";
}

const group = process.env.SIGMA_ELECTRON_GROUP;

export default defineConfig({
  ...(group ? selectElectronTests(group) : {}),
  testDir: "./tests/electron",
  globalSetup: "./tests/electron/secret-key-setup.ts",
  timeout: 120_000,
  // One baseline image for every OS: saved PDFs are meant to look the same everywhere, and the
  // images from the macOS and Windows runners were byte-identical. A difference between OSes is
  // then a failure to look at, not a second baseline to keep.
  snapshotPathTemplate: "{snapshotDir}/{testFileDir}/{testFileName}-snapshots/{arg}{ext}",
  expect: {
    timeout: 15_000,
  },
  // CI の `electron-smoke` は、落ちた試験を1回だけ流し直す。通っても原因を追えるよう、落ちた回のフォルダだけを残す
  // (docs/testing-strategy.md)。ほかの組は流し直さず、通った試験が書いた PDF や画像も使うので、全部を残す。
  preserveOutput: process.env.CI && group === "electron-smoke" ? "failures-only" : "always",
  use: { trace: "retain-on-failure", screenshot: "only-on-failure" },
  // 手元で1件だけ流すための `test.only` が残っていると、ほかの試験が黙って流れない。
  forbidOnly: Boolean(process.env.CI),
  fullyParallel: false,
  workers: 1,
  // CI は、どの試験が本当に動いたかを、この記録と `--list` の一覧で確かめる (scripts/check-electron-tests-ran.mjs)。
  reporter: process.env.PLAYWRIGHT_JSON_OUTPUT_FILE ? [["list"], ["json"]] : "list",
});
