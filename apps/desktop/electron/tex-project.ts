import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import JSZip from "jszip";
import { applyMathTypesetStyle, resolveMathTypesetStyle } from "@/features/rendering/core/math-typeset-style";
import { createCurrentLocaleTranslator } from "@/lib/i18n";
import { createNativeTexMath, type TexCharacters, type TexFontFamily, typesetCharacter } from "./tex-project-math";
import type { PdfOutputSessionExpectation, renderTexOutputSession } from "./pdf-output-session";
import type { TexPageRun } from "./tex-page-runs";

const tex = String.raw;
const t = createCurrentLocaleTranslator("print");
const md5 = (value: string) => createHash("md5").update(value).digest("hex").toUpperCase();
const number = (value: number) => String(Number(value.toFixed(5)));
const bp = (px: number) => number(px * 72 / 96);
const textFaces = [
  { family: "m-plus-1p", command: "Gothic" }, { family: "noto-serif-jp", command: "Mincho" },
];
const weights = [{ weight: 400, name: "Regular" }, { weight: 500, name: "Medium" }, { weight: 700, name: "Bold" }];
const special: Record<string, string> = { "\\": tex`\textbackslash{}`, "^": tex`\textasciicircum{}`,
  "~": tex`\textasciitilde{}`, " ": tex`\ ` };

/**
 * Bundled fonts LuaLaTeX tries, in order, for a character a family's own font lacks. The body text
 * (the bundled faces and added fonts) takes symbols first, since its own font is Japanese. Latin Modern
 * Sans and Mono, which `\textsf` and `\texttt` keep for Latin letters as KaTeX does, take the Gothic first.
 */
const fallbackFonts: Record<TexFontFamily, readonly string[]> = {
  text: ["noto-sans-symbols-400.ttf", "stix-two-math-400.ttf", "noto-serif-jp-400.ttf"],
  sans: ["m-plus-1p-400.ttf", "noto-sans-symbols-400.ttf", "stix-two-math-400.ttf", "noto-serif-jp-400.ttf"],
  mono: ["m-plus-1p-400.ttf", "noto-sans-symbols-400.ttf", "stix-two-math-400.ttf", "noto-serif-jp-400.ttf"],
};
const fallbackLists = (Object.keys(fallbackFonts) as TexFontFamily[]).map(family =>
  tex`\directlua{luaotfload.add_fallback("sigma${family}", {${fallbackFonts[family].map(file => `"[fonts/${file}]:mode=node"`).join(", ")}})}`);
// Declared before \defaultfontfeatures, which gives every later font the body text's fallback.
const latinModern = [
  ["setsansfont", "sans", "lmsans10-regular", "lmsans10-bold", "lmsans10-oblique", "lmsans10-boldoblique"],
  ["setmonofont", "mono", "lmmono10-regular", "lmmonolt10-bold", "lmmono10-italic", "lmmonolt10-boldoblique"],
].map(([command, family, regular, bold, italic, boldItalic]) => tex`\IfFontExistsTF{${regular}.otf}{${"\\" + command}{${regular}.otf}[BoldFont=${bold}.otf,ItalicFont=${italic}.otf,BoldItalicFont=${boldItalic}.otf,RawFeature={fallback=sigma${family}}]}{}`);

