import { build } from "esbuild";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);
const addonName = "fs-native-extensions.node";

/**
 * `dist-cli/sigma.cjs` を束ねる esbuild の設定。テスト (`cli/sigma.test.ts`) も同じ設定で束ね、
 * vitest の外で動く CLI の検査を確かめる。
 */
export async function sigmaCliBuildOptions() {
  const lockPackage = path.dirname(require.resolve("fs-native-extensions/package"));
  const linuxAddons = Object.fromEntries(await Promise.all(["x64", "arm64"].map(async (arch) => [
    arch,
    await readFile(path.join(lockPackage, "prebuilds", `linux-${arch}`, addonName), "base64"),
  ])));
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
      __SIGMA_CLI_COLLABORATION_URL__: JSON.stringify(process.env.SIGMA_COLLABORATION_URL?.trim() || null),
      __SIGMA_CLI_SERVER_REVISION__: JSON.stringify(process.env.SIGMA_COLLABORATION_REVISION?.trim() || null),
    },
    plugins: [{
      name: "sigma-cli-native-lock",
      setup(builder) {
        builder.onLoad({ filter: /[\\/]fs-native-extensions[\\/]binding\.js$/ }, () => ({
          // Use the same N-API binding as the desktop store. Linux needs the file
          // during dlopen; the private temporary directory can go away immediately after.
          contents: `
const { mkdtempSync, rmSync, writeFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const { tmpdir } = require("node:os");
const { dirname, join } = require("node:path");
const runtimeRequire = createRequire(__filename);

if (process.platform === "linux") {
  const addon = ${JSON.stringify(linuxAddons)}[process.arch];
  if (!addon) throw new Error("SIGMA CLI supports Linux on x64 and arm64");
  const directory = mkdtempSync(join(tmpdir(), "sigma-cli-native-"));
  try {
    const file = join(directory, ${JSON.stringify(addonName)});
    writeFileSync(file, Buffer.from(addon, "base64"), { flag: "wx", mode: 0o600 });
    module.exports = runtimeRequire(file);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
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

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await build(await sigmaCliBuildOptions());
}
