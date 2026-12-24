import { rm } from "node:fs/promises";
import JSZip from "jszip";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TexPageRun } from "@/lib/tex-project/page-runs";
import { createTexProject } from "./tex-project";
import { createEmptyEditorDocument } from "@/lib/blank-document";
import { getPrintableDocument, hidesContent } from "@/lib/print-renderer";
import { parseTexPreamble } from "@/lib/tex-preamble";
import { MATH_TYPESET_COMMANDS } from "@/features/rendering/core/math-typeset-style";
import { officialFormulas, SCHOOL_FORMULAS, SCHOOL_PREAMBLE } from "../tests/helpers/school-formulas";
import { apparatusReactions, CHEMISTRY } from "../tests/helpers/chemistry";
import { prepareTexProjectFonts } from "../tests/helpers/tex-project-fonts";

const raw = String.raw;
let fonts: string;
beforeAll(async () => { fonts = await prepareTexProjectFonts(); });
afterAll(() => rm(fonts, { recursive: true, force: true }));

/** `\answer` and `\answer@key` are used only where the material is hidden. */
const PREAMBLE = [
  raw`% answer: 8675309`,
  raw`\newcommand{\answer}{8675309}`, raw`\newcommand{\answer@key}{8675309}`, raw`\newcommand{\answer@unit}{m}`,
  raw`\newcommand{\unit}[1]{\mathrm{#1}}`,
  raw`\newcommand{\speed}[2]{#1\,\unit{#2}}`,
  // These drop their argument, which then shows nowhere.
  raw`\newcommand{\blankbox}[1]{\boxed{\quad}}`,
  raw`\newcommand{\first}[2]{#1}`,
  raw`\newcommand{\nested}{\first{w}{\answer}+2}`,
  raw`\newcommand{\hole}[1]{\phantom{#1}}`,
].join("\n");

const run = (source: string): TexPageRun => ({ kind: "math", source, x: 40, baseline: 70, width: 100, fontSize: 16,
  family: "M PLUS 1p", weight: 400, italic: false, color: "rgb(0, 0, 0)", top: 48, bottom: 80 });

/** The project's own files (not its fonts) for pages with these formulas. */
async function project(pages: string[][], options: { expandMacros?: boolean; includeFonts?: boolean } = {}, preamble = PREAMBLE) {
  const pdf = Buffer.from("%PDF");
  const zip = await JSZip.loadAsync(await createTexProject({ reference: pdf, artwork: pdf, pages: pages.map(page => page.map(run)) },
    { pageWidthMm: 210, pageHeightMm: 297 }, preamble, { includeFonts: false, ...options, fontDirectory: fonts }));
  return new Map(await Promise.all(Object.values(zip.files).filter(file => !file.dir && !file.name.startsWith("fonts/"))
    .map(async file => [file.name, await file.async("string")] as const)));
}
const declared = (main: string) => Array.from(main.matchAll(/\\newcommand\{\\SigmaUser([a-zA-Z@]+)\}/g), match => match[1]);

it("bundles the expected OpenType fonts and licenses by default", async () => {
  const pdf = Buffer.from("%PDF");
  const zip = await JSZip.loadAsync(await createTexProject(
    { reference: pdf, artwork: pdf, pages: [[run("x^2")]] },
    { pageWidthMm: 210, pageHeightMm: 297 },
    "",
    { fontDirectory: fonts },
  ));
  const fontEntries = Object.keys(zip.files).filter(name => name.startsWith("fonts/") && !zip.files[name].dir).sort();
  expect(fontEntries).toContain("fonts/m-plus-1p-400.ttf");
  expect(fontEntries).toContain("fonts/noto-serif-jp-400.ttf");
  expect(fontEntries).toContain("fonts/noto-sans-symbols-400.ttf");
  expect(fontEntries).toContain("fonts/stix-two-math-400.ttf");
  expect(fontEntries).toContain("fonts/m-plus-1p-LICENSE.txt");
});

