import { namedColors } from "@csstools/color-helpers";
import katex from "katex";
import { SIGMA_KATEX_MACROS, trustSigmaKatexMacro } from "@/lib/math-macros";
import { normalizePhysicsTex } from "@/lib/physics-tex";
import { parseTexPreamble } from "@/lib/tex-preamble";

/**
 * The commands a formula may use to become editable TeX. KaTeX accepts more than LuaLaTeX does with
 * the project preamble (mathtools, amssymb, xcolor, esvect or its fallback, the SIGMA macros), so
 * anything not listed keeps the original appearance. `tests/helpers/tex-math-samples.ts` uses every entry,
 * and CI typesets those samples in one LuaLaTeX run: add a sample with each new entry.
 */
export const TEX_MATH_COMMANDS: ReadonlySet<string> = new Set(`
  alpha beta gamma delta epsilon varepsilon zeta eta theta vartheta iota kappa lambda mu nu xi pi
  rho varrho sigma varsigma tau upsilon phi varphi chi psi omega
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
  succeq sim simeq approx cong equiv asymp doteq triangleq propto models vdash bowtie smile frown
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
  cdots ldots dots vdots ddots colon quad qquad
  mathbb mathbf mathcal mathfrak mathit mathnormal mathrm mathsf mathtt boldsymbol
  displaystyle textstyle scriptstyle scriptscriptstyle
  mathop mathrel mathord mathbin mathpunct mathinner mathopen mathclose
  phantom hphantom vphantom smash boxed doubleboxed thickboxed outerthickdoubleboxed
  hline color textcolor kyoutsuuchoice
  text textbf textit textrm textsf texttt textnormal
`.trim().split(/\s+/));

/** Arguments typeset in text mode: TeX math syntax there stops LuaLaTeX. */
const TEXT_COMMANDS = new Set(["text", "textbf", "textit", "textrm", "textsf", "texttt", "textnormal", "kyoutsuuchoice"]);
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
// KaTeX draws Japanese in math with the text font. LuaLaTeX's math fonts have none, so it is set as text.
const JAPANESE = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u3000-\u303f\u30fc\uff00-\uffef]$/u;
const TOKEN = /\\begin\{([a-zA-Z*]+)\}|\\end\{([a-zA-Z*]+)\}|\\([a-zA-Z]+)|\\([\s\S])|#([1-9])|([ \t\r\n]+)|([\s\S])/gu;

type Token = { raw: string; begin?: string; end?: string; word?: string; symbol?: string; parameter?: string; space?: string };
type Frame = { kind: "group" | "left" } | { kind: "rows"; env: string; columns: number; cells: number; rules: boolean; rowStart: boolean };

/** KaTeX's color syntax, as xcolor's HTML model. Alpha and names CSS does not know have no xcolor form. */
export function texColor(spec: string): string | null {
  const value = spec.toLowerCase();
  const hex = /^#?([0-9a-f]{6})$/.exec(value)?.[1] ?? /^#([0-9a-f]{3})$/.exec(value)?.[1].replace(/./g, "$&$&");
  if (hex) return hex.toUpperCase();
  const rgb = Object.hasOwn(namedColors, value) ? namedColors[value as keyof typeof namedColors] : null;
  return rgb ? rgb.map(channel => channel.toString(16).padStart(2, "0")).join("").toUpperCase() : null;
}

/**
 * Only shapes LuaLaTeX is known to typeset become runnable TeX; anything else returns null and keeps
 * the original appearance. The editor can display imported, unfinished, or web-only expressions.
 */
function nativeMath(source: string, custom: ReadonlySet<string>, args = 0): string | null {
  const value = normalizePhysicsTex(source, custom);
  if (/\^\^|[\u0000-\u0008\u000b-\u001f\u007f]/u.test(value)) return null;
  const tokens: Token[] = Array.from(value.matchAll(TOKEN), ([raw, begin, end, word, symbol, parameter, space]) =>
    ({ raw, begin, end, word, symbol, parameter, space }));
  const frames: Frame[] = [];
  let index = 0;
  let result = "";

  const skipSpaces = () => {
    while (tokens[index]?.space) result += tokens[index++].raw;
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
  const textGroup = (): boolean => {
    skipSpaces();
    if (tokens[index]?.raw !== "{") return false;
    let depth = 0;
    for (; index < tokens.length; index++) {
      const token = tokens[index];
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
          if (!textGroup()) return false;
          index--;
        } else if (!TEXT_SPACES.has(token.word)) return false;
      } else if (token.symbol !== undefined) {
        if (!"%&#_${} ,".includes(token.symbol)) return false;
      } else if (token.begin || token.end || token.parameter || /^[\\$&#^_%]$/.test(token.raw)) return false;
    }
    return false;
  };
  const rowStart = (value: boolean) => {
    const frame = frames.at(-1);
    if (frame?.kind === "rows") frame.rowStart = value;
  };

  while (index < tokens.length) {
    const token = tokens[index++];
    const frame = frames.at(-1);
    if (token.space) {
      result += token.raw;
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
      if (!TEX_MATH_COMMANDS.has(token.word)) return null;
      if (token.word === "color" || token.word === "textcolor") {
        const color = literal();
        const hex = color === null ? null : texColor(color);
        if (hex === null) return null;
        result += `\\${token.word}[HTML]{${hex}}`;
        continue;
      }
      result += token.raw;
      if (TEXT_COMMANDS.has(token.word)) {
        if (!textGroup()) return null;
      } else if (token.word === "left") {
        frames.push({ kind: "left" });
      } else if (token.word === "right") {
        if (frame?.kind !== "left") return null;
        frames.pop();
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
      if (!JAPANESE.test(token.raw)) return null;
      result += `{\\text{${token.raw}}}`;
      continue;
    }
    result += token.raw;
  }
  return frames.length ? null : result;
}

export function createNativeTexMath(preamble: string) {
  const definitions = Object.entries(parseTexPreamble(preamble).macros);
  const names = new Set(definitions.map(([name]) => name));
  // A definition that refers to a rejected definition must use the visual fallback as well.
  let previousSize: number;
  do {
    previousSize = names.size;
    for (const [name, macro] of definitions) {
      if (nativeMath(macro.def, names, macro.args) === null) names.delete(name);
    }
  } while (previousSize !== names.size);
  const accepted = definitions.filter(([name]) => names.has(name));
  const macros = { ...SIGMA_KATEX_MACROS, ...Object.fromEntries(accepted.map(([name, macro]) => [`\\${name}`, normalizePhysicsTex(macro.def, names)])) };
  return {
    declarations: accepted.map(([name, macro]) =>
      `\\newcommand{\\SigmaUser${name}}[${macro.args}]{${nativeMath(macro.def, names, macro.args)}}`).join("\n"),
    formula: (source: string) => {
      const tex = nativeMath(source, names);
      return tex !== null && complete(normalizePhysicsTex(source, names), macros) ? tex : null;
    },
  };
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
