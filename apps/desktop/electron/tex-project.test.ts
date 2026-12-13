import { rm } from "node:fs/promises";
import JSZip from "jszip";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TexPageRun } from "./tex-page-runs";
import { createTexProject } from "./tex-project";
import { prepareTexProjectFonts } from "../tests/helpers/tex-project-fonts";

const raw = String.raw;
let fonts: string;
beforeAll(async () => { fonts = await prepareTexProjectFonts(); });
afterAll(() => rm(fonts, { recursive: true, force: true }));

/** `\answer` is used only where the material is hidden; the rest are used on the page, directly or not. */
const PREAMBLE = [
  raw`% answer: 8675309`,
  raw`\newcommand{\answer}{8675309}`,
  raw`\newcommand{\answerparts}[1]{\answer+#1}`,
  raw`\newcommand{\unit}[1]{\mathrm{#1}}`,
  raw`\newcommand{\speed}[2]{#1\,\unit{#2}}`,
  // \webonly has no TeX form, so a formula that calls it keeps its picture, with \inpicture's value in it.
  raw`\newcommand{\inpicture}{\sqrt{5}}`,
  raw`\newcommand{\webonly}{\htmlStyle{color:red}{\inpicture}}`,
  raw`\newcommand{\first}[2]{#1}`,
].join("\n");

const run = (source: string): TexPageRun => ({ kind: "math", source, x: 40, baseline: 70, width: 100, fontSize: 16,
  family: "M PLUS 1p", weight: 400, italic: false, color: "rgb(0, 0, 0)", top: 48, bottom: 80 });

/** The project's own files (not its fonts) for pages with these formulas. */
async function project(pages: string[][], options: { usedMacrosOnly?: boolean } = {}) {
  const pdf = Buffer.from("%PDF");
  const zip = await JSZip.loadAsync(await createTexProject({ reference: pdf, artwork: pdf, pages: pages.map(page => page.map(run)) },
    { pageWidthMm: 210, pageHeightMm: 297 }, PREAMBLE, { ...options, fontDirectory: fonts }));
  return new Map(await Promise.all(Object.values(zip.files).filter(file => !file.dir && !file.name.startsWith("fonts/"))
    .map(async file => [file.name, await file.async("string")] as const)));
}
const declared = (main: string) => Array.from(main.matchAll(/\\newcommand\{\\SigmaUser([a-zA-Z]+)\}/g), match => match[1]);

describe("the document macros an editable TeX project declares", () => {
  it("declares only the ones the pages reach, through other macros too, when part of the material is hidden", async () => {
    const files = await project([[raw`x=1`], [raw`v=\speed{3}{m}`, raw`\webonly+1`]], { usedMacrosOnly: true });
    expect(declared(files.get("main.tex")!)).toEqual(["unit", "speed", "inpicture"]);
    for (const [name, text] of files) expect(text, name).not.toMatch(/8675309|answer/);
    // Every call a page makes is declared, so the project still compiles.
    const calls = [...files.values()].flatMap(text => Array.from(text.matchAll(/\\SigmaUser([a-zA-Z]+)/g), match => match[1]));
    expect(declared(files.get("main.tex")!)).toEqual(expect.arrayContaining([...new Set(calls)]));

    const answers = await project([[raw`\answerparts{1}`]], { usedMacrosOnly: true });
    expect(declared(answers.get("main.tex")!)).toEqual(["answer", "answerparts"]);
  });

  it("gives a macro only a comment names no value anywhere, and keeps the author's comment", async () => {
    const sources = [raw`x=1 % teacher note: \answer`, "\\first{x}% \\answer\n{y}"];
    const files = await project([sources], { usedMacrosOnly: true });
    for (const [name, text] of files) expect.soft(text, name).not.toContain("8675309");
    expect(declared(files.get("main.tex")!)).toEqual(["first"]);
    expect(files.get("formulas/page-1-formula-1.tex")).toContain(raw`% x=1 % teacher note: \answer`);
    expect(files.get("formulas/page-1-formula-2.tex")).toContain("% \\first{x}% \\answer\n% {y}");
  });

  it("declares every macro when the whole material is exported, used or not", async () => {
    const files = await project([[raw`v=\speed{3}{m}`]]);
    expect(declared(files.get("main.tex")!)).toEqual(["answer", "answerparts", "unit", "speed", "inpicture", "first"]);
    expect(files.get("main.tex")).toContain(raw`\newcommand{\SigmaUseranswer}[0]{8675309}`);
    // Hiding part of the material changes the declarations, and the checksum of main.tex, and nothing else.
    const used = await project([[raw`v=\speed{3}{m}`]], { usedMacrosOnly: true });
    expect([...files].filter(([name, text]) => used.get(name) !== text).map(([name]) => name).sort()).toEqual(["main.tex", "page-list.tex"]);
  });
});
