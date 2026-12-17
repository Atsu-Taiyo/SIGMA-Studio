import { execFile } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";
import {
  isSemver,
  readJson,
  syncPublicPackageVersions,
  writeJson,
} from "./sync-public-package-versions.mjs";

const runFile = promisify(execFile);

/** The repository whose pull request numbers count the releases. */
export const RELEASE_REPOSITORY = "Atsu-Taiyo/SIGMA-Studio";

const USAGE = [
  "使い方: pnpm run version:set pr [--pr <番号>] [--year <西暦>]",
  "        pnpm run version:set 0.<西暦>.<PR番号>",
  "        pnpm run version:set --verify",
  "",
  "Sigma Studio の版は 0.<西暦>.<PR番号> です（例: 0.2026.925）。",
  `PR番号は ${RELEASE_REPOSITORY} の最も新しい PR の番号（閉じた・マージ済みも含む）です。`,
  "pr を指定すると gh で最新の PR 番号を読み、西暦は日本時間の今年を使います。",
  "--pr・--year で手で指定もできます。新しい版は今の版より大きくなければ止めます。",
  "Sigma Studio本体(ルート + apps/desktop)と、npmへ公開する @sigma-studio/viewer /",
  "@sigma-studio/editor・その依存・example・pnpm-lockを同じ版にそろえます。",
  "--verify は今の版がこの形で、Microsoft Store の版（各項 65535 以下）にできることだけを確かめます。",
].join("\n");

/** Microsoft Store (MSIX/AppX) versions are four 16-bit parts; the release becomes 0.<year>.<pr>.0. */
const STORE_PART_MAX = 65535;
const RELEASE_VERSION = /^0\.([1-9]\d{3,4})\.([1-9]\d{0,4})$/u;

/** `0.<year>.<pr>` as numbers, or undefined when the version does not follow the scheme. */
export function parseReleaseVersion(version) {
  const match = typeof version === "string" ? RELEASE_VERSION.exec(version) : null;
  if (!match) return undefined;
  const year = Number(match[1]);
  const pr = Number(match[2]);
  return year <= STORE_PART_MAX && pr <= STORE_PART_MAX ? { year, pr } : undefined;
}

export function releaseVersion(year, pr) {
  const version = `0.${year}.${pr}`;
  if (!parseReleaseVersion(version)) {
    throw new Error(`版を作れません: 西暦 ${String(year)}・PR番号 ${String(pr)}（どちらも1以上 ${STORE_PART_MAX} 以下の整数）`);
  }
  return version;
}

/** Numeric order of x.y.z, the same order electron-updater, npm and the Store use for these versions. */
export function compareReleaseVersions(a, b) {
  const x = a.split(/[-+]/u)[0].split(".").map(Number);
  const y = b.split(/[-+]/u)[0].split(".").map(Number);
  for (let index = 0; index < 3; index += 1) {
    if (x[index] !== y[index]) return Math.sign(x[index] - y[index]);
  }
  return 0;
}

export function currentReleaseYear(now = new Date()) {
  return Number(new Intl.DateTimeFormat("en", { timeZone: "Asia/Tokyo", year: "numeric" }).format(now));
}

/** The newest pull request number, open or not; issues share the sequence but are not counted. */
export async function newestPullRequestNumber(repository = RELEASE_REPOSITORY) {
  let stdout;
  try {
    ({ stdout } = await runFile("gh", [
      "api", `repos/${repository}/pulls?state=all&sort=created&direction=desc&per_page=1`, "--jq", ".[0].number",
    ]));
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`gh で ${repository} の最新の PR 番号を読めませんでした。gh auth status を確かめるか、--pr <番号> を指定してください。\n${detail}`);
  }
  const number = Number(stdout.trim());
  if (!Number.isInteger(number) || number < 1) {
    throw new Error(`${repository} の最新の PR 番号を読めませんでした: ${stdout.trim()}`);
  }
  return number;
}

function positiveInteger(value, name) {
  if (value === undefined) return undefined;
  if (!/^[1-9]\d*$/u.test(value)) throw new Error(`${name} には1以上の整数を指定してください: ${value}`);
  return Number(value);
}

async function requestedVersion(requested, options) {
  if (requested === "pr") {
    const pr = positiveInteger(options.pr, "--pr") ?? await newestPullRequestNumber(options.repo);
    const year = positiveInteger(options.year, "--year") ?? currentReleaseYear();
    return releaseVersion(year, pr);
  }
  if (options.pr !== undefined || options.year !== undefined) {
    throw new Error(`--pr・--year は pr と一緒に指定してください。\n\n${USAGE}`);
  }
  if (parseReleaseVersion(requested)) return requested;
  throw new Error(`版の指定が不正です: ${String(requested)}\n\n${USAGE}`);
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      pr: { type: "string" },
      year: { type: "string" },
      repo: { type: "string" },
      verify: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log(USAGE);
    return;
  }

  const rootPackage = await readJson("package.json");
  const desktopPackage = await readJson("apps/desktop/package.json");
  const currentVersion = rootPackage.version;

  if (!isSemver(currentVersion)) {
    throw new Error(`ルートpackage.jsonのversionがsemverではありません: ${String(currentVersion)}`);
  }

  if (values.verify) {
    if (positionals.length) throw new Error(USAGE);
    if (!parseReleaseVersion(currentVersion)) {
      throw new Error(`版 ${currentVersion} が 0.<西暦>.<PR番号>（各項 ${STORE_PART_MAX} 以下）の形ではありません。pnpm run version:set pr で付け直してください。`);
    }
    await syncPublicPackageVersions({ checkOnly: true });
    console.log(`版 ${currentVersion} は 0.<西暦>.<PR番号> の形です（Store では ${currentVersion}.0）。`);
    return;
  }

  if (positionals.length !== 1) {
    console.log(USAGE);
    process.exit(1);
  }
  const version = await requestedVersion(positionals[0], values);
  if (compareReleaseVersions(version, currentVersion) <= 0) {
    throw new Error(`${version} は今の版 ${currentVersion} より大きくありません。自動更新・Store・npm は古い版や同じ版を受け付けません。`);
  }

  rootPackage.version = version;
  desktopPackage.version = version;
  await Promise.all([
    writeJson("package.json", rootPackage),
    writeJson("apps/desktop/package.json", desktopPackage),
  ]);

  await syncPublicPackageVersions();
  // 書き換え結果が公開時のCIチェックを通ることをその場で確かめる。
  await syncPublicPackageVersions({ checkOnly: true });

  console.log([
    `Sigma Studio ${currentVersion} -> ${version} へ更新しました。`,
    "  package.json / apps/desktop/package.json",
    "  packages/viewer/package.json / packages/editor/package.json",
    "  tests/fixtures/editor-react18/package.json / examples/editor-react19/package.json / pnpm-lock.yaml",
    "",
    "次の手順（docs/distribution.md の「版を決める」）:",
    `  git commit -am "Bump version to ${version}"`,
    "  PR を main へマージしてから",
    `  git tag v${version} && git push origin v${version}`,
    "",
    "タグ push でデスクトップ配布用のReleaseワークフローとnpm公開が走ります。",
  ].join("\n"));
}

const invokedDirectly = process.argv[1]
  && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  try {
    await main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
