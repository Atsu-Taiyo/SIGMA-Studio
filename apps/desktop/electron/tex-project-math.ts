import { namedColors } from "@csstools/color-helpers";
import katex from "katex";
import "katex/contrib/mhchem";
import { SIGMA_KATEX_MACROS, SIGMA_MATHLIVE_MACROS, trustSigmaKatexMacro } from "@/lib/math-macros";
import { normalizePhysicsTex } from "@/lib/physics-tex";
import { parseTexPreamble, type TexMacroDefinition } from "@/lib/tex-preamble";
import { MATH_TYPESET_COMMANDS } from "@/features/rendering/core/math-typeset-style";

/**
 * The commands a formula may use to become editable TeX. KaTeX accepts more than LuaLaTeX does with
 * the project preamble (mathtools, amssymb, xcolor, esvect or its fallback, the SIGMA macros), so
 * anything not listed keeps the original appearance. `tests/helpers/tex-math-samples.ts` uses every entry,
 * and CI typesets those samples in one LuaLaTeX run: add a sample with each new entry.
 */
export const TEX_MATH_COMMANDS: ReadonlySet<string> = new Set(`
  alpha beta gamma delta epsilon varepsilon zeta eta theta vartheta iota kappa lambda mu nu xi pi
  rho varrho sigma varsigma tau upsilon phi varphi chi psi omega varpi
  Gamma Delta Theta Lambda Xi Pi Sigma Upsilon Phi Psi Omega
  aleph beth hbar imath jmath ell wp Re Im partial nabla infty emptyset varnothing prime backprime
  angle measuredangle triangle exists nexists forall neg
  frac dfrac tfrac cfrac sqrt binom dbinom tbinom
  sum prod coprod int iint iiint oint bigcap bigcup bigodot bigoplus bigotimes bigsqcup biguplus
  bigvee bigwedge bigtriangleup bigtriangledown limits nolimits substack
  sin cos tan sec csc cot arcsin arccos arctan sinh cosh tanh exp ln log lg lim liminf limsup
  max min sup inf det dim ker deg gcd arg Pr bmod pmod operatorname
  pm mp times div cdot ast star circ bullet cap cup setminus oplus ominus otimes oslash odot
  dagger ddagger amalg wr diamond triangleleft triangleright land lor
  ne neq le leq ge geq leqq geqq lessapprox gtrapprox lesssim gtrsim ll gg prec succ preceq
  succeq sim backsim simeq approx cong equiv asymp doteq fallingdotseq triangleq propto models vdash
  bowtie smile frown
  in ni notin subset supset subseteq supseteq subsetneq supsetneq sqsubset sqsupset sqsubseteq
  sqsupseteq mid nmid parallel nparallel shortmid perp because therefore circledast not
  to gets leftarrow rightarrow leftrightarrow Leftarrow Rightarrow Leftrightarrow longleftarrow
  longrightarrow longleftrightarrow Longleftarrow Longrightarrow Longleftrightarrow iff implies
  mapsto longmapsto hookrightarrow leftarrowtail rightarrowtail twoheadleftarrow twoheadrightarrow
  leftharpoonup leftharpoondown rightharpoonup rightharpoondown rightleftharpoons rightsquigarrow
  leftrightsquigarrow uparrow downarrow updownarrow nearrow searrow swarrow nwarrow
  hat widehat tilde widetilde bar overline underline acute grave check breve dot ddot mathring vec
  vv overrightarrow overleftarrow overleftrightarrow overbrace underbrace overset underset
  left right big Big bigg Bigg bigl Bigl biggl Biggl bigr Bigr biggr Biggr
  langle rangle lfloor rfloor lceil rceil lbrace rbrace lbrack rbrack lgroup rgroup
  vert Vert lvert rvert lVert rVert
  cdots ldots dots vdots ddots cdotp colon quad qquad
  mathbb mathbf mathcal mathfrak mathit mathnormal mathrm mathsf mathtt boldsymbol
  displaystyle textstyle scriptstyle scriptscriptstyle
  mathop mathrel mathord mathbin mathpunct mathinner mathopen mathclose
  phantom hphantom vphantom smash boxed doubleboxed thickboxed outerthickdoubleboxed
  hline color textcolor kyoutsuuchoice ce
  text textbf textit textrm textsf texttt textnormal
`.trim().split(/\s+/));

/** The text families main.tex sets up, each with its own bundled fallback fonts and so its own characters. */
export type TexFontFamily = "text" | "sans" | "mono";
/** Characters each family can typeset, from the cmaps of the fonts main.tex gives it. */
export type TexCharacters = Readonly<Record<TexFontFamily, ReadonlySet<string>>>;
// Text commands typeset their argument in text mode, where TeX math syntax stops LuaLaTeX. null keeps
// the family around it.
const TEXT_SWITCHES: Readonly<Record<string, TexFontFamily | null>> = {
  text: null, textbf: null, textit: null, kyoutsuuchoice: null, textrm: "text", textnormal: "text",
  textsf: "sans", texttt: "mono",
};
const TEXT_COMMANDS = new Set(Object.keys(TEXT_SWITCHES));
/** Uppercase Greek, which LaTeX sets in the current math alphabet as it does letters and digits. */
const UPPERCASE_GREEK = new Set(["Gamma", "Delta", "Theta", "Lambda", "Xi", "Pi", "Sigma", "Upsilon", "Phi", "Psi", "Omega"]);
type MathAlphabet = { letters: RegExp; greek: boolean };
/**
 * The letters, digits and uppercase Greek each math alphabet's font draws. \mathcal and \mathbb have
 * capitals only (LuaLaTeX drops or replaces the rest), and the text fonts fontspec gives \mathrm and
 * the others have nothing where LaTeX puts uppercase Greek.
 */
