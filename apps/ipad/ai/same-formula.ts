import { compileMathExpression } from "@/features/drawing";

/** Numbers to put in for the letters. Some are below zero: only above it is √(x²) the same as x. */
const PLACES = [[1.37, 2.19, .83, 3.41], [-1.73, 2.57, 1.21, -.67], [2.89, -1.13, -2.31, 1.59], [-.71, -2.83, 3.07, 2.03], [3.61, 1.49, -.59, -3.17]];
const SIGNS = new Map([["\\cdot", "*"], ["\\times", "*"], ["\\div", "/"], ["\\pi", "(pi)"], ["−", "-"], ["[", "("], ["]", ")"], ...["\\left", "\\right", "\\,", "\\;", "\\!", "\\ "].map(space => [space, ""] as const)]);

/** One side of a formula, for the evaluator of the graphs. It has a `?` in it where there is more than arithmetic, powers, fractions and roots. */
function expressionOf(tex: string, letters: Set<string>): string {
  const tokens = tex.match(/\\[a-zA-Z]+|\\[\s\S]|\S/g) ?? [];
  const next = (): string => {
    const token = tokens.shift() ?? "";
    if (token === "{") {
      let group = "";
      while (tokens.length && tokens[0] !== "}") group += next();
      return tokens.shift() ? `(${group})` : "?";
    }
    if (/^\\[dt]?frac$/.test(token)) return `(${next()}/${next()})`;
    if (token === "\\sqrt") return tokens[0] === "[" ? "?" : `sqrt(${next()})`;
    if (token === "^") return `^(${next()})`;
    if (/^[a-zA-Z]$/.test(token)) { letters.add(token); return `(${token})`; }
    return /^[\d.+\-*/()]$/.test(token) ? token : SIGNS.get(token) ?? "?";
  };
  let expression = "";
  while (tokens.length) expression += next();
  return expression;
}

/**
 * Whether two formulas say the same, as far as numbers put into them tell: the same terms in another order or form, or the
 * same equation with both sides multiplied by a number. `false` also where that cannot be told.
 */
export function isSameFormula(one: string, other: string): boolean {
  const [a, b] = [one, other].map(tex => tex.replace(/\s+/g, ""));
  if (!a || a === b) return !!a;
  const letters = new Set<string>(), [first, second] = [one, other].map(tex => tex.split("=").map(side => expressionOf(side, letters))), names = [...letters];
  // To the evaluator, a and A are one letter.
  if (first.length !== second.length || names.length > PLACES[0].length || new Set(names.map(name => name.toLowerCase())).size < names.length) return false;
  try {
    const valuesOf = (expression: string) => {
      const value = compileMathExpression(expression);
      return PLACES.map(place => { try { return value(Object.fromEntries(names.map((name, i) => [name, place[i]]))); } catch { return NaN; } });
    };
    const [left, right] = [first, second].map(sides => sides.map(valuesOf)), told = PLACES.map((_, i) => i).filter(i => [...left, ...right].every(side => !Number.isNaN(side[i])));
    // Only one of them has a value there.
    if (told.length < 3 || PLACES.some((_, i) => left.some(side => Number.isNaN(side[i])) !== right.some(side => Number.isNaN(side[i])))) return false;
    const near = (x: number, y: number) => Math.abs(x - y) <= 1e-9 * Math.max(1, Math.abs(x), Math.abs(y));
    if (left.every((side, at) => told.every(i => near(side[i], right[at][i])))) return true;
    const [p, q] = [left, right].map(([l, r]) => r ? told.map(i => l[i] - r[i]) : []), factor = p[0] / q[0];
    return left.length === 2 && Number.isFinite(factor) && Math.abs(factor) > 1e-6 && Math.abs(p[0]) > 1e-6 && p.every((value, i) => near(value, factor * q[i]));
  } catch { return false; }
}
