import { ChildProcess, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SigmaDocument } from "@/features/document";
import { CHROMIUM_INSTALL_COMMAND, Chromium, findChromium } from "./chromium";
import { inlineStoredImages } from "./pdf-export";
import { readEmbeddedArchive, unpackPrintAssets } from "./print-assets";

vi.mock("node:child_process", { spy: true });

type PackedFile = { path: string; bytes: Buffer };
const printAssetScripts = () => import(pathToFileURL(path.resolve(__dirname, "../scripts/sigma-print-assets.mjs")).href) as Promise<{
  isPrintAsset: (file: string) => boolean;
  packPrintAssets: (files: PackedFile[]) => Buffer;
  PRINT_ARCHIVE_PREFIX: string;
  PRINT_ARCHIVE_SUFFIX: string;
}>;

let directory: string;

beforeEach(() => {
  directory = mkdtempSync(path.join(os.tmpdir(), "sigma-pdf-export-"));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.mocked(spawn).mockClear();
  rmSync(directory, { recursive: true, force: true });
});

it("launches Chromium with font and locale settings but without CLI or provider credentials", async () => {
  vi.stubEnv("SIGMA_AGENT_TOKEN", "agent-token-fixture");
  vi.stubEnv("OPENAI_API_KEY", "provider-token-fixture");
  vi.stubEnv("UNRELATED_SECRET", "unrelated-secret-fixture");
  vi.stubEnv("FONTCONFIG_PATH", directory);
  vi.stubEnv("LC_ALL", "ja_JP.UTF-8");
  const child = Object.assign(new ChildProcess(), {
    exitCode: 1,
    stdio: [null, null, null, new PassThrough(), new PassThrough()],
  });
  const spawnBrowser = vi.mocked(spawn).mockImplementationOnce(() => {
    queueMicrotask(() => child.emit("exit", 1, null));
    return child;
  });

  await expect(Chromium.launch(path.join(directory, "chromium"), directory)).rejects.toMatchObject({
    code: "CHROMIUM_LAUNCH_FAILED",
  });
  const options = spawnBrowser.mock.calls.at(-1)?.[2];
  const environment = options && "env" in options ? options.env : undefined;
  expect(environment).toMatchObject({ FONTCONFIG_PATH: directory, LC_ALL: "ja_JP.UTF-8" });
  expect(environment).not.toHaveProperty("SIGMA_AGENT_TOKEN");
  expect(environment).not.toHaveProperty("OPENAI_API_KEY");
  expect(environment).not.toHaveProperty("UNRELATED_SECRET");
});

function fakeExecutable(...parts: string[]): string {
  const file = path.join(directory, ...parts);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, "#!/bin/sh\n");
  chmodSync(file, 0o755);
  return file;
}

/** Where `playwright install` puts each browser (playwright-core `registry/index.ts`). */
const PLAYWRIGHT_LAYOUTS: Record<string, { shell: string[]; chromium: string[] }> = {
  "linux-x64": { shell: ["chrome-headless-shell-linux64", "chrome-headless-shell"], chromium: ["chrome-linux64", "chrome"] },
  "linux-arm64": { shell: ["chrome-headless-shell-linux-arm64", "chrome-headless-shell"], chromium: ["chrome-linux-arm64", "chrome"] },
  "darwin-arm64": {
    shell: ["chrome-headless-shell-mac-arm64", "chrome-headless-shell"],
    chromium: ["chrome-mac-arm64", "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"],
  },
};
const layout = PLAYWRIGHT_LAYOUTS[`${process.platform}-${process.arch}`];

it.skipIf(!layout)("uses Playwright's newest headless shell before full Chromium and before PATH", () => {
  const browsers = path.join(directory, "ms-playwright");
  const bin = path.join(directory, "bin");
  fakeExecutable("bin", "chromium");
  fakeExecutable("ms-playwright", "chromium-1300", ...layout!.chromium);
  fakeExecutable("ms-playwright", "chromium_headless_shell-1200", ...layout!.shell);
  const newest = fakeExecutable("ms-playwright", "chromium_headless_shell-1255", ...layout!.shell);
  const env = { HOME: directory, PATH: bin, PLAYWRIGHT_BROWSERS_PATH: browsers };
  expect(findChromium(env)).toBe(newest);
  rmSync(path.join(browsers, "chromium_headless_shell-1200"), { recursive: true });
  rmSync(path.join(browsers, "chromium_headless_shell-1255"), { recursive: true });
  expect(findChromium(env)).toBe(path.join(browsers, "chromium-1300", ...layout!.chromium));
  rmSync(browsers, { recursive: true });
  expect(findChromium(env)).toBe(path.join(bin, "chromium"));
  // XDG_CACHE_HOME holds Playwright's cache on Linux when PLAYWRIGHT_BROWSERS_PATH is not set.
  if (process.platform === "linux") {
    const cached = fakeExecutable("cache", "ms-playwright", "chromium_headless_shell-1255", ...layout!.shell);
    expect(findChromium({ HOME: directory, PATH: bin, XDG_CACHE_HOME: path.join(directory, "cache") })).toBe(cached);
  }
});