const MATH_ALPHABETS: Readonly<Record<string, MathAlphabet>> = {
  ...Object.fromEntries(["mathrm", "mathsf", "mathtt", "mathbf", "mathit", "mathfrak", "operatorname"]
    .map(name => [name, { letters: /^[A-Za-z0-9]$/, greek: false }])),
  mathnormal: { letters: /^[A-Za-z0-9]$/, greek: true }, boldsymbol: { letters: /^[A-Za-z0-9]$/, greek: true },
  mathcal: { letters: /^[A-Z]$/, greek: false }, mathbb: { letters: /^[A-Z]$/, greek: false },
};
/**
 * Every font switch the export accepts, with the family whose characters it may contain. Math alphabets
 * set characters outside ASCII with `\text`, so in the run's text family.
 * `tests/helpers/tex-math-samples.ts` typesets every switch with every kind of character.
 */
export const FONT_SWITCHES: Readonly<Record<string, TexFontFamily | null>> = {
  ...TEXT_SWITCHES, ...Object.fromEntries(Object.keys(MATH_ALPHABETS).map(name => [name, "text"])),
};
const TEXT_SPACES = new Set(["quad", "qquad"]);
// Columns per row LuaLaTeX allows: amsmath's matrices stop at MaxMatrixCols (10).
const ENVIRONMENTS: Record<string, { columns: number; rules: boolean }> = {
  aligned: { columns: Infinity, rules: false }, gathered: { columns: 1, rules: false },
  cases: { columns: 2, rules: false }, smallmatrix: { columns: Infinity, rules: false },
  array: { columns: 0, rules: true },
  ...Object.fromEntries(["matrix", "pmatrix", "bmatrix", "Bmatrix", "vmatrix", "Vmatrix"]
    .map(name => [name, { columns: 10, rules: true }])),
};
/** Units both KaTeX and LaTeX read after `\\`. */
const ROW_SPACE = /^\s*[+-]?(?:\d+(?:\.\d*)?|\.\d+)\s*(?:pt|mm|cm|in|bp|pc|dd|cc|sp|em|ex)\s*$/;
const TOKEN = /\\begin\{([a-zA-Z*]+)\}|\\end\{([a-zA-Z*]+)\}|\\([a-zA-Z]+)|\\([\s\S])|#([1-9])|([ \t\r\n]+)|([\s\S])/gu;
// KaTeX reads any whitespace as one space. In LuaLaTeX a blank line ends the paragraph, which stops
// math ("Missing $ inserted") and `\text`. Math gets one space instead; text keeps the original appearance.
const BLANK_LINE = /\n[ \t]*\n/;

/**
 * Characters KaTeX draws in math exactly as a listed command (the tests render both). LuaLaTeX's math
 * fonts drop the character itself without an error, so the TeX uses the command.
 */
