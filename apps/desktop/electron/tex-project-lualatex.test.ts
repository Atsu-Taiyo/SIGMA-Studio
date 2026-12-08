import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import type { TexPageRun } from "./tex-page-runs";
import { createTexProject, readTexCharacters } from "./tex-project";
import { createNativeTexMath, FONT_SWITCHES, type TexFontFamily, typesetCharacter } from "./tex-project-math";
import { TEX_MATH_PREAMBLE, TEX_MATH_SAMPLES } from "../tests/helpers/tex-math-samples";
import { prepareTexProjectFonts } from "../tests/helpers/tex-project-fonts";

/** Set by the "Editable TeX compiled with LuaLaTeX" CI job. Without it, this file reports skipped. */
const compiler = process.env.SIGMA_STUDIO_TEST_LUALATEX;
const RUNS_PER_PAGE = 24;
const CHARACTERS_PER_RUN = 40;
/** The bundled Gothic and Mincho faces of a run, which carry the body text's fallback fonts. */
const FACES = ["M PLUS 1p", "Noto Serif JP"];

describe("formulas the TeX export writes as TeX", () => {
  it.skipIf(!compiler)("LuaLaTeX typesets every accepted sample and every listed character, without an error or a dropped character", async () => {
    const fonts = await prepareTexProjectFonts();
    const directory = await mkdtemp(path.join(os.tmpdir(), "sigma-tex-math-"));
    try {
      const characters = await readTexCharacters(fonts);
      // The samples' document macros, which the project declares as the export does for a material.
      const math = createNativeTexMath(TEX_MATH_PREAMBLE, characters);
      const accepted = TEX_MATH_SAMPLES.filter(sample => math.formula(sample) !== null);
      // Every character outside ASCII a family may contain, and every one the export rewrites for it (㎝, ～).
      const typeset = (table: ReadonlySet<string>) => {
        const chars = [...table].filter(char => char > "\u007f");
        for (let code = 0x80; code <= 0xffff; code++) {
          const char = String.fromCodePoint(code);
          if (!table.has(char) && typesetCharacter(char, table) !== null) chars.push(char);
        }
        return chars;
      };
      const lines = (chars: string[]) => Array.from({ length: Math.ceil(chars.length / CHARACTERS_PER_RUN) }, (_, index) =>
        chars.slice(index * CHARACTERS_PER_RUN, (index + 1) * CHARACTERS_PER_RUN).join(""));
      const body = lines(typeset(characters.text));
      // Each family's characters inside the first text switch that selects it (\textrm, \textsf, \texttt).
      // Its font is the same in either face. KaTeX draws a few characters only in math (≠); the export
      // keeps those out of text arguments.
      const switches = new Map<TexFontFamily, string>();
      for (const [name, family] of Object.entries(FONT_SWITCHES)) {
        if (family && name.startsWith("text") && !switches.has(family)) switches.set(family, name);
      }
      expect([...switches.keys()].sort()).toEqual(Object.keys(characters).sort());
      const switched = [...switches].flatMap(([family, name]) =>
        lines(typeset(characters[family]).filter(char => math.formula(`\\${name}{${char}}`) !== null)).map(chunk => `\\${name}{${chunk}}`));
      for (const source of switched) expect(math.formula(source), source).not.toBeNull();
      const runs = [
        ...FACES.flatMap(family => [
          ...accepted.map(source => ({ kind: "math" as const, source, family })),
          ...body.map(source => ({ kind: "text" as const, source, family })),
        ]),
        ...switched.map(source => ({ kind: "math" as const, source, family: FACES[0] })),
      ];
      const pages: TexPageRun[][] = [];
      for (let start = 0; start < runs.length; start += RUNS_PER_PAGE) {
        pages.push(runs.slice(start, start + RUNS_PER_PAGE).map((run, row) => ({
          ...run, x: 40, baseline: 70 + row * 44, width: 700, fontSize: 16,
          weight: 400, italic: false, color: "rgb(0, 0, 0)", top: 48 + row * 44, bottom: 80 + row * 44,
        })));
      }
      const blank = await PDFDocument.create();
      pages.forEach(() => blank.addPage([595.28, 841.89]));
      const pdf = Buffer.from(await blank.save());

      const project = path.join(directory, "project");
      const zip = await JSZip.loadAsync(await createTexProject(
        { reference: pdf, artwork: pdf, pages }, { pageWidthMm: 210, pageHeightMm: 297 }, TEX_MATH_PREAMBLE, fonts));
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
      // Both forms reached LuaLaTeX: macro calls, and the expansion where a call would typeset differently.
      const wrapped = accepted.filter(sample => sample.startsWith("\\wrap"));
      const calls = wrapped.filter(sample => math.formula(sample)!.startsWith("\\SigmaUserwrap"));
      expect(calls.length).toBeGreaterThan(0);
      expect(calls.length).toBeLessThan(wrapped.length);
      expect(body.length * CHARACTERS_PER_RUN).toBeGreaterThan(10_000);
      expect(switched.length * CHARACTERS_PER_RUN).toBeGreaterThan(3 * 10_000);
    } finally {
      await rm(directory, { recursive: true, force: true });
      await rm(fonts, { recursive: true, force: true });
    }
  }, 300_000);
});
