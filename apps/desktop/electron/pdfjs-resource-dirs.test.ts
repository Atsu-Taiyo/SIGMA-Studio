import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { pdfJsResourceDirs } from "./pdfjs-resource-dirs";

describe("pdfJsResourceDirs", () => {
  it("ends every folder with a forward slash on Windows, also inside app.asar", () => {
    const dirs = pdfJsResourceDirs("D:\\Program Files\\Sigma Studio\\resources\\app.asar\\node_modules\\pdfjs-dist", "win32");
    expect(dirs).toEqual({
      cMapUrl: "D:/Program Files/Sigma Studio/resources/app.asar/node_modules/pdfjs-dist/cmaps/",
      standardFontDataUrl: "D:/Program Files/Sigma Studio/resources/app.asar/node_modules/pdfjs-dist/standard_fonts/",
      wasmUrl: "D:/Program Files/Sigma Studio/resources/app.asar/node_modules/pdfjs-dist/wasm/",
    });
  });

  it("keeps POSIX paths and the trailing slash pdf.js requires", () => {
    expect(pdfJsResourceDirs("/Applications/Sigma Studio.app/Contents/Resources/app.asar/node_modules/pdfjs-dist", "darwin").cMapUrl)
      .toBe("/Applications/Sigma Studio.app/Contents/Resources/app.asar/node_modules/pdfjs-dist/cmaps/");
  });

  it("points at files pdf.js can read with fs on this machine", async () => {
    const dirs = pdfJsResourceDirs(path.dirname(require.resolve("pdfjs-dist/package.json")));
    expect((await readFile(`${dirs.cMapUrl}90ms-RKSJ-H.bcmap`)).byteLength).toBeGreaterThan(0);
    expect((await readFile(`${dirs.standardFontDataUrl}LiberationSans-Bold.ttf`)).byteLength).toBeGreaterThan(0);
  });
});
