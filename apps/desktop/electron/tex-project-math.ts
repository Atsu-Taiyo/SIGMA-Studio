import katex from "katex";
import { SIGMA_KATEX_MACROS, trustSigmaKatexMacro } from "@/lib/math-macros";
import { TEX_COMMAND_REFERENCES } from "@/lib/tex-command-reference";
import { normalizePhysicsTex } from "@/lib/physics-tex";
import { parseTexPreamble } from "@/lib/tex-preamble";

const commands = new Set(TEX_COMMAND_REFERENCES.flatMap(({ previewTex }) =>
  Array.from(previewTex.matchAll(/\\([a-zA-Z]+)/g), match => match[1])));
for (const name of `scriptstyle scriptscriptstyle mathop mathrel mathord mathbin mathpunct mathinner
  mathopen mathclose mathstrut mathrm textbf textit textrm textsf texttt textnormal
  limits nolimits substack sideset genfrac cfrac dbinom tbinom cline hline dots ldots
  big Big bigg Bigg bigl Bigl biggl Biggl bigr Bigr biggr Biggr lgroup rgroup
  lbrack rbrack vert Vert lvert rvert lVert rVert mbox strut vphantom hphantom
  shortmid nparallel circledast longmapsto gets iff implies land lor neg
  color textcolor displaystyle boxed kyoutsuuchoice vv`.split(/\s+/)) commands.add(name);
// These toolbar examples use web-only emulation or extra packages outside this project's preamble.
for (const name of ["begin", "end", "tcbox", "tcolorbox", "doublebox", "thickbox", "ovalbox", "Ovalbox", "shadebox", "mathscr"]) commands.delete(name);
const environments = /^(?:aligned|gathered|cases|array|[pbBvV]?matrix|smallmatrix)$/;

/** Only math tokens enter executable TeX. The editor can display imported, unfinished, or web-only expressions. */
function nativeMath(source: string, custom: Set<string>, args = 0): string | null {
  const value = normalizePhysicsTex(source, custom);
  if (/\^\^|[\u0000-\u0008\u000b-\u001f\u007f]/u.test(value)) return null;
  let result = "";
  let depth = 0;
  const envs: string[] = [];
  for (const match of value.matchAll(/\\(?:begin|end)\{([a-zA-Z*]+)\}|\\([a-zA-Z]+)|\\(.)|#[1-9]|[\s\S]/gu)) {
    const [token, env, command, symbol] = match;
    if (env) {
      if (!environments.test(env)) return null;
      if (token.startsWith("\\begin")) envs.push(env);
      else if (envs.pop() !== env) return null;
    } else if (command) {
      if (custom.has(command)) {
        result += "\\SigmaUser" + command;
        continue;
      }
      if (!commands.has(command)) return null;
    } else if (symbol) {
      if (!"\\{}%#_$&|,!:;> /".includes(symbol)) return null;
    } else if (token === "{") {
      depth++;
    } else if (token === "}") {
      depth--;
      if (depth < 0) return null;
    } else if (token.startsWith("#") && !(token.length === 2 && Number(token[1]) <= args)) return null;
    else if (["%", "$", "\\"].includes(token) || (token === "&" && !envs.length)) return null;
    result += token;
  }
  return depth === 0 && !envs.length ? result : null;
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
  const accepted = definitions.filter(([name]) => names.has(name)).map(([name, macro]) =>
    [name, macro.args, nativeMath(macro.def, names, macro.args)!] as const);
  const macros = Object.fromEntries(accepted.map(([name, , def]) => [`\\SigmaUser${name}`, def]));
  return {
    declarations: accepted.map(([name, args, def]) => `\\newcommand{\\SigmaUser${name}}[${args}]{${def}}`).join("\n"),
    formula: (source: string) => {
      const tex = nativeMath(source, names);
      return tex !== null && complete(tex, macros) ? tex : null;
    },
  };
}

/**
 * The editor keeps unfinished input (`x^`, `\frac{1}`, a `\left(` without `\right`), but LuaLaTeX
 * stops the whole project at it. A formula KaTeX cannot read keeps its original appearance instead.
 */
function complete(tex: string, macros: Record<string, string>): boolean {
  try {
    katex.renderToString(tex, {
      macros: { ...SIGMA_KATEX_MACROS, ...macros }, maxExpand: 1000, strict: "ignore", throwOnError: true, trust: trustSigmaKatexMacro,
    });
    return true;
  } catch {
    return false;
  }
}
