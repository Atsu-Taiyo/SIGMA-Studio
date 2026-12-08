import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import JSZip from "jszip";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import type { TexPageRun } from "./tex-page-runs";
import { createTexProject } from "./tex-project";
import { createNativeTexMath } from "./tex-project-math";
import { TEX_MATH_SAMPLES } from "../tests/helpers/tex-math-samples";

/** Set by the "Editable TeX compiled with LuaLaTeX" CI job. Without it, this file reports skipped. */
const compiler = process.env.SIGMA_STUDIO_TEST_LUALATEX;
const RUNS_PER_PAGE = 24;

describe("formulas the TeX export writes as TeX", () => {
  it.skipIf(!compiler)("LuaLaTeX typesets every accepted sample in one run, without an error or a dropped character", async () => {
    const math = createNativeTexMath("");
    const accepted = TEX_MATH_SAMPLES.filter(sample => math.formula(sample) !== null);
    const pages: TexPageRun[][] = [];
    for (let start = 0; start < accepted.length; start += RUNS_PER_PAGE) {
      pages.push(accepted.slice(start, start + RUNS_PER_PAGE).map((source, row) => ({
        kind: "math", source, x: 40, baseline: 70 + row * 44, width: 700, fontSize: 16, family: "M PLUS 1p",
        weight: 400, italic: false, color: "rgb(0, 0, 0)", top: 48 + row * 44, bottom: 80 + row * 44,
      })));
    }
    const blank = await PDFDocument.create();
    pages.forEach(() => blank.addPage([595.28, 841.89]));
    const pdf = Buffer.from(await blank.save());

    const directory = await mkdtemp(path.join(os.tmpdir(), "sigma-tex-math-"));
    try {
      const fonts = path.join(directory, "fonts");
      const script = pathToFileURL(path.join(__dirname, "../scripts/tex-project-fonts.mjs")).href;
      const { prepareTexProjectFonts } = await import(script) as { prepareTexProjectFonts(target: string): Promise<void> };
      await prepareTexProjectFonts(fonts);
      const project = path.join(directory, "project");
      const zip = await JSZip.loadAsync(await createTexProject(
        { reference: pdf, artwork: pdf, pages }, { pageWidthMm: 210, pageHeightMm: 297 }, "", fonts));
      for (const [name, file] of Object.entries(zip.files)) {
        if (file.dir) continue;
        await mkdir(path.dirname(path.join(project, name)), { recursive: true });
        await writeFile(path.join(project, name), await file.async("nodebuffer"));
      }
      const main = path.join(project, "main.tex");
      await writeFile(main, (await readFile(main, "utf8")).replace(/\\SigmaReuseLayouttrue/, "\\SigmaReuseLayoutfalse"));
      try {
        execFileSync(compiler!, ["-interaction=nonstopmode", "main.tex"], { cwd: project, stdio: "pipe", timeout: 240_000 });
      } catch {
        // The log below names every error; the exit status only says there was one.
      }
      const log = (await readFile(path.join(project, "main.log"), "utf8")).split("\n");
      const errors = log.flatMap((line, index) => line.startsWith("!")
        ? [[line, ...log.slice(index + 1, index + 8).filter(context => /^l\.\d+/.test(context))].join(" ")] : []);
      expect(errors, "LuaLaTeX errors").toEqual([]);
      expect(log.filter(line => line.includes("Missing character")), "characters LuaLaTeX dropped").toEqual([]);
      const output = await PDFDocument.load(await readFile(path.join(project, "main.pdf")));
      expect(output.getPageCount()).toBe(pages.length);
      expect(accepted.length).toBeGreaterThan(TEX_MATH_SAMPLES.length * 0.9);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 300_000);
});
