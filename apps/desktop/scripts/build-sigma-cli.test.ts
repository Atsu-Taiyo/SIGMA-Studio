import { spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readdir, rm, symlink } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * `build-sigma-cli.mjs` を実行の入口と判定する条件。配布の手順はスクリプトを絶対パスで直接実行するので、
 * そのパスがシンボリックリンクを含んでも (macOS の /tmp など) ビルドし、`--require-pdf` なら表示部品の
 * 無いときに止まる。テストから import したときはビルドしない。
 */
describe("build-sigma-cli.mjs", () => {
  const desktopRoot = path.resolve(__dirname, "..");
  let directory: string;
  let copied: string;
  let linked: string;

  beforeAll(async () => {
    // out/ の無いデスクトップの写し。スクリプトだけを置き、依存は上のディレクトリの node_modules から読む。
    const tmp = path.join(desktopRoot, "tmp");
    await mkdir(tmp, { recursive: true });
    directory = await mkdtemp(path.join(tmp, "sigma-cli-build-script-test-"));
    copied = path.join(directory, "desktop");
    await mkdir(path.join(copied, "scripts"), { recursive: true });
    for (const name of ["build-sigma-cli.mjs", "collaboration-build-config.mjs", "sigma-print-assets.mjs"]) {
      await copyFile(path.join(desktopRoot, "scripts", name), path.join(copied, "scripts", name));
    }
    linked = path.join(directory, "linked");
    await symlink(copied, linked, "junction");
  });

  afterAll(async () => {
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  it("runs as the entry point through a symbolic link, and stops under --require-pdf without out/", () => {
    const result = spawnSync(process.execPath, [path.join(linked, "scripts", "build-sigma-cli.mjs"), "--require-pdf"], {
      encoding: "utf8",
      timeout: 60_000,
    });
    expect(result.stderr).toContain("out/print.html がありません");
    expect(result.status).toBe(1);
  });

  it("does not build when a test imports it", async () => {
    const script = (await import(
      /* @vite-ignore */ pathToFileURL(path.join(linked, "scripts", "build-sigma-cli.mjs")).href
    )) as { sigmaCliBuildOptions: unknown };
    expect(script.sigmaCliBuildOptions).toBeTypeOf("function");
    expect(await readdir(copied)).toEqual(["scripts"]);
  });

  it("reuses the print font files for flow, without leaking desktop CSS or duplicating viewer math faces", async () => {
    const { flowFontCss } = await import(
      /* @vite-ignore */ pathToFileURL(path.join(linked, "scripts", "build-sigma-cli.mjs")).href
    ) as { flowFontCss: (files: { path: string; bytes: Buffer }[]) => string };
    const css = {
      path: "_next/static/chunks/print.css",
      bytes: Buffer.from(`
        @font-face { font-family: "M PLUS 1p"; font-weight: 700; unicode-range: U+4E00-9FFF; src: url(../media/one.woff2) }
        @font-face { font-family: Noto Serif JP; src: url("./_next/static/media/two.woff2") }
        @font-face { font-family: Noto Sans Symbols; src: url(/_next/static/media/three.woff2) }
        @font-face { font-family: STIX Two Math; src: url('../media/four.woff2?v=1') }
        @font-face { font-family: KaTeX_Main; src: url(../media/other.woff2) }
        body { color: red }
      `),
    };
    const fonts = ["one", "two", "three", "four"].map(name => ({
      path: `_next/static/media/${name}.woff2`, bytes: Buffer.of(1),
    }));
    const generated = flowFontCss([css, ...fonts]);
    expect(generated.match(/@font-face/g)).toHaveLength(4);
    for (const font of fonts) expect(generated).toContain(`url(/${font.path}`);
    expect(generated).toContain("font-weight:700");
    expect(generated).toContain("unicode-range:U+4E00-9FFF");
    expect(generated).not.toMatch(/KaTeX|body|other\.woff2/);
    expect(() => flowFontCss([css, ...fonts.slice(1)])).toThrow(/M PLUS 1p/);
    expect(() => flowFontCss(fonts)).toThrow(/M PLUS 1p/);
  });
});