export const MATH_CHARACTERS: Readonly<Record<string, string>> = {
  "¬": "\\neg", "±": "\\pm", "·": "\\cdotp", "×": "\\times", "÷": "\\div", "Γ": "\\Gamma", "Δ": "\\Delta",
  "Θ": "\\Theta", "Λ": "\\Lambda", "Ξ": "\\Xi", "Π": "\\Pi", "Σ": "\\Sigma", "Υ": "\\Upsilon", "Φ": "\\Phi",
  "Ψ": "\\Psi", "Ω": "\\Omega", "α": "\\alpha", "β": "\\beta", "γ": "\\gamma", "δ": "\\delta",
  "ε": "\\varepsilon", "ζ": "\\zeta", "η": "\\eta", "θ": "\\theta", "ι": "\\iota", "κ": "\\kappa",
  "λ": "\\lambda", "μ": "\\mu", "ν": "\\nu", "ξ": "\\xi", "π": "\\pi", "ρ": "\\rho", "ς": "\\varsigma",
  "σ": "\\sigma", "τ": "\\tau", "υ": "\\upsilon", "φ": "\\varphi", "χ": "\\chi", "ψ": "\\psi",
  "ω": "\\omega", "ϑ": "\\vartheta", "ϕ": "\\phi", "ϖ": "\\varpi", "ϱ": "\\varrho", "ϵ": "\\epsilon",
  "…": "\\ldots", "′": "\\prime", "ℏ": "\\hbar", "ℑ": "\\Im", "ℓ": "\\ell", "℘": "\\wp", "ℜ": "\\Re",
  "ℵ": "\\aleph", "ℶ": "\\beth", "←": "\\gets", "↑": "\\uparrow", "→": "\\to", "↓": "\\downarrow",
  "↔": "\\leftrightarrow", "↕": "\\updownarrow", "↖": "\\nwarrow", "↗": "\\nearrow", "↘": "\\searrow",
  "↙": "\\swarrow", "↞": "\\twoheadleftarrow", "↠": "\\twoheadrightarrow", "↢": "\\leftarrowtail",
  "↣": "\\rightarrowtail", "↦": "\\mapsto", "↪": "\\hookrightarrow", "↭": "\\leftrightsquigarrow",
  "↼": "\\leftharpoonup", "↽": "\\leftharpoondown", "⇀": "\\rightharpoonup", "⇁": "\\rightharpoondown",
  "⇌": "\\rightleftharpoons", "⇐": "\\Leftarrow", "⇒": "\\Rightarrow", "⇔": "\\Leftrightarrow",
  "⇝": "\\rightsquigarrow", "∀": "\\forall", "∂": "\\partial", "∃": "\\exists", "∇": "\\nabla", "∈": "\\in",
  "∉": "\\notin", "∋": "\\ni", "∏": "\\prod", "∐": "\\coprod", "∑": "\\sum", "−": "-", "∓": "\\mp",
  "∖": "\\setminus", "∗": "\\ast", "∘": "\\circ", "∙": "\\bullet", "∝": "\\propto", "∞": "\\infty",
  "∠": "\\angle", "∡": "\\measuredangle", "∣": "\\mid", "∤": "\\nmid", "∦": "\\nparallel", "∧": "\\land",
  "∨": "\\lor", "∩": "\\cap", "∪": "\\cup", "∫": "\\int", "∬": "\\iint", "∭": "\\iiint", "∮": "\\oint",
  "∴": "\\therefore", "∵": "\\because", "∼": "\\sim", "∽": "\\backsim", "≀": "\\wr", "≃": "\\simeq",
  "≅": "\\cong", "≈": "\\approx", "≍": "\\asymp", "≐": "\\doteq", "≒": "\\fallingdotseq", "≜": "\\triangleq",
  "≠": "\\ne", "≡": "\\equiv", "≤": "\\le", "≥": "\\ge", "≦": "\\leqq", "≧": "\\geqq", "≪": "\\ll",
  "≫": "\\gg", "≲": "\\lesssim", "≳": "\\gtrsim", "≺": "\\prec", "≻": "\\succ", "⊂": "\\subset",
  "⊃": "\\supset", "⊆": "\\subseteq", "⊇": "\\supseteq", "⊊": "\\subsetneq", "⊋": "\\supsetneq",
  "⊏": "\\sqsubset", "⊐": "\\sqsupset", "⊑": "\\sqsubseteq", "⊒": "\\sqsupseteq", "⊕": "\\oplus",
  "⊖": "\\ominus", "⊗": "\\otimes", "⊘": "\\oslash", "⊙": "\\odot", "⊛": "\\circledast", "⊢": "\\vdash",
  "⋀": "\\bigwedge", "⋁": "\\bigvee", "⋂": "\\bigcap", "⋃": "\\bigcup", "⋅": "\\cdot", "⋈": "\\bowtie",
  "⋮": "\\vdots", "⋯": "\\cdots", "⋱": "\\ddots", "⌈": "\\lceil", "⌉": "\\rceil", "⌊": "\\lfloor",
  "⌋": "\\rfloor", "⌢": "\\frown", "⌣": "\\smile", "⟂": "\\perp", "⟨": "\\langle", "⟩": "\\rangle",
  "⟮": "\\lgroup", "⟯": "\\rgroup", "⟵": "\\longleftarrow", "⟶": "\\longrightarrow",
  "⟷": "\\longleftrightarrow", "⟸": "\\Longleftarrow", "⟹": "\\Longrightarrow", "⟺": "\\Longleftrightarrow",
  "⟼": "\\longmapsto", "⨀": "\\bigodot", "⨁": "\\bigoplus", "⨂": "\\bigotimes", "⨄": "\\biguplus",
  "⨆": "\\bigsqcup", "⪅": "\\lessapprox", "⪆": "\\gtrapprox", "⪯": "\\preceq", "⪰": "\\succeq",
};
// KaTeX draws these with its own font, LaTeX has them only as text (`\degree` needs gensymb).
const TEXT_SYMBOLS = new Set(["°"]);
// KaTeX reports these for characters it draws with the text font. LuaLaTeX can do the same with `\text`.
const TEXT_IN_MATH = new Set(["unicodeTextInMathMode", "unknownSymbol", "symbolNotInFont"]);
const drawnAsText = new Map<string, boolean>();
/** Squared and parenthesized characters (㎝, ㌔, ㈱) stand for the characters they spell. */
const SPELLED_OUT = /^[\u3200-\u3243\u3300-\u33ff]$/u;
// Windows (CP932) writes the wave dash of JIS X 0208 as FULLWIDTH TILDE, which the fonts lack.
const SAME_CHARACTER: Readonly<Record<string, string>> = { "～": "〜" };

/**
 * How text-mode TeX writes one character: as itself when a bundled font has it, as the same character
 * the fonts have (㎝ as cm, ～ as 〜), or null when LuaLaTeX would drop it.
 */