function textLiteral(value: string, characters: ReadonlySet<string>): string {
  return value.replace(/[^\u0000-\u007f]/gu, char => typesetCharacter(char, characters) ?? char)
    .replace(/[\r\n\t]/g, " ").replace(/[\\{}$&#_%^~ ]/g, char => special[char] ?? "\\" + char);
}

/**
 * The characters each family can typeset: those of its fallback fonts, which LuaLaTeX uses whatever the
 * family's own font is (an added font, or Latin Modern). The font build lists each font's code point ranges.
 */
const texCharactersCache = new Map<string, { key: string; value: TexCharacters }>();

export async function readTexCharacters(fontDirectory: string): Promise<TexCharacters> {
  const filePath = path.join(fontDirectory, "characters.json");
  const info = await stat(filePath);
  const key = `${info.size}:${info.mtimeMs}`;
  const cached = texCharactersCache.get(filePath);
  if (cached && cached.key === key) return cached.value;
  const fonts = JSON.parse(await readFile(filePath, "utf8")) as Record<string, [number, number][]>;
  const family = (files: readonly string[]) => new Set(files.flatMap(file => fonts[file].flatMap(([first, last]) =>
    Array.from({ length: last - first + 1 }, (_, offset) => String.fromCodePoint(first + offset)))));
  const value: TexCharacters = { text: family(fallbackFonts.text), sans: family(fallbackFonts.sans), mono: family(fallbackFonts.mono) };
  texCharactersCache.set(filePath, { key, value });
  return value;
}

function fontCommand(run: TexPageRun): string {
  const first = run.family.split(",")[0].replace(/["']/g, "").trim();
  const serif = /mincho|明朝|serif/i.test(first) && !/sans/i.test(first);
  const weight = run.weight >= 600 ? "Bold" : run.weight >= 500 ? "Medium" : "Regular";
  const bundled = `\\Sigma${serif ? "Mincho" : "Gothic"}${weight}`;
  if (!first || /^(M PLUS 1p|Noto Serif JP|serif|sans-serif|system-ui)$/i.test(first)) return bundled;
  if (!/^[\p{L}\p{M}\p{N} -]+$/u.test(first)) return bundled;
  return tex`\IfFontExistsTF{${first}}{\fontspec{${first}}${run.weight >= 600 ? "\\bfseries" : ""}}{${bundled}}`;
}

function renderRun(run: TexPageRun, content: string): string {
  const rgb = run.color.match(/[\d.]+/g)?.slice(0, 3).map(value =>
    Math.max(0, Math.min(255, Math.round(Number(value)))).toString(16).padStart(2, "0")).join("") ?? "000000";
  const style = fontCommand(run) + (run.italic ? tex`\itshape` : "");
  return tex`\SigmaPlace{${bp(run.x)}}{${bp(run.baseline)}}{${bp(run.width)}}{${bp(run.fontSize)}}{${style}}{${rgb}}{${content}}`;
}

const pageLayout = tex`
% Coordinates, widths and font sizes are in PDF points (bp), from the upper left.
\makeatletter
\newsavebox{\SigmaRunBox}
\newcommand{\SigmaPlace}[7]{%
  \put(#1,-#2){\fontsize{#4bp}{#4bp}\selectfont#5\color[HTML]{#6}%
    \sbox{\SigmaRunBox}{#7}%
    \ifdim\wd\SigmaRunBox>0pt
      \Gscale@div\SigmaScale{#3bp}{\wd\SigmaRunBox}%
      \scalebox{\SigmaScale}[1]{\usebox{\SigmaRunBox}}%
    \else\usebox{\SigmaRunBox}\fi}}
\newcommand{\SigmaSheet}[2]{%
  % Import at native size without graphicx adding a transparency group to the page.
  \AddToShipoutPictureBG*{\AtPageLowerLeft{%
    \saveimageresource page #1 mediabox {#2}%
    \useimageresource\lastsavedimageresourceindex}}}
\newcommand{\SigmaPage}[3]{%
  \edef\SigmaHash{\pdf@filemdfivesum{#2}}\def\SigmaExpected{#3}%
  \ifSigmaReuseLayout
    \ifnum\pdf@strcmp{\SigmaHash}{\SigmaExpected}=0\relax \SigmaSheet{#1}{reference.pdf}%
    \else \SigmaEditablePage{#1}{#2}\fi
  \else \SigmaEditablePage{#1}{#2}\fi
  \null\clearpage}
\newcommand{\SigmaCheckFile}[2]{%
  \edef\SigmaHash{\pdf@filemdfivesum{#1}}\def\SigmaExpected{#2}%
  \ifnum\pdf@strcmp{\SigmaHash}{\SigmaExpected}=0\relax\else\SigmaReuseLayoutfalse\fi}
% A web-only expression keeps its appearance until its replacement TeX file is edited.
\newcommand{\SigmaReplaceable}[4]{%
  \ifnum\pdf@strcmp{\pdf@filemdfivesum{#1}}{#2}=0\relax
    \raisebox{#3bp}{#4}%
  \else \input{#1}\fi}
\makeatother
\newcommand{\SigmaEditablePage}[2]{%
  \SigmaSheet{#1}{artwork.pdf}%
  \AddToShipoutPictureFG*{\AtPageUpperLeft{\setlength{\unitlength}{1bp}\input{#2}}}}
`;

function mainSource(size: Pick<PdfOutputSessionExpectation, "pageWidthMm" | "pageHeightMm">, declarations: string) {
  // Match the MediaBox used by PDF renderers before rounding to TeX scaled points.
  // A second mm-to-TeX conversion shifts antialiased rules even at their original coordinates.
  const paperSp = (mm: number) => Math.round(Math.fround(mm / 25.4 * 72) * 65536 * 72.27 / 72);
  const fontDeclarations = textFaces.flatMap(({ family, command }) => weights.map(({ weight, name }) => {
    const file = `${family}-${weight}.ttf`;
    return tex`\newfontfamily\Sigma${command}${name}{${file}}[Path=fonts/,ItalicFont=${file},ItalicFeatures={FakeSlant=.2}]`;
  }));
  return tex`% !TeX program = lualatex
% Edit the text and math in pages/page-001.tex, etc.
\documentclass{article}
% Paper: ${size.pageWidthMm} mm x ${size.pageHeightMm} mm
\usepackage[paperwidth=${paperSp(size.pageWidthMm)}sp,paperheight=${paperSp(size.pageHeightMm)}sp,margin=0pt]{geometry}
\usepackage{fontspec,mathtools,amssymb,graphicx,xcolor,eso-pic,pdftexcmds}
% The editor draws \vv with esvect's arrow. Without esvect (Debian and Ubuntu ship it only in
% texlive-fonts-extra), \overrightarrow keeps the project compiling.
\IfFileExists{esvect.sty}{\usepackage{esvect}}{}
\providecommand{\vv}[1]{\overrightarrow{#1}}
\pagestyle{empty}
\pdfvariable decimaldigits=5
${fallbackLists.join("\n")}
% \textsf and \texttt keep Latin Modern for Latin letters, as KaTeX does.
${latinModern.join("\n")}
\defaultfontfeatures{RawFeature={fallback=sigmatext}}
\setmainfont{m-plus-1p-400.ttf}[Path=fonts/,BoldFont=m-plus-1p-700.ttf]
${fontDeclarations.join("\n")}
\providecommand{\kyoutsuuchoice}[1]{\text{\textcircled{\scriptsize #1}}}
\providecommand{\doubleboxed}[1]{\boxed{\boxed{#1}}}
\providecommand{\thickboxed}[1]{{\setlength{\fboxrule}{1bp}\boxed{#1}}}
\providecommand{\outerthickdoubleboxed}[1]{\thickboxed{\boxed{#1}}}
${declarations}
% Set false to re-typeset even unchanged pages with LuaLaTeX.
\newif\ifSigmaReuseLayout
\SigmaReuseLayouttrue
${pageLayout}
\begin{document}
\input{page-list.tex}
\end{document}
`;
}

/**
 * `expandMacros` writes the text of the document macros in the formulas and declares none, and no source of a
 * formula that keeps its picture. An export that hides part of the material sets it: a definition, or what a
 * formula has that the pages do not show (a comment, an argument its macro drops), may state the hidden answers.
 */
export async function createTexProject(
  output: Awaited<ReturnType<typeof renderTexOutputSession>>,
  size: Pick<PdfOutputSessionExpectation, "pageWidthMm" | "pageHeightMm">,
  preamble: string,
  { expandMacros = false, fontDirectory = path.join(__dirname, "tex-fonts"), includeFonts = true }: { expandMacros?: boolean; fontDirectory?: string; includeFonts?: boolean } = {},
): Promise<Buffer> {
  const zip = new JSZip();
  const characters = await readTexCharacters(fontDirectory);
  const math = createNativeTexMath(preamble, characters);
  const declarations = expandMacros ? "" : math.declarations;
  let usesChemistry = declarations.includes("\\ce{");
  const style = (source: string) => applyMathTypesetStyle(source, resolveMathTypesetStyle());
  const list: string[] = [];
  const paperHeight = size.pageHeightMm * 96 / 25.4;
  for (const [index, runs] of output.pages.entries()) {
    const pageFile = `pages/page-${String(index + 1).padStart(3, "0")}.tex`;
    list.push("\\begingroup");
    const lines = runs.map((run, runIndex) => {
      if (run.kind === "text") return renderRun(run, textLiteral(run.source, characters.text));
      const native = math.formula(run.source, { expand: expandMacros, style });
      if (native !== null) {
        if (native.includes("\\ce{")) usesChemistry = true;
        return renderRun(run, tex`\(${native}\)`);
      }
      const replacement = `formulas/page-${index + 1}-formula-${runIndex + 1}.tex`;
      const original = expandMacros
        ? " The original source is left out, as it may state what the pages do not show."
        : " Original source:\n" + run.source.replace(/\^\^/g, "^ ^").split(/[\r\n\u2028\u2029]/).map(line => "% " + line).join("\n");
      const template = "% Replace the square with a native LaTeX expression." + original + "\n" + tex`\(\square\)` + "\n";
      zip.file(replacement, template);
      list.push(tex`\SigmaCheckFile{${replacement}}{${md5(template)}}`);
      const crop = [run.x, paperHeight - run.bottom, run.x + run.width, paperHeight - run.top].map(bp).join(" ");
      const graphic = tex`\includegraphics[page=${index + 1},viewport=${crop},clip]{reference.pdf}`;
      return renderRun(run, tex`\SigmaReplaceable{${replacement}}{${md5(template)}}{${bp(run.baseline - run.bottom)}}{${graphic}}`);
    });
    const source = ["% x, baseline, width, font size, font, RGB, editable content", ...lines, ""].join("\n");
    zip.file(pageFile, source);
    list.push(tex`\SigmaPage{${index + 1}}{${pageFile}}{${md5(source)}}`, "\\endgroup");
  }
  const main = mainSource(size, usesChemistry ? `\\usepackage[version=4]{mhchem}\n${declarations}` : declarations);
  list.unshift(tex`\SigmaCheckFile{\jobname.tex}{${md5(main)}}`);
  zip.file("main.tex", main);
  zip.file("page-list.tex", list.join("\n") + "\n");
  zip.file("reference.pdf", output.reference);
  zip.file("artwork.pdf", output.artwork);
  if (includeFonts) {
    const fontFiles = [
      ...textFaces.flatMap(({ family }) => weights.map(({ weight }) => `${family}-${weight}.ttf`)),
      "noto-sans-symbols-400.ttf", "stix-two-math-400.ttf",
      ...[...textFaces.map(face => face.family), "noto-sans-symbols", "stix-two-math"].map(family => family + "-LICENSE.txt"),
    ];
    for (const name of fontFiles) {
      zip.file("fonts/" + name, await readFile(path.join(fontDirectory, name)));
    }
  }
  zip.file("README.txt", t("texProject.instructions") + "\n");
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE", compressionOptions: { level: 3 } });
}
