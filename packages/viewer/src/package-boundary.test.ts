import { readFile } from "node:fs/promises";
import path from "node:path";

import { build } from "esbuild";
import ts from "typescript-compiler-api";
import { describe, expect, it } from "vitest";

import { createBuildOptions, mathLiveFiles } from "../scripts/build-options.mjs";

const FORBIDDEN_BUNDLE_INPUTS = [
  { label: "Tiptap", pattern: /(?:^|\/)node_modules\/@tiptap\//u },
  { label: "ProseMirror", pattern: /(?:^|\/)node_modules\/prosemirror-/u },
  { label: "Next.js", pattern: /(?:^|\/)node_modules\/next\//u },
  { label: "Electron", pattern: /(?:^|\/)(?:node_modules\/electron|apps\/desktop\/electron)(?:\/|$)/u },
  { label: "MCP", pattern: /(?:^|\/)node_modules\/@modelcontextprotocol\//u },
  { label: "AI implementation", pattern: /(?:^|\/)apps\/desktop\/src\/(?:lib\/ai|components\/ai)(?:\/|$)/u },
];

// Chemical structures use "electrons" for the dots around an atom.
const FORBIDDEN_BUNDLE_TEXT = /apps\/desktop|desktopAPI|contenteditable=["']?true|@tiptap|prosemirror|\belectron(?!s\b)|modelcontextprotocol|process\.env/u;

describe("viewer package boundary", () => {
  it("distinguishes Electron runtime references from the electrons field in Unicode mode", () => {
    expect(FORBIDDEN_BUNDLE_TEXT.unicode).toBe(true);
    for (const text of ["electron", "electron/main", "window.electronAPI"]) {
      expect(text).toMatch(FORBIDDEN_BUNDLE_TEXT);
    }
    for (const text of ["e.electrons", "electrons:{top:2}"]) {
      expect(text).not.toMatch(FORBIDDEN_BUNDLE_TEXT);
    }
  });

  it("keeps editor, AI, framework, and persistence runtimes out of the browser bundle", async () => {
    const result = await build({
      ...createBuildOptions(),
      logLevel: "silent",
      metafile: true,
      write: false,
    });
    const inputs = Object.keys(result.metafile.inputs).map((input) => input.replace(/\\/g, "/"));
    const violations = FORBIDDEN_BUNDLE_INPUTS.flatMap(({ label, pattern }) =>
      inputs.filter((input) => pattern.test(input)).map((input) => `${label}: ${input}`),
    );

    expect(violations).toEqual([]);
    const javascriptOutputs = result.outputFiles.filter((output) => output.path.endsWith(".js"));
    expect(javascriptOutputs.length).toBeGreaterThan(0);
    const bundledJavaScript = javascriptOutputs.map((output) => output.text).join("\n");
    expect(bundledJavaScript).not.toMatch(FORBIDDEN_BUNDLE_TEXT);
  });

  it("ships MathLive with this repository's fixes instead of importing the consumer's copy", async () => {
    const result = await build({ ...createBuildOptions(), logLevel: "silent", metafile: true, write: false });
    const imported = Object.values(result.metafile.outputs).flatMap(({ imports }) => imports.map(({ path: name }) => name));
    expect(imported).toContain("#mathlive");
    expect(imported.filter((name) => /^mathlive/u.test(name))).toEqual([]);

    const { imports } = JSON.parse(await readFile(path.resolve(import.meta.dirname, "../package.json"), "utf8"));
    expect(new Set(Object.values(imports["#mathlive"]))).toEqual(new Set(Object.keys(mathLiveFiles).map((name) => `./dist/${name}`)));
    for (const source of Object.values(mathLiveFiles)) {
      // Named in scripts/patch-mathlive.mjs.
      expect(await readFile(source, "utf8")).toContain("sigmaIsPrescript");
    }
  });

  it("ships the browser viewer and the DOM-free HTML renderer as two entries over one shared chunk", async () => {
    const result = await build({
      ...createBuildOptions(),
      logLevel: "silent",
      metafile: true,
      write: false,
    });
    const outputs = Object.entries(result.metafile.outputs).map(([file, output]) => ({
      file: file.replace(/\\/g, "/"),
      output,
    }));
    const entry = (name: string) => outputs.find(({ file }) => file === `dist/${name}.js` || file.endsWith(`/dist/${name}.js`));
    const index = entry("index");
    const server = entry("server");
    expect(index?.output.entryPoint).toMatch(/src\/index\.ts$/u);
    expect(server?.output.entryPoint).toMatch(/src\/server\.ts$/u);

    const chunks = outputs.filter(({ file }) => /(?:^|\/)dist\/chunks\/[^/]+\.js$/u.test(file));
    expect(chunks.length).toBeGreaterThan(0);
    // 描画の本体は共有の chunk に 1 回だけ入り、入口は薄い。
    const largestChunkBytes = Math.max(...chunks.map(({ output }) => output.bytes));
    expect(index!.output.bytes).toBeLessThan(largestChunkBytes / 10);
    expect(server!.output.bytes).toBeLessThan(largestChunkBytes / 10);

    // HTML にする入口は react-dom/server を bundle せず、利用者の React から読む。
    const serverImports = server!.output.imports.map(({ path: imported }) => imported);
    expect(serverImports).toContain("react-dom/server");
  });

  it("generates public declarations without desktop source paths", () => {
    const packageRoot = path.resolve(import.meta.dirname, "..");
    const configPath = path.join(packageRoot, "tsconfig.build.json");
    const configFile = ts.readConfigFile(configPath, ts.sys.readFile);
    expect(configFile.error).toBeUndefined();

    const parsedConfig = ts.parseJsonConfigFileContent(
      configFile.config,
      ts.sys,
      packageRoot,
      { declarationMap: false },
      configPath,
    );
    const declarations: string[] = [];
    const program = ts.createProgram(parsedConfig.fileNames, parsedConfig.options);
    const emitResult = program.emit(undefined, (fileName, source) => {
      if (fileName.endsWith(".d.ts")) declarations.push(source);
    });
    const errors = [...ts.getPreEmitDiagnostics(program), ...emitResult.diagnostics]
      .filter((diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error)
      .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"));

    expect(errors).toEqual([]);
    expect(declarations.length).toBeGreaterThan(0);
    const publicDeclarations = declarations.join("\n");
    expect(publicDeclarations).not.toMatch(/apps\/desktop|from\s+["']@\//u);
    expect(publicDeclarations).not.toMatch(/from\s+["'](?:\.\.\/)+/u);
  });
});