it("keeps apparatus labels editable in the exported project", async () => {
  const labels = apparatusReactions.map(({ tex }) => tex);
  const files = await project([labels]);
  expect(files.get("main.tex")).toContain("\\usepackage[version=4]{mhchem}");
  for (const tex of labels) expect(files.get("pages/page-001.tex")).toContain(tex);
});

it("writes editable reactions without exposing a hidden answer or loading mhchem for ordinary math", async () => {
  const hidden = ["\\ce{H\\phantom{8675309}}", "\\ce{H\\answer}", "\\ce{H\\unknown{8675309}}",
    "\\ce{H\\first{2}{8675309}O}", "\\ce{H2O% 8675309\n}", "\\ce{H2 ->[\\hole{\\answer}] H2}"];
  const files = await project([[...CHEMISTRY, ...hidden]], { expandMacros: true });
  expect(files.get("main.tex")).toContain("\\usepackage[version=4]{mhchem}");
  for (const tex of CHEMISTRY) expect(files.get("pages/page-001.tex")).toContain(tex.replace("加熱", "\\text{加熱}"));
  expect([...files.values()].join("\n")).not.toMatch(/8675309|\\answer|\\phantom|\\unknown/);
  expect((await project([["x^2"]])).get("main.tex")).not.toContain("mhchem");
});