export function typesetCharacter(char: string, characters: ReadonlySet<string>): string | null {
  if (characters.has(char)) return char;
  if (Object.hasOwn(SAME_CHARACTER, char)) return characters.has(SAME_CHARACTER[char]) ? SAME_CHARACTER[char] : null;
  if (!SPELLED_OUT.test(char)) return null;
  // A digit after a letter is an exponent in the squared units: ㎡ is m², ㎨ is m∕s².
  const spelled = char.normalize("NFKC").replace(/(?<=\p{L})[23]/gu, digit => digit === "2" ? "²" : "³");
  return spelled !== char && Array.from(spelled).every(part => characters.has(part)) ? spelled : null;
}

/** A character outside ASCII in math, as TeX that draws it as KaTeX does, or null. */
function mathCharacter(char: string, characters: ReadonlySet<string>): string | null {
  const command = MATH_CHARACTERS[char];
  if (command) return /^\\[a-zA-Z]+$/.test(command) ? command + " " : command;
  let text = drawnAsText.get(char);
  if (text === undefined) {
    const codes: string[] = [];
    try {
      katex.renderToString(char, { output: "html", throwOnError: true, strict: code => {
        codes.push(code);
        return "ignore";
      } });
      text = TEXT_SYMBOLS.has(char) || (codes.length > 0 && codes.every(code => TEXT_IN_MATH.has(code)));
    } catch {
      text = false;
    }
    drawnAsText.set(char, text);
  }
  const typeset = text ? typesetCharacter(char, characters) : null;
  return typeset === null ? null : `{\\text{${typeset}}}`;
}

type Token = { raw: string; begin?: string; end?: string; word?: string; symbol?: string; parameter?: string; space?: string };
type Macros = Readonly<Record<string, TexMacroDefinition>>;
type Frame = { kind: "group"; alphabet?: MathAlphabet } | { kind: "left" }
  | { kind: "rows"; env: string; columns: number; cells: number; rules: boolean; rowStart: boolean };

/** KaTeX's color syntax, as xcolor's HTML model. Alpha and names CSS does not know have no xcolor form. */
export function texColor(spec: string): string | null {
  const value = spec.toLowerCase();
  const hex = /^#?([0-9a-f]{6})$/.exec(value)?.[1] ?? /^#([0-9a-f]{3})$/.exec(value)?.[1].replace(/./g, "$&$&");
  if (hex) return hex.toUpperCase();
  const rgb = Object.hasOwn(namedColors, value) ? namedColors[value as keyof typeof namedColors] : null;
  return rgb ? rgb.map(channel => channel.toString(16).padStart(2, "0")).join("").toUpperCase() : null;
}

function tokenize(source: string): Token[] {
  return Array.from(source.matchAll(TOKEN), ([raw, begin, end, word, symbol, parameter, space]) =>
    ({ raw, begin, end, word, symbol, parameter, space }));
}

/** A comment or `\verb`: in the text after it TeX reads no commands and no braces, but `tokenize` does. */
const startsLiteralText = (token: Token) => token.raw === "%" || token.word === "verb";

/** Tokens as source again. A control word keeps a space, which TeX skips, before a letter that follows it. */
function untokenize(tokens: readonly Token[]): string {
  return tokens.map((token, index) => token.word && /^\p{L}/u.test(tokens[index + 1]?.raw ?? "") ? token.raw + " " : token.raw).join("");
}

// KaTeX stops expanding there too (`complete`).
const MAX_EXPANSIONS = 1000;
const MAX_EXPANDED_TOKENS = 20_000;

/** The argument TeX reads at `index`, after any spaces, or null when there is none. */
function readArgument(tokens: readonly Token[], index: number): { tokens: Token[]; end: number } | null {
  while (tokens[index]?.space) index++;
  const first = tokens[index];
  if (!first || first.raw === "}" || first.begin || first.end || first.parameter) return null;
  if (first.raw !== "{") return { tokens: [first], end: index + 1 };
  for (let close = index, depth = 0; close < tokens.length; close++) {
    if (tokens[close].raw === "{") depth++;
    else if (tokens[close].raw === "}" && --depth === 0) return { tokens: tokens.slice(index + 1, close), end: close + 1 };
  }
  return null;
}

/**
 * `source` with every call of `macros` replaced by its definition, the arguments put in as TeX reads
 * them, or null when that cannot be done the same way TeX does it: a missing argument, an argument TeX
 * would read as one token (`\begin` without its name), a parameter the definition does not have,
 * a comment or `\verb`, or a recursion. `plain` also refuses a call that is not a `plainCall`.
 */
function expandMacros(source: string, macros: Macros, plain = false): string | null {
  const tokens = tokenize(source);
  if (tokens.some(startsLiteralText)) return null;
  let expansions = 0;
  for (let index = 0; index < tokens.length;) {
    const token = tokens[index];
    // A lone backslash would join whatever an expansion puts after it.
    if (token.raw === "\\") return null;
    if (!token.word || !Object.hasOwn(macros, token.word)) {
      index++;
      continue;
    }
    if (++expansions > MAX_EXPANSIONS) return null;
    const macro = macros[token.word];
    const args: Token[][] = [];
    let end = index + 1;
    // TeX skips spaces after a control word and before each argument.
    while (tokens[end]?.space) end++;
    if (plain && !plainCall(tokens, index, macro.args)) return null;
    while (args.length < macro.args) {
      const argument = readArgument(tokens, end);
      if (!argument) return null;
      args.push(argument.tokens);
      end = argument.end;
    }
    const body: Token[] = [];
    for (const part of tokenize(macro.def)) {
      if (startsLiteralText(part)) return null;
      if (!part.parameter) body.push(part);
      else if (Number(part.parameter) <= macro.args) body.push(...args[Number(part.parameter) - 1]);
      else return null;
    }
    tokens.splice(index, end - index, ...body);
    if (tokens.length > MAX_EXPANDED_TOKENS) return null;
  }
  return expansions ? untokenize(tokens) : source;
}

