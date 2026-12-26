import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

/**
 * Chromium keeps one invalidation set for every rule whose `:has()` comes before a combinator
 * (`A:has(X) B`). When an element is inserted or removed under an element such a rule watches (the
 * body, the menu bar, a page band), it restyles every element that the right-hand side of *any* of
 * those rules could match. So one rule ending in `*` or a bare tag after its `:has()` made opening a
 * menu restyle the whole document, and one ending in a class carried by every formula restyled every
 * formula: about 0.8 s and 0.15 s per restyle on a 40-page material, several restyles per menu.
 *
 * After `A:has(…)` and a combinator, the rightmost compound must carry a class, id or attribute,
 * and not one of the classes that every formula or line of the body carries. Where a rule needs
 * those, let the `:has()` element set an inherited custom property and read it in
 * `@container style(…)` (see the nested text-decoration rule in `document-surface.css`).
 * `tests/electron/large-material-responsiveness.spec.ts` checks the effect in the running app.
 */
const SRC = path.resolve(__dirname, "..");
/** Classes on every formula or body line: invalidating them is invalidating the document. */
const DOCUMENT_WIDE_CLASSES = ["inline-math-node", "math-preview", "ML__latex", "ML__vlist-t", "vlist-t", "text-flow-editor", "text-flow-shell"];

function cssFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : cssFiles(full);
    return entry.name.endsWith(".css") ? [full] : [];
  });
}

/** Style-rule selectors of a stylesheet, entering at-rule blocks (`@media`, `@container`, …). */
function selectorsOf(css: string): string[] {
  const code = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const selectors: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < code.length; index += 1) {
    const char = code[index];
    if (char === "{") {
      const prelude = code.slice(start, index).trim();
      if (!prelude.startsWith("@")) selectors.push(...splitTopLevel(prelude));
      depth += 1;
      start = index + 1;
    } else if (char === "}") {
      depth -= 1;
      start = index + 1;
    } else if (char === ";" && depth >= 0) {
      start = index + 1;
    }
  }
  return selectors;
}

function splitTopLevel(selector: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < selector.length; index += 1) {
    const char = selector[index];
    if (char === "(") depth += 1;
    else if (char === ")") depth -= 1;
    else if (char === "," && depth === 0) {
      parts.push(selector.slice(start, index).trim());
      start = index + 1;
    }
  }
  parts.push(selector.slice(start).trim());
  return parts.filter(Boolean);
}

/** What follows the last top-level `:has(…)` of a selector, or null when it has none. */
function tailAfterHas(selector: string): string | null {
  let depth = 0;
  let lastEnd = -1;
  for (let index = 0; index < selector.length; index += 1) {
    if (depth === 0 && selector.startsWith(":has(", index)) {
      let inner = 0;
      let end = index + 4;
      for (; end < selector.length; end += 1) {
        if (selector[end] === "(") inner += 1;
        else if (selector[end] === ")" && --inner === 0) break;
      }
      lastEnd = end;
      index = end;
      continue;
    }
    if (selector[index] === "(") depth += 1;
    else if (selector[index] === ")") depth -= 1;
  }
  return lastEnd < 0 ? null : selector.slice(lastEnd + 1);
}

/** The rightmost compound selector, without pseudo-elements. */
function rightmostCompound(selector: string): string {
  const parts = splitCombinators(selector);
  return (parts.at(-1) ?? "").replace(/::[\w-]+(\([^)]*\))?$/, "");
}

