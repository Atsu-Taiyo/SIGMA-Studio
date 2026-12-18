#!/usr/bin/env node
// README の操作動画（`pnpm run docs:videos` が `tmp/docs-videos/` に撮った .webm）を、GitHub の
// README でそのまま再生される GIF にして `docs/images/videos/` に置く。
//
// GitHub はリポジトリ内の mp4 を README の中で再生しない（再生されるのは Web 画面からアップロードした
// 動画だけ）。GIF なら画像として表示され、リポジトリにあるので版と一緒に変わる。大きさを抑えるため、
// 幅 1200px・10 コマ/秒・128 色にし、1本 2 MB を超えたら止める。
//
// ffmpeg（PATH 上のもの）を使う。Playwright 同梱の ffmpeg は webm しか書けない。
//
//   node scripts/encode-docs-videos.mjs            # 撮った動画を全部
//   node scripts/encode-docs-videos.mjs shape-menu # 名前を指定
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const source = process.env.SIGMA_DOCS_VIDEOS_DIR ?? path.join(repo, "tmp/docs-videos");
const target = path.join(repo, "docs/images/videos");
const WIDTH = 1200;
const FPS = 10;
const LIMIT = 2 * 1024 * 1024;

try {
  execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
} catch {
  console.error("ffmpeg が見つかりません。PATH に ffmpeg を入れてから実行してください。");
  process.exit(1);
}

const wanted = process.argv.slice(2);
const names = existsSync(source)
  ? readdirSync(source).filter((file) => file.endsWith(".webm")).map((file) => file.slice(0, -".webm".length))
  : [];
const chosen = wanted.length ? wanted : names;
if (chosen.length === 0) {
  console.error(`${source} に動画がありません。先に pnpm --filter @sigma-studio/desktop run docs:videos を実行してください。`);
  process.exit(1);
}

mkdirSync(target, { recursive: true });
let failed = false;
for (const name of chosen) {
  const input = path.join(source, `${name}.webm`);
  if (!existsSync(input)) {
    console.error(`${input} がありません。`);
    failed = true;
    continue;
  }
  const output = path.join(target, `${name}.gif`);
  // One palette for the whole clip (the screen is mostly the same colours), drawn only where frames change.
  const filter = `fps=${FPS},scale=${WIDTH}:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle`;
  execFileSync("ffmpeg", ["-v", "error", "-y", "-i", input, "-vf", filter, "-loop", "0", output], { stdio: "inherit" });
  const { size } = statSync(output);
  const seconds = Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", input], { encoding: "utf8" }).trim());
  console.log(`${path.relative(repo, output)}  ${(size / 1024 / 1024).toFixed(2)} MB  ${seconds.toFixed(1)} 秒`);
  if (size > LIMIT) {
    console.error(`  ${name}.gif が 2 MB を超えました。動画を短くするか、映す範囲を狭めてください。`);
    failed = true;
  }
}
process.exit(failed ? 1 : 0);