/**
 * Whether the arguments of the call at `index` are all in braces, not empty and with nothing between them.
 * The editor (MathLive's `scanMacro`) takes a whole expression for an argument without braces
 * (`\blankbox\sqrt{x}`), a space for an argument, and the next expression for an empty one. TeX does not, and
 * would typeset what the editor drops. Nor may an `@` follow the name: KaTeX, which draws what MathLive cannot,
 * reads `\answer@key` as the call of another macro.
 */
function plainCall(tokens: readonly Token[], index: number, args: number): boolean {
  if (tokens[index + 1]?.raw === "@") return false;
  for (let end = index + 1; args > 0; args--) {
    const argument = tokens[end]?.raw === "{" ? readArgument(tokens, end) : null;
    if (!argument?.tokens.length) return false;
    end = argument.end;
  }
  return true;
}

/** Commands that draw something by themselves. Not `\not`, which is drawn over what follows it. */
export const DRAWN_COMMANDS: ReadonlySet<string> = new Set([...Object.values(MATH_CHARACTERS).map(command => command.slice(1)).filter(Boolean), ...`
  imath jmath emptyset varnothing backprime triangle nexists bigtriangleup bigtriangledown
  sin cos tan sec csc cot arcsin arccos arctan sinh cosh tanh exp ln log lg lim liminf limsup
  max min sup inf det dim ker deg gcd arg Pr bmod star dagger ddagger amalg diamond triangleleft triangleright
  neq leq geq models parallel shortmid leftarrow rightarrow iff implies
  lbrace rbrace lbrack rbrack vert Vert lvert rvert lVert rVert dots colon
`.trim().split(/\s+/)]);

/** Whether an argument certainly draws something, if only a space: a character that is not in the name of a color. */
function draws(argument: { tokens: readonly Token[] } | null): boolean {
  const tokens = argument?.tokens ?? [];
  for (let index = 0; index < tokens.length; index++) {
    const { raw, word, symbol, space, begin, end } = tokens[index];
    if (word === "color" || word === "textcolor") index = (readArgument(tokens, index + 1)?.end ?? tokens.length) - 1;
    else if (word ? DRAWN_COMMANDS.has(word) || word === "quad" || word === "qquad" : symbol === " " || symbol === undefined && !space && !begin && !end && !/[{}&^_~]/.test(raw)) return true;
  }
  return false;
}

/** With one of these in the label of an `\overset`, or in a `\mathbb`, the editor draws nothing of the formula. */
const UNDRAWN_IN_LABELS: ReadonlySet<string> = new Set(["not", "longleftarrow", "longrightarrow", "longleftrightarrow"]);

/**
 * Whether the editor draws all that TeX states for `tex`, a formula without document macros. The cases
 * come from comparing the two for every entry of TEX_MATH_COMMANDS.
 */