function splitCombinators(selector: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const char of selector) {
    if (char === "(") depth += 1;
    else if (char === ")") depth -= 1;
    if (depth === 0 && /[\s>+~]/.test(char)) {
      if (current) parts.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  if (current) parts.push(current);
  return parts;
}

function problem(selector: string): string | null {
  const tail = tailAfterHas(selector);
  // `:has()` on the subject (nothing but pseudo-classes after it) only restyles that element.
  if (tail === null || splitCombinators(tail.trim()).length === 0 || !/^\s*[\s>+~]/.test(tail)) return null;
  const compound = rightmostCompound(selector);
  // `:is(.a, .b)` counts by its arguments; a pseudo-class alone carries no feature.
  const features = compound.replace(/:(?!is\(|where\()[\w-]+(\((?:[^()]|\([^()]*\))*\))?/g, "");
  if (!/[.#[]/.test(features)) return `ends in "${compound}", which names no class, id or attribute`;
  const wide = DOCUMENT_WIDE_CLASSES.find((name) => new RegExp(`\\.${name}(?![\\w-])`).test(features));
  return wide ? `ends in ".${wide}", which every formula or body line carries` : null;
}

describe(":has() before a combinator never invalidates the whole document", () => {
  it("names a narrow class, id or attribute on the right-hand side", () => {
    const offenders = cssFiles(SRC).flatMap((file) => selectorsOf(readFileSync(file, "utf8"))
      .map((selector) => [selector, problem(selector)] as const)
      .filter((entry): entry is readonly [string, string] => entry[1] !== null)
      .map(([selector, reason]) => `${path.relative(SRC, file)}: ${selector} — ${reason}`));
    expect(offenders).toEqual([]);
  });

  it("recognises the rules that froze a large material", () => {
    expect(problem("u:has(.math-preview) *")).not.toBeNull();
    expect(problem(".card:has(> .more) > *")).not.toBeNull();
    expect(problem(".row:has(.notice) :is(.a, .b) > span")).not.toBeNull();
    expect(problem("u:has(.math-preview) .inline-math-node")).not.toBeNull();
    expect(problem("u:has(.math-preview) :is(.ML__vlist-t, .vlist-t)")).not.toBeNull();
    expect(problem("[data-text-run-group]:has(+ [data-text-run-group]) > .text-flow-shell")).not.toBeNull();
    expect(problem(".card:has(> .more) > button")).not.toBeNull();
    expect(problem("body:has(.card) .menubar-row")).toBeNull();
    expect(problem(".run:has(.math-preview) > .wave")).toBeNull();
    expect(problem(".card:has(> .more)")).toBeNull();
    expect(problem(".title:has(> br:only-child)::before")).toBeNull();
    expect(problem(".card > button:has(~ .more)")).toBeNull();
  });
});

/**
 * `:nth-last-child(1 of S)` makes WebKit go through all siblings after each element it is tried on, and look at them all
 * again when one is added. Tried on every element, a page of 5000 strokes took about a second each time the page was
 * measured: 60 % of the time to open the note. So something which is cheap to look at stands before it in the compound.
 */
function countsSiblingsEverywhere(selector: string): boolean {
  return splitCombinators(selector).some((compound) => {
    const at = compound.search(/:nth-(?:last-)?child\([^()]*\sof\s/);
    return at >= 0 && !/^(?:[a-z.#[]|:(?:where|is)\([a-z.#])/i.test(compound.slice(0, at + 1));
  });
}

describe(":nth-child(… of …) is only tried where it can match", () => {
  it("comes after a class, a tag or `:where(.parent > *)` in its compound", () => {
    expect(cssFiles(SRC).flatMap((file) => selectorsOf(readFileSync(file, "utf8")).filter(countsSiblingsEverywhere))).toEqual([]);
  });

  it("recognises the rule which was slow", () => {
    expect(countsSiblingsEverywhere('.title > :is([style*="Marks"], :nth-last-child(1 of :not(br)))')).toBe(true);
    expect(countsSiblingsEverywhere(".title > :nth-last-child(1 of :not(br))")).toBe(true);
    expect(countsSiblingsEverywhere('.title > :where(.title > *):is([style*="Marks"], :nth-last-child(1 of :not(br)))')).toBe(false);
  });
});

/**
 * A `:has()` which stands before a combinator within `:not()` makes WebKit style the whole document again each time an
 * element comes or goes where the `:has()` looks: about 0.3 s where a page has 5000 strokes, whenever a page was added.
 * Without the `:not()`, or without the combinator, the same `:has()` costs nothing there.
 */
function negatesHasBeforeCombinator(selector: string): boolean {
  for (let at = selector.indexOf(":not("); at >= 0; at = selector.indexOf(":not(", at + 1)) {
    let depth = 0;
    let end = at + 4;
    for (; end < selector.length; end += 1) {
      if (selector[end] === "(") depth += 1;
      else if (selector[end] === ")" && --depth === 0) break;
    }
    const tails = splitTopLevel(selector.slice(at + 5, end)).map(tailAfterHas);
    if (tails.some((tail) => tail !== null && splitCombinators(`x${tail}`).length > 1)) return true;
  }
  return false;
}

describe(":not() holds no :has() before a combinator", () => {
  it("in any stylesheet", () => {
    expect(cssFiles(SRC).flatMap((file) => selectorsOf(readFileSync(file, "utf8")).filter(negatesHasBeforeCombinator))).toEqual([]);
  });

  it("recognises the rule which was slow", () => {
    expect(negatesHasBeforeCombinator(".frame .shell:not([data-group]:has(+ [data-group]) > .shell)")).toBe(true);
    expect(negatesHasBeforeCombinator("[data-group]:has(+ [data-group]) > .shell")).toBe(false);
    expect(negatesHasBeforeCombinator(".shell:not([data-group]:has(+ [data-group]))")).toBe(false);
    expect(negatesHasBeforeCombinator("li > :not(ul, ol):not(:has(~ :not(ul, ol)))")).toBe(false);
  });
});