it("uses SIGMA_CHROMIUM as given, and names the install command when it cannot run", () => {
  const chrome = fakeExecutable("custom", "chrome");
  expect(findChromium({ HOME: directory, PATH: "", SIGMA_CHROMIUM: chrome })).toBe(chrome);
  expect(() => findChromium({ HOME: directory, PATH: "", SIGMA_CHROMIUM: path.join(directory, "missing") })).toThrow(
    expect.objectContaining({ code: "CHROMIUM_NOT_FOUND", message: expect.stringContaining("SIGMA_CHROMIUM") }),
  );
  expect(CHROMIUM_INSTALL_COMMAND).toMatch(/^npx -y playwright@\d+\.\d+\.\d+ install --with-deps --only-shell chromium$/u);
});

// A Mac also looks in /Applications, which a test cannot empty.
it.skipIf(process.platform === "darwin")("stops with CHROMIUM_NOT_FOUND when no Chromium is installed", () => {
  const empty = path.join(directory, "empty");
  expect(() => findChromium({ HOME: empty, PATH: empty, PLAYWRIGHT_BROWSERS_PATH: empty })).toThrow(
    expect.objectContaining({ code: "CHROMIUM_NOT_FOUND" }),
  );
});

it("puts each stored image in the material as a data URL and leaves the ones it cannot read", async () => {
  const known = `sigma-doc-storage://${"a".repeat(64)}`;
  const unknown = `sigma-doc-storage://${"b".repeat(64)}`;
  // An image added after sharing began: the app's shared session names it by a random UUID.
  const added = "sigma-doc-storage://3f2b8c1e-5d4a-4e6b-9c7d-0a1b2c3d4e5f";
  const material = {
    version: "2.0", docId: "doc", metadata: { title: "画像" }, content: [],
    pageLayout: { overlay: { overlaySnapshot: { version: 1, shapes: [], assets: {
      first: { id: "first", type: "image", props: { src: known } },
      again: { id: "again", type: "image", props: { src: known } },
      later: { id: "later", type: "image", props: { src: added } },
      lost: { id: "lost", type: "image", props: { src: unknown } },
      caption: { id: "caption", type: "image", props: { src: `see ${known}` } },
    } } } },
  } as unknown as SigmaDocument;
  const reads: string[] = [];
  const result = await inlineStoredImages(material, async (source) => {
    reads.push(source);
    if (source === known) return "data:image/png;base64,AAAA";
    return source === added ? "data:image/svg+xml;base64,PHN2Zy8+" : undefined;
  });
  const assets = (result as unknown as { pageLayout: { overlay: { overlaySnapshot: { assets: Record<string, { props: { src: string } }> } } } })
    .pageLayout.overlay.overlaySnapshot.assets;
  expect(Object.fromEntries(Object.entries(assets).map(([key, asset]) => [key, asset.props.src]))).toEqual({
    first: "data:image/png;base64,AAAA", again: "data:image/png;base64,AAAA", later: "data:image/svg+xml;base64,PHN2Zy8+",
    lost: unknown, caption: `see ${known}`,
  });
  expect(reads.sort()).toEqual([added, known, unknown]);
  expect(JSON.stringify(material)).not.toContain("data:image");
});

it("packs only what printing needs and reads it back from the end of sigma.cjs", async () => {
  const { isPrintAsset, packPrintAssets, PRINT_ARCHIVE_PREFIX, PRINT_ARCHIVE_SUFFIX } = await printAssetScripts();
  expect(["print.html", "pdf-blank.html", "_next/static/chunks/app.js", "_next/static/css/app.css", "_next/static/media/font.woff2"]
    .filter(isPrintAsset)).toHaveLength(5);
  expect(["index.html", "_next/static/media/font.woff", "_next/static/media/font.ttf", "_next/static/chunks/app.js.map", "fonts/x.woff2"]
    .filter(isPrintAsset)).toEqual([]);

  const files = [
    { path: "print.html", bytes: Buffer.from("<!doctype html><title>印刷</title>") },
    { path: "_next/static/media/m.woff2", bytes: Buffer.from([0, 1, 2, 255]) },
  ];
  const encoded = packPrintAssets(files).toString("base64");
  const archive = { length: encoded.length, sha256: createHash("sha256").update(encoded).digest("hex"), prefix: PRINT_ARCHIVE_PREFIX, suffix: PRINT_ARCHIVE_SUFFIX };
  const bundle = path.join(directory, "sigma.cjs");
  writeFileSync(bundle, `"use strict";\nconsole.log(1);${PRINT_ARCHIVE_PREFIX}${encoded}${PRINT_ARCHIVE_SUFFIX}`);
  const assets = unpackPrintAssets(readEmbeddedArchive(bundle, archive));
  expect([...assets.keys()]).toEqual(["print.html", "_next/static/media/m.woff2"]);
  expect(assets.get("print.html")).toMatchObject({ type: "text/html; charset=utf-8", bytes: files[0].bytes });
  expect(assets.get("_next/static/media/m.woff2")).toMatchObject({ type: "font/woff2", bytes: files[1].bytes });

  writeFileSync(bundle, `"use strict";${PRINT_ARCHIVE_PREFIX}${encoded.slice(0, -4)}AAAA${PRINT_ARCHIVE_SUFFIX}`);
  expect(() => readEmbeddedArchive(bundle, archive)).toThrow(expect.objectContaining({ code: "PDF_ASSETS_MISSING" }));
});
