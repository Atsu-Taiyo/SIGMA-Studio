import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * What makes the paper sharp at every zoom: WebKit paints what has a surface of its own once, for 100 %, and enlarges the
 * picture. Whatever has one in the paper gives one to all of the paper. Chromium, on which this is mostly worked, hides it.
 */
describe("the styles of the paper", () => {
  const SRC = path.resolve(__dirname, "../../..");
  const rules = readdirSync(SRC, { recursive: true, encoding: "utf8" }).filter(name => name.endsWith(".css")).flatMap(name =>
    Array.from(readFileSync(path.join(SRC, name), "utf8").replace(/\/\*[^]*?\*\//g, "").matchAll(/([^{};]+)\{([^{}]*)\}/g), ([, selectors, body]) =>
      ({ file: path.basename(name), selectors: selectors.split(/,(?![^(]*\))/).map(selector => selector.trim().replace(/\s+/g, " ")), body })));
  const having = (pattern: RegExp, ...files: string[]) => rules.filter(({ file, body }) => pattern.test(body) && (!files.length || files.includes(file))).flatMap(({ selectors }) => selectors).sort();
  const level = (selector: string) => Number(/z-index:\s*(\d+)/.exec(rules.filter(({ selectors, body }) => selectors.includes(selector) && /z-index/.test(body)).at(-1)!.body)![1]);

  it("give a surface only to what moves, and to what lies on the glass", () => {
    expect(having(/will-change\s*:/, "page-and-selection.css", "notebook.css")).toEqual([
      // While it moves.
      ".whiteboard-canvas[data-moving]", ".page-block-drag-ghost",
      // On the glass.
      ".notebook-loop", ".notebook-ring", ".notebook-pointer[data-in-hand] > .notebook-light", ".notebook-trails", ".notebook-coming",
    ].sort());
  });

  it("put the glass over the board, and under its buttons", () => {
    expect(level(".whiteboard-glass")).toBeGreaterThan(level(".page-overlay-layer"));
    expect(level(".whiteboard-glass")).toBeLessThan(level(".whiteboard-canvas-controls"));
  });

  it("hand the zoom and the camera down to nothing which lies on the paper", () => {
    // Only these are scaled or placed by them. All else would be styled again at each step.
    expect(having(/var\(--editor-zoom/)).toEqual([".page-glass", ".page-mode", ".page-stack"]);
    expect(having(/var\(--whiteboard-(zoom|pan)/)).toEqual([".whiteboard-canvas", ".whiteboard-canvas > .overlay-canvas-bleed-surface::before", ".whiteboard-glass"]);
    expect(having(/--editor-zoom:\s*initial/)).toEqual([".page-canvas > :not(.page-layout-controls)"]);
    expect(having(/--whiteboard-zoom:\s*initial/)).toEqual([".whiteboard-canvas > .overlay-canvas-bleed-surface > *", ".whiteboard-canvas > :not(.overlay-canvas-bleed-surface)"]);
    // WebKit of iPadOS 26 keeps the first value of a registered one which is taken over with `inherit`.
    expect(rules.flatMap(({ selectors }) => selectors).filter(selector => /^@property --(editor-zoom|whiteboard-)/.test(selector))).toEqual([]);
  });
});