describe("the document macros in an editable TeX project", () => {
  it("expands them and declares none when part of the material is hidden, so that no file states a value the pages do not show", async () => {
    const written: Record<string, string> = {
      [raw`\blankbox{\answer}`]: raw`\boxed{\quad}`, [raw`\first{x}{\answer}`]: "x", [raw`\nested`]: "w+2",
      [raw`5\%+\speed{3}{m}`]: raw`5\%+3\,\mathrm{m}`,
      [raw`\blankbox{8675309}`]: raw`\boxed{\quad}`, [raw`\first{x}{8675309}`]: "x",
    };
    const pictures = [
      raw`\phantom{\answer}`, raw`\hphantom{\answer}x`, raw`\vphantom{\frac{\answer}{2}}x`, raw`\hole{\answer}`,
      raw`x=1 % teacher note: \answer`, "\\first{x}% \\answer\n{y}", raw`\verb|\answer|`, raw`\verb*|\answer|`, raw`\verb\TAG\% note \answer`,
      raw`\first{x}{\verb|}\answer{|}`,
      // The editor takes \answer for part of an argument it drops, or draws no label without a base.
      raw`\blankbox\sqrt{\answer}`, raw`\first{x}^{\answer}`, raw`\first{x} {y}\answer`, raw`\blankbox{}{\answer}`, raw`x+\overset{\answer}{}`,
      // The value itself, where the pages do not show it.
      "x=1 % 8675309", "\\blankbox{% 8675309\n}+1", raw`\blankbox{\verb|8675309|}`, raw`\phantom{8675309}`, raw`\hphantom{8675309}+\unit{m}`, raw`\hole{8675309}`, raw`x+\overset{8675309}{}`,
      // Drawn by KaTeX, for which this is \answer@unit and not \answer.
      raw`\dots\answer@unit`,
    ];
    const files = await project([Object.keys(written), pictures], { expandMacros: true });
    for (const [name, text] of files) expect.soft(text, name).not.toContain("8675309");
    expect(declared(files.get("main.tex")!)).toEqual([]);
    for (const [source, tex] of Object.entries(written)) expect.soft(files.get("pages/page-001.tex"), source).toContain(raw`{\(\displaystyle ${tex}\)}`);
    // The file that may replace a picture says nothing of the formula.
    for (const [index, source] of pictures.entries()) {
      expect.soft(files.get(`formulas/page-2-formula-${index + 1}.tex`), source).toBe([
        "% Replace the square with a native LaTeX expression. The original source is left out, as it may state what the pages do not show.", raw`\(\square\)`, "",
      ].join("\n"));
    }
  });

  it("keeps the formulas of a school material as TeX when part of it is hidden, the same as when all of it is shown", async () => {
    const official = officialFormulas();
    const pages = [...Object.values(SCHOOL_FORMULAS).map(formulas => [...formulas]), official];
    const shown = await project(pages, {}, SCHOOL_PREAMBLE);
    const hidden = await project(pages, { expandMacros: true }, SCHOOL_PREAMBLE);
    const pictures = (files: Map<string, string>) => [...files.keys()].flatMap(name => {
      const [, page, formula] = /^formulas\/page-(\d+)-formula-(\d+)\.tex$/.exec(name) ?? [];
      return page ? [pages[Number(page) - 1][Number(formula) - 1]] : [];
    });
    expect(pictures(hidden)).toEqual(pictures(shown));
    expect(pictures(hidden).filter(source => !official.includes(source))).toEqual([]);
    for (const [name, text] of shown) {
      if (!name.startsWith("pages/")) continue;
      const written = hidden.get(name)!.split("\n");
      for (const [index, line] of text.split("\n").entries()) if (!/\\SigmaUser|\\SigmaReplaceable/.test(line)) expect.soft(written[index]).toBe(line);
    }
    expect(hidden.get("pages/page-001.tex")).toContain(raw`\left[ \vphantom{\int}F(x)\right]_0^1`);
  });

  it("keeps a hidden formula's picture when the material defines a command of the editor's own typesetting as something else", async () => {
    const page = [raw`[F(x)]_0^1`, raw`\left[x\right]_0^1`, raw`\begin{pmatrix}1\\2\end{pmatrix}`, raw`x^2+1`];
    for (const name of MATH_TYPESET_COMMANDS) {
      const preamble = `\\newcommand{\\${name}}{8675309}`;
      expect(Object.keys(parseTexPreamble(preamble).macros)).toEqual([name]);
      for (const [file, text] of await project([page], { expandMacros: true }, preamble)) expect.soft(text, `\\${name} in ${file}`).not.toContain("8675309");
    }
  });

  it("leaves no definition a short answer may call, also where TeX and the editor read its text differently", async () => {
    for (const expected of [
      "42\\verb\n+\\answer\n+1", raw`\begin{aligned}x&=1\\% \answer\end{aligned}`, raw`\verb|% \answer`, raw`42 % \answer`, raw`\verb|\answer|`, raw`\begin{pmatrix}1\\\answer\end{pmatrix}`,
    ]) {
      const document = createEmptyEditorDocument();
      document.metadata.texPreamble = raw`\newcommand{\answer}{8675309}`;
      document.content = [{ type: "problem", id: "q1", tags: [], lead: [], prompt: [], solution: [], hints: [], answer: { type: "math", expected } }];
      const expandMacros = hidesContent(document, getPrintableDocument(document, "teacher"));
      for (const [file, text] of await project([["x^2"]], { expandMacros }, document.metadata.texPreamble)) expect.soft(text, `${expected} in ${file}`).not.toContain("8675309");
    }
  });

  it("declares every macro when the whole material is exported, used or not, and keeps the calls", async () => {
    const files = await project([[raw`v=\speed{3}{m}`, "\\blankbox{% memo\n\\answer}"]]);
    // Not \answer@key nor \answer@unit: LaTeX reads a name only up to the @, and would stop at the declaration.
    expect(declared(files.get("main.tex")!)).toEqual(["answer", "unit", "speed", "blankbox", "first", "nested", "hole"]);
    expect(files.get("main.tex")).toContain(raw`\newcommand{\SigmaUseranswer}[0]{8675309}`);
    expect(files.get("pages/page-001.tex")).toContain(raw`{\(\displaystyle v=\SigmaUserspeed{3}{m}\)}`);
    expect(files.get("formulas/page-1-formula-2.tex")).toContain("Original source:\n% \\blankbox{% memo\n% \\answer}\n");
  });

  it("keeps the style a cell has in the editor, which does not reach into a macro", async () => {
    const preamble = raw`\newcommand{\cells}{\begin{matrix}\frac12\end{matrix}}`;
    const files = await project([[raw`\cells+\begin{matrix}\frac12\end{matrix}`]], { expandMacros: true }, preamble);
    expect(files.get("pages/page-001.tex")).toContain(raw`\displaystyle \begin{matrix}\frac12\end{matrix}+\begin{matrix}\displaystyle \frac12\end{matrix}`);
  });
});