function drawnInFull(tex: string): boolean {
  const tokens = tokenize(tex);
  return tokens.every(({ word, begin }, index) => {
    const first = word || begin === "array" ? readArgument(tokens, index + 1) : null;
    if ((word === "overset" || word === "underset" || word === "mathbb") && first?.tokens.some(token => UNDRAWN_IN_LABELS.has(token.word ?? ""))) return false;
    // Without a base the label is not drawn.
    if (word === "overset" || word === "underset") return !!first && draws(readArgument(tokens, first.end));
    // These leave the room of their argument.
    if (word === "phantom" || word === "hphantom" || word === "vphantom") return false;
    // The editor cannot draw one without a base that has a script.
    if (word === "mathop") return draws(first);
    // Without a name the formula is shown as its source.
    if (word === "operatorname") return draws(first?.tokens[0]?.raw === "*" ? readArgument(tokens, first.end) : first);
    // The option is read, not drawn.
    if (word === "cfrac" || word === "smash") return first?.tokens[0]?.raw !== "[";
    if (word === "underbrace") {
      // With both scripts, KaTeX, which draws what MathLive cannot, leaves out the subscript.
      const scripts = new Set<string>();
      for (let end = first?.end ?? tokens.length; end < tokens.length;) {
        const { raw, space } = tokens[end];
        if (!space && !/^[_^']$/.test(raw)) break;
        if (!space) scripts.add(raw);
        end = raw === "_" || raw === "^" ? readArgument(tokens, end + 1)?.end ?? tokens.length : end + 1;
      }
      return scripts.size < 2;
    }
    // For an empty argument of its own macros too the editor takes what comes next: `=` in `\doubleboxed{}=x`, and
    // the end of the group in `\frac{\doubleboxed{}}{2}`, after which it loses parts of the formula.
    if (word && Object.hasOwn(SIGMA_MATHLIVE_MACROS, word)) return !!first && (first.tokens.length > 0 || tokens.slice(first.end).every(({ raw, space }) => space || raw === "}"));
    // An array without columns has no cells.
    return begin !== "array" || !!first?.tokens.some(({ raw }) => /^[lcr]$/.test(raw));
  });
}

/**
 * mhchem reads its argument as a separate language. Pass only literal chemistry,
 * numeric scripts and plain labels to LuaLaTeX. In particular, no user macros,
 * TeX comments, phantom arguments or embedded math can slip through this group.
 */
function chemistryBody(body: string, characters: TexCharacters): string | null {
  if (BLANK_LINE.test(body)) return null;
  const normalized = body.replace(/\s+/g, " ").trim()
    .replace(/\[([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+)\]/gu, "[\\text{$1}]");
  for (const char of normalized) if (char.codePointAt(0)! > 127 && !characters.text.has(char)) return null;

  // Remove only complete, supported labels and scripts before checking the literal alphabet.
  const literal = normalized
    .replace(/\[(?:\\Delta|\\text\{[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+\})\]/gu, "")
    .replace(/[_^]\{\d+[+-]?\}|\^(?:\d+[+-]?|[+-]|(?= |$))/g, "");
  if (!literal || /[^a-zA-Z0-9.+*()=<>[\] -]/.test(literal)) return null;
  if (/\[|\]/.test(literal.replace(/\[[^[\]]+\]/g, ""))) return null;
  return normalized;
}

/**
 * Only shapes LuaLaTeX is known to typeset become runnable TeX; anything else returns null and keeps
 * the original appearance. The editor can display imported, unfinished, or web-only expressions.
 */
function nativeMath(source: string, custom: ReadonlySet<string>, characters: TexCharacters, args = 0): string | null {
  const value = normalizePhysicsTex(source, custom);
  if (/\^\^|[\u0000-\u0008\u000b-\u001f\u007f]/u.test(value)) return null;
  const tokens = tokenize(value);
  const frames: Frame[] = [];
  let index = 0;
  let result = "";

  const skipSpaces = () => {
    while (tokens[index]?.space) {
      result += " ";
      index++;
    }
  };
  /** A braced argument with no nested groups, such as a color or an array's columns. */
  const literal = (): string | null => {
    skipSpaces();
    if (tokens[index]?.raw !== "{") return null;
    let text = "";
    for (index++; index < tokens.length; index++) {
      const token = tokens[index];
      if (token.raw === "}") {
        index++;
        return text;
      }
      if (token.raw === "{" || token.word || token.symbol || token.begin || token.end) return null;
      text += token.raw;
    }
    return null;
  };
  /** A text argument in `family`: TeX math syntax and characters that family lacks keep the original appearance. */
  const textGroup = (family: TexFontFamily): boolean => {
    skipSpaces();
    if (tokens[index]?.raw !== "{") return false;
    let depth = 0;
    for (; index < tokens.length; index++) {
      const token = tokens[index];
      if (token.space) {
        if (BLANK_LINE.test(token.space)) return false;
        result += " ";
        continue;
      }
      if (token.raw > "\u007f") {
        const typeset = typesetCharacter(token.raw, characters[family]);
        if (typeset === null) return false;
        // LuaLaTeX reads letters outside ASCII as letters: \quad合 would be one undefined command.
        result += (/\\[a-zA-Z]+$/.test(result) ? " " : "") + typeset;
        continue;
      }
      result += token.raw;
      if (token.raw === "{") depth++;
      else if (token.raw === "}") {
        if (--depth === 0) {
          index++;
          return true;
        }
      } else if (token.word) {
        if (TEXT_COMMANDS.has(token.word) && token.word !== "kyoutsuuchoice") {
          index++;
          if (!textGroup(TEXT_SWITCHES[token.word] ?? family)) return false;
          index--;
        } else if (!TEXT_SPACES.has(token.word)) return false;
      } else if (token.symbol !== undefined) {
        if (!"%&#_${} ,".includes(token.symbol)) return false;
      } else if (token.parameter) {
        if (Number(token.parameter) > args) return false;
      } else if (token.begin || token.end || /^[\\$&#^_%]$/.test(token.raw)) return false;
    }
    return false;
  };
  /** Whether the innermost math alphabet's font draws a letter, digit or uppercase Greek letter. */
  const drawn = (letter: string, alphabet = frames.findLast(frame => frame.kind === "group" && frame.alphabet)) => {
    const font = alphabet?.kind === "group" ? alphabet.alphabet : undefined;
    if (!font) return true;
    return UPPERCASE_GREEK.has(letter) ? font.greek : !/^[A-Za-z0-9]$/.test(letter) || font.letters.test(letter);
  };
  const rowStart = (value: boolean) => {
    const frame = frames.at(-1);
    if (frame?.kind === "rows") frame.rowStart = value;
  };

  while (index < tokens.length) {
    const token = tokens[index++];
    const frame = frames.at(-1);
    if (token.space) {
      result += " ";
      continue;
    }
    if (token.begin) {
      const shape = ENVIRONMENTS[token.begin];
      if (!shape) return null;
      result += token.raw;
      let columns = shape.columns;
      if (token.begin === "array") {
        const spec = literal();
        if (spec === null || !/^[lcr| ]+$/.test(spec)) return null;
        columns = spec.replace(/[| ]/g, "").length;
        result += `{${spec}}`;
      }
      rowStart(false);
      frames.push({ kind: "rows", env: token.begin, columns, cells: 1, rules: shape.rules, rowStart: true });
      continue;
    }
    if (token.end) {
      if (frame?.kind !== "rows" || frame.env !== token.end) return null;
      frames.pop();
      result += token.raw;
      continue;
    }
    if (token.word === "hline") {
      if (frame?.kind !== "rows" || !frame.rules || !frame.rowStart) return null;
      result += token.raw;
      continue;
    }
    rowStart(false);
    if (token.word) {
      if (custom.has(token.word)) {
        result += "\\SigmaUser" + token.word;
        continue;
      }
      if (!TEX_MATH_COMMANDS.has(token.word) || !drawn(token.word)) return null;
      if (token.word === "ce") {
        skipSpaces();
        const arg = readArgument(tokens, index);
        if (!arg || tokens[index]?.raw !== "{") return null;
        const body = chemistryBody(untokenize(arg.tokens), characters);
        if (body === null) return null;
        result += "\\ce{" + body + "}";
        index = arg.end;
        continue;
      }
      if (token.word === "color" || token.word === "textcolor") {
        const color = literal();
        const hex = color === null ? null : texColor(color);
        if (hex === null) return null;
        result += `\\${token.word}[HTML]{${hex}}`;
        continue;
      }
      result += token.raw;
      if (TEXT_COMMANDS.has(token.word)) {
        if (!textGroup(TEXT_SWITCHES[token.word] ?? "text")) return null;
      } else if (token.word === "left") {
        frames.push({ kind: "left" });
      } else if (token.word === "right") {
        if (frame?.kind !== "left") return null;
        frames.pop();
      } else if (Object.hasOwn(MATH_ALPHABETS, token.word)) {
        if (token.word === "operatorname" && tokens[index]?.raw === "*") result += tokens[index++].raw;
        skipSpaces();
        const alphabet = { kind: "group" as const, alphabet: MATH_ALPHABETS[token.word] };
        const next = tokens[index++];
        if (next?.raw === "{") {
          frames.push(alphabet);
        } else if (!next || !(/^[A-Za-z0-9]$/.test(next.raw) || UPPERCASE_GREEK.has(next.word ?? "")) ||
          !drawn(next.word ?? next.raw, alphabet)) {
          // A single letter as the argument (\mathbb R) is checked here; anything else keeps the original.
          return null;
        }
        result += next.raw;
      } else if (token.word === "substack") {
        skipSpaces();
        if (tokens[index]?.raw !== "{") return null;
        result += tokens[index++].raw;
        frames.push({ kind: "rows", env: "", columns: 1, cells: 1, rules: false, rowStart: true });
      }
      continue;
    }
    if (token.symbol === "\\") {
      if (frame?.kind !== "rows") return null;
      result += token.raw;
      frame.cells = 1;
      frame.rowStart = true;
      if (tokens[index]?.raw === "[") {
        const close = tokens.findIndex((candidate, position) => position > index && candidate.raw === "]");
        const space = close < 0 ? "" : tokens.slice(index + 1, close).map(candidate => candidate.raw).join("");
        if (!ROW_SPACE.test(space)) return null;
        result += `[${space}]`;
        index = close + 1;
      } else {
        // KaTeX shows a later "[" or "*" as content, but LaTeX's array reads it as an option of `\\`.
        let next = index;
        while (tokens[next]?.space) next++;
        if (tokens[next]?.raw === "[" || tokens[next]?.raw === "*") result += "{}";
      }
      continue;
    }
    if (token.symbol !== undefined) {
      if (!"{}%#_$&|,!:;> /".includes(token.symbol)) return null;
      result += token.raw;
      continue;
    }
    if (token.parameter) {
      if (Number(token.parameter) > args) return null;
      result += token.raw;
      continue;
    }
    if (token.raw === "{") {
      frames.push({ kind: "group" });
    } else if (token.raw === "}") {
      if (frame?.kind === "group" || (frame?.kind === "rows" && frame.env === "")) frames.pop();
      else return null;
    } else if (token.raw === "&") {
      if (frame?.kind !== "rows" || ++frame.cells > frame.columns) return null;
    } else if ("%$#\\".includes(token.raw)) {
      return null;
    } else if (token.raw > "\u007f") {
      const tex = mathCharacter(token.raw, characters.text);
      if (tex === null || !drawn(/^\\([a-zA-Z]+) $/.exec(tex)?.[1] ?? "")) return null;
      result += tex;
      continue;
    }
    if (!drawn(token.raw)) return null;
    result += token.raw;
  }
  return frames.length ? null : result;
}

/**
 * `characters` are the ones each family's fonts have (see `readTexCharacters`). A formula is checked
 * with its document macros expanded, as LaTeX typesets it.
 */
export function createNativeTexMath(preamble: string, characters: TexCharacters) {
  const definitions: Macros = parseTexPreamble(preamble).macros;
  const names = new Set(Object.keys(definitions));
  const macros = { ...SIGMA_KATEX_MACROS, ...Object.fromEntries([...names].map(name => [`\\${name}`, normalizePhysicsTex(definitions[name].def, names)])) };
  // The definitions main.tex declares, so that the TeX can keep a formula's macro calls. A definition
  // that calls one with no TeX form has none either. Nor does a name LaTeX reads only up to an `@`
  // (`\newcommand{\SigmaUseranswer@key}` stops the whole project): its calls are written as its text.
  const declared = new Set([...names].filter(name => /^[A-Za-z]+$/.test(name)));
  let previousSize: number;
  do {
    previousSize = declared.size;
    for (const name of declared) {
      if (nativeMath(definitions[name].def, declared, characters, definitions[name].args) === null) declared.delete(name);
    }
  } while (previousSize !== declared.size);
  const declarations: Macros = Object.fromEntries([...declared].map(name => [`SigmaUser${name}`,
    { args: definitions[name].args, def: nativeMath(definitions[name].def, declared, characters, definitions[name].args)! }]));
  /** What KaTeX draws when each definition is `rewrite`n. */
  const drawnWith = (rewrite: (def: string) => string) => {
    const rewritten = Object.fromEntries(Object.entries(definitions).map(([name, macro]) => [name, { ...macro, def: rewrite(macro.def) }]));
    return (source: string) => structure(normalizePhysicsTex(expandMacros(source, rewritten) ?? "", names));
  };
  const grouped = drawnWith(def => `{${def}}`);
  // An empty group before the text: a command that takes a call as its argument takes the group instead.
  const apart = drawnWith(def => {
    const [first, second] = tokenize(def.trim());
    return second || first?.parameter ? `{}${def}` : def;
  });
  return {
    declarations: Object.entries(declarations).map(([name, macro]) => `\\newcommand{\\${name}}[${macro.args}]{${macro.def}}`).join("\n"),
    /**
     * The TeX of a formula, or null to keep its original appearance. `style` is the editor's typesetting of it.
     * `expand` writes the text of its macros instead of the calls, for an export that hides part of the material
     * and declares none. Either is null where the text typesets otherwise than the call the editor draws as one
     * unit (`\hat\va`, `x^\two`, a color that reaches past the macro): a call LaTeX expands is its text there.
     * `expand` is also null for every formula, with macros or not, whose TeX would state what the editor does not
     * show (`plainCall`, `drawnInFull`).
     */
    formula: (authored: string, { expand = false, style = (tex: string) => tex } = {}) => {
      if (expand) {
        // The commands the style adds would expand to what the material defines them as.
        if (MATH_TYPESET_COMMANDS.some(name => names.has(name))) return null;
        // Read as the author wrote it: the style puts room of its own in a formula (`\vphantom{\int}` in `[x]_0^1`).
        const stated = expandMacros(authored, definitions, true);
        if (stated === null || !drawnInFull(stated)) return null;
        // A chemistry atom reads literal tokens before document macros expand.
        if (stated !== authored && (/\\ce\b/.test(authored) || /\\ce\b/.test(stated))) return null;
      }
      // The editor styles a formula before its macros expand, so a matrix inside a macro keeps its own style.
      const source = expand ? style(authored) : authored;
      const expanded = expandMacros(source, definitions, expand);
      const checked = expanded === null ? null : nativeMath(expanded, new Set(), characters);
      if (checked === null || !complete(normalizePhysicsTex(source, names), macros)) return null;
      if (expanded === source) return expand ? checked : style(checked);
      // TeX takes the start of a call's text where the editor takes all of it (`x^\two`, `\sqrt\va`), whether the
      // call or its text is written.
      const drawn = apart(source);
      if (drawn === null || drawn !== grouped(source)) return null;
      if (expand) return checked;
      // The calls stay where LaTeX expands them to exactly the TeX checked above. Elsewhere (an argument
      // the definition puts in text, say) the TeX is the expansion itself.
      const written = nativeMath(source, declared, characters);
      const typeset = written === null ? null : expandMacros(written, declarations);
      return style(typeset !== null && untokenize(tokenize(typeset)) === untokenize(tokenize(checked)) ? written! : checked);
    },
  };
}

/** What KaTeX draws for `tex`, without its groups and the spacing they change, or null for TeX it cannot read. */
function structure(tex: string): string | null {
  try {
    return katex.renderToString(tex, { output: "mathml", macros: { ...SIGMA_KATEX_MACROS }, strict: "ignore", throwOnError: true, trust: trustSigmaKatexMacro })
      .split("<annotation")[0].replace(/<\/?mrow>|<mtext><\/mtext>| [lr]space="[^"]*"/g, "");
  } catch {
    return null;
  }
}

/**
 * The editor keeps unfinished input (`x^`, `\frac{1}`, a `\left(` without `\right`), but LuaLaTeX
 * stops the whole project at it. A formula KaTeX cannot read keeps its original appearance instead.
 */
function complete(tex: string, macros: Record<string, string>): boolean {
  try {
    katex.renderToString(tex, { macros, maxExpand: 1000, strict: "ignore", throwOnError: true, trust: trustSigmaKatexMacro });
    return true;
  } catch {
    return false;
  }
}
