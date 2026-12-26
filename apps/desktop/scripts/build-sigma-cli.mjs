import { generate, parse, walk } from "@eslint/css-tree";
import { build } from "esbuild";
import { createHash } from "node:crypto";
import { appendFile, readdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { releaseCollaborationDefaults } from "./collaboration-build-config.mjs";
import { collectPrintAssets, packPrintAssets, PRINT_ARCHIVE_PREFIX, PRINT_ARCHIVE_SUFFIX } from "./sigma-print-assets.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);
const addonName = "fs-native-extensions.node";

async function readOfficialSkills() {
  const skillsRoot = path.join(root, "electron", "official-skills");
  const entries = (await readdir(skillsRoot, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  const pairs = await Promise.all(entries.map(async (directory) => [
    `${directory}/SKILL.md`,
    await readFile(path.join(skillsRoot, directory, "SKILL.md"), "utf8"),
  ]));
  return Object.fromEntries(pairs);
}

/** git がファイルに付ける内容ハッシュ。共有サーバーの `GET /contract` もこの形で返す。 */
export function gitBlobHash(content) {
  return createHash("sha1").update(`blob ${content.length}\0`).update(content).digest("hex");
}

/**
 * この CLI を作ったアプリのファイルの内容ハッシュ (`apps/desktop` からのパスごと)。CLI は、サーバーが実行している
 * ファイルをこれと比べて互換を確かめる (`cli/server-contract.ts`)。どのファイルを比べるかはサーバーが決めるので、
 * サーバーが写しを取るフォルダ (非公開リポの `sync-public-worker-sources.mjs`) のソースをすべて入れる。
 */
export async function contractFiles(desktopRoot = root) {
  const files = (await Promise.all(["src", "electron/proposals"].map(async (folder) =>
    (await readdir(path.join(desktopRoot, folder), { recursive: true, withFileTypes: true }))
      .filter((entry) => entry.isFile() && /\.(?:ts|tsx|json)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name))
      .map((entry) => path.relative(desktopRoot, path.join(entry.parentPath, entry.name)).split(path.sep).join("/")),
  ))).flat().sort();
  const hashes = {};
  for (const file of files) hashes[file] = gitBlobHash(await readFile(path.join(desktopRoot, file)));
  return hashes;
}

/**
 * `dist-cli/sigma.cjs` を束ねる esbuild の設定。テスト (`cli/sigma.test.ts`) も同じ設定で束ね、
 * vitest の外で動く CLI の検査を確かめる。`printArchive` は PDF の表示部品を詰めたもの (無ければ null) で、
 * 束ねたあと `sigma.cjs` の末尾に足す。
 */
export async function sigmaCliBuildOptions(printArchive = null) {
  const playwrightVersion = JSON.parse(await readFile(require.resolve("playwright-core/package.json"), "utf8")).version;
  const lockPackage = path.dirname(require.resolve("fs-native-extensions/package"));
  const nativeTargets = ["linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64"];
  const nativeAddons = Object.fromEntries(await Promise.all(nativeTargets.map(async (target) => [
    target,
    await readFile(path.join(lockPackage, "prebuilds", target, addonName), "base64"),
  ])));
  const officialSkills = await readOfficialSkills();
  return {
    entryPoints: [path.join(root, "cli/sigma-main.ts")],
    outfile: path.join(root, "dist-cli/sigma.cjs"),
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node24",
    // These are loaded on demand by desktop attachment/image tools. The portable
    // bundle has no desktop run attachments or Codex-generated image directory.
    external: ["@napi-rs/canvas", "pdfjs-dist"],
    // `mathlive` は package.json の exports の `node` 条件で DOM を使わない SSR 版に解決される。
    // 書き込みの TeX 検査は、これで画面と同じ MathLive を使う (別物へ差し替えると検査が外れる)。
    alias: {
      "@": path.join(root, "src"),
    },
    define: {
      __SIGMA_CLI_SKILL__: JSON.stringify(await readFile(path.join(root, "cli/skill/SKILL.md"), "utf8")),
      __SIGMA_CLI_OFFICIAL_SKILLS__: JSON.stringify(officialSkills),
      __SIGMA_CLI_COLLABORATION_URL__: JSON.stringify(process.env.SIGMA_COLLABORATION_URL?.trim() || null),
      // Google sign-in for `account delete` (the publishable key is public, like the app's).
      __SIGMA_CLI_SUPABASE_URL__: JSON.stringify(process.env.SIGMA_SUPABASE_URL?.trim() || null),
      __SIGMA_CLI_SUPABASE_ANON_KEY__: JSON.stringify(process.env.SIGMA_SUPABASE_ANON_KEY?.trim() || null),
      __SIGMA_CLI_CONTRACT_FILES__: JSON.stringify(await contractFiles()),
      __SIGMA_CLI_PLAYWRIGHT_VERSION__: JSON.stringify(playwrightVersion),
      __SIGMA_CLI_PRINT_ARCHIVE__: JSON.stringify(printArchive ? {
        length: printArchive.length,
        sha256: createHash("sha256").update(printArchive).digest("hex"),
        prefix: PRINT_ARCHIVE_PREFIX,
        suffix: PRINT_ARCHIVE_SUFFIX,
      } : null),
    },
    plugins: [{
      name: "sigma-cli-native-lock",
      setup(builder) {
        builder.onLoad({ filter: /[\\/]fs-native-extensions[\\/]binding\.js$/ }, () => ({
          // Use the same N-API binding as the desktop store on both Linux and macOS.
          // The OS needs the file during dlopen; the private temporary directory can go away immediately after.
          contents: `
const { mkdtempSync, rmSync, writeFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const { tmpdir } = require("node:os");
const { dirname, join } = require("node:path");
const runtimeRequire = createRequire(__filename);

const nativeAddons = ${JSON.stringify(nativeAddons)};
const targetKey = process.platform + "-" + process.arch;
const addon = nativeAddons[targetKey];
if (addon) {
  const directory = mkdtempSync(join(tmpdir(), "sigma-cli-native-"));
  try {
    const file = join(directory, ${JSON.stringify(addonName)});
    writeFileSync(file, Buffer.from(addon, "base64"), { flag: "wx", mode: 0o600 });
    module.exports = runtimeRequire(file);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
} else if (process.platform === "linux" || process.platform === "darwin") {
  throw new Error("SIGMA CLI supports Linux and macOS on x64 and arm64");
} else {
  const lockPackage = dirname(runtimeRequire.resolve("fs-native-extensions/package"));
  module.exports = runtimeRequire(join(lockPackage, "binding.js"));
}
`,
          loader: "js",
        }));
      },
    }],
  };
}

// The standalone viewer supplies its own math fonts but relies on its host for body
// faces. In the CLI the host is the print archive, not the machine running Chromium.
// Keep the subset ranges and weights, sharing the existing WOFF2 files. Importing
// the entire desktop stylesheet would also apply its resets and app-only selectors.
export function flowFontCss(printFiles) {
  const families = new Set(["M PLUS 1p", "Noto Serif JP", "Noto Sans Symbols", "STIX Two Math"]);
  const found = new Set();
  const paths = new Set(printFiles.map(file => file.path));
  const rules = new Set();
  for (const file of printFiles) {
    if (!file.path.endsWith(".css") || !file.bytes.includes("@font-face")) continue;
    walk(parse(file.bytes.toString("utf8")), {
      visit: "Atrule",
      enter(rule) {
        if (rule.name !== "font-face" || !rule.block) return;
        const family = rule.block.children.toArray().find(node => node.property === "font-family");
        const name = family && generate(family.value).replace(/^"|"$/g, "");
        if (!families.has(name)) return;
        let available = false;
        walk(rule, {
          visit: "Url",
          enter(url) {
            // The desktop export can refer to media relative to the HTML entry
            // (assetPrefix) or, after static-assets.mjs, relative to the chunk.
            const base = /^(?:\.\/)?_next\/static\/media\//.test(url.value) ? "/" : path.posix.dirname(file.path);
            url.value = path.posix.resolve("/", base, url.value);
            const [target] = url.value.slice(1).split(/[?#]/);
            if (target.endsWith(".woff2") && paths.has(target)) available = true;
          },
        });
        if (!available) throw new Error(`流し表示の書体 ${name} の WOFF2 が見つかりません: ${file.path}`);
        found.add(name);
        rules.add(generate(rule));
      },
    });
  }
  for (const family of families) {
    if (!found.has(family)) throw new Error(`流し表示の書体が見つかりません: ${family}`);
  }
  return [...rules].join("\n");
}

async function flowAssets(printFiles) {
  // The CLI build options and the missing-print-assets check work without a viewer checkout.
  const { createBuildOptions, runtimeAliases } = await import("../../../packages/viewer/scripts/build-options.mjs");
  const { buildViewerStyles } = await import("../../../packages/viewer/scripts/build.mjs");
  const options = createBuildOptions();
  const { outputFiles } = await build({
    // One file for the print page, so MathLive goes in from node_modules, not as the package's `#mathlive`.
    ...options, alias: runtimeAliases, entryPoints: { flow: options.entryPoints.server }, external: [], write: false,
    format: "iife", globalName: "SigmaFlow", splitting: false,
  });
  const styles = await buildViewerStyles();
  const css = styles.find(file => file.path === path.join(options.outdir, "styles.css"));
  css.contents = Buffer.concat([css.contents, Buffer.from(flowFontCss(printFiles))]);
  return [...outputFiles, ...styles].filter(file => !/\.(woff|ttf|eot)$/.test(file.path))
    .map(file => ({ path: "flow/" + path.relative(options.outdir, file.path).split(path.sep).join("/"), bytes: Buffer.from(file.contents) }));
}

// `import.meta.main` (Node 24.2+): a path comparison misses a script run through a symbolic link, since
// import.meta.url resolves the link while process.argv[1] keeps it.
if (import.meta.main) {
  // A distributed CLI connects and signs in (`account delete`) with the app's public settings. With
  // SIGMA_STUDIO_REQUIRE_COLLABORATION_CONFIG=true, as the desktop release build, fail before building
  // one without them (docs/sigma-cli.md「配布方法」).
  try {
    const release = releaseCollaborationDefaults(process.env);
    if (release) Object.assign(process.env, release);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
  // `--require-pdf` (CI and anything distributed): fail instead of building a CLI that cannot print.
  const requirePdf = process.argv.includes("--require-pdf");
  // The renderer's static build: `next build` with NEXT_PUBLIC_TARGET=desktop, as electron:prepare runs it.
  const printFiles = collectPrintAssets(path.join(root, "out"));
  if (!printFiles && requirePdf) {
    console.error("out/print.html がありません。先に NEXT_PUBLIC_TARGET=desktop で next build を実行してください。");
    process.exit(1);
  }
  if (printFiles) printFiles.push(...await flowAssets(printFiles));
  const printArchive = printFiles && packPrintAssets(printFiles).toString("base64");
  if (printArchive) {
    const raw = printFiles.reduce((total, file) => total + file.bytes.length, 0);
    console.error(`PDF の表示部品を同梱: ${printFiles.length} files, ${(raw / 1e6).toFixed(1)} MB → ${(printArchive.length / 1e6).toFixed(1)} MB (Brotli + Base64)`);
  }
  const options = await sigmaCliBuildOptions(printArchive || null);
  await build(options);
  if (printArchive) await appendFile(options.outfile, PRINT_ARCHIVE_PREFIX + printArchive + PRINT_ARCHIVE_SUFFIX);
}
