import { describe, expect, it } from "vitest";
import { resolveDocumentSurfaceValues } from "../../tests/helpers/document-surface-values";
import { readStylesheet as readFileSync } from "../../tests/helpers/read-stylesheet";

import type { CustomFrame, SigmaBlock } from "@/features/document";
import  {
  getProblemCustomFrame,
  getProblemFrameChromePaddingPx,
  getProblemFrameStyleId,
  normalizeProblemFrameInput,
  PROBLEM_FRAME_STYLE_OPTIONS,
  problemFrameClassName,
  setProblemCustomFrame,
  setProblemFrameStyle,
} from "./problem-frame";

/**
 * `getProblemFrameChromePaddingPx` hand-mirrors the `padding` the stylesheet gives each frame
 * variant, because a frame split across pages is drawn as overlay pieces without a content box of
 * their own. The paper surface (`.print-flow-unit`) repeats the same numbers to wrap its lines at
 * the same width as the PDF. Read the real CSS here so none of them can drift apart silently.
 */
const FRAME_STYLESHEETS = ["../app/globals.css", "../app/document-surface.css"] as const;

function readFramePadding(selector: string): { x: number; y: number } {
  const sources = FRAME_STYLESHEETS.map((relativePath) => ({
    relativePath,
    css: resolveDocumentSurfaceValues(readFileSync(new URL(relativePath, import.meta.url), "utf8")),
  }));
  const source = sources.find(({ css }) => css.includes(`${selector} {`));
  expect(
    source,
    `no rule for "${selector}" in ${FRAME_STYLESHEETS.join(" / ")}`,
  ).toBeDefined();

  const css = source!.css;
  const ruleStart = css.indexOf(`${selector} {`);
  const rule = css.slice(ruleStart, css.indexOf("}", ruleStart));
  const padding = new RegExp(`\\n\\s*padding:\\s*([\\d.]+)px\\s+([\\d.]+)px;`).exec(rule);
  expect(padding, `"${selector}" declares no two-value px padding`).not.toBeNull();

  return { y: Number(padding![1]), x: Number(padding![2]) };
}

/**
 * The variant selector for a frame style, derived from `problemFrameClassName` so the
 * id→class mapping is not hardcoded a second time here.
 */
function frameVariantSelector(baseSelector: string, styleId: string): string {
  const variantClass = problemFrameClassName("", styleId)
    .split(" ")
    .find((className) => className.startsWith("box-frame--") || className.startsWith("problem-frame--"));
  return variantClass ? `${baseSelector}.${variantClass}` : baseSelector;
}

const EDITOR_FRAME_SELECTOR = ".problem-area-flow-unit.with-frame";

describe("problem frame chrome padding", () => {
  it("matches the editor frame padding declared in globals.css for every selectable style", () => {
    for (const option of PROBLEM_FRAME_STYLE_OPTIONS) {
      const selector = frameVariantSelector(EDITOR_FRAME_SELECTOR, option.id);
      expect(getProblemFrameChromePaddingPx(option.id), selector)
        .toEqual(readFramePadding(selector));
    }
  });

  it("gives the paper surface the same frame box as the editor, in px", () => {
    const css = readFileSync(new URL("../app/document-surface.css", import.meta.url), "utf8");
    const start = css.indexOf(".print-flow-unit.print-flow-unit {");
    const values = Object.fromEntries(
      [...css.slice(start, css.indexOf("}", start)).matchAll(/--unit-frame-([\w-]+): ([^;]+);/g)].map(([, name, value]) => [name, value]),
    );
    const editorPadding = (styleId: string) => {
      const { x, y } = getProblemFrameChromePaddingPx(styleId);
      return `${y}px ${x}px`;
    };
    expect(values).toMatchObject({
      padding: editorPadding("fancybox"),
      "double-padding": editorPadding("doublebox"),
      "bracket-padding": editorPadding("cornerbox"),
    });

    const editorCss = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
    expect(editorCss).toContain(`border-right: var(--problem-frame-border-width, ${values.border}) solid`);
    expect(editorCss).toContain(`border-top-left-radius: var(--problem-frame-border-radius, ${values.radius})`);
    expect(editorCss).toContain(`border-right-width: var(--problem-frame-border-width, ${values["double-border"]})`);
    expect(editorCss).toContain(`--problem-bracket-arm: ${values["bracket-arm"]};`);
    expect(editorCss).toContain(`--problem-bracket-weight: ${values["bracket-weight"]};`);
    expect(editorCss).toContain(`border-color: ${values["bracket-guide"]};`);
  });

  it("falls back to the default frame padding for an unknown style id", () => {
    expect(getProblemFrameChromePaddingPx("no-such-style"))
      .toEqual(getProblemFrameChromePaddingPx(undefined));
  });

});

const CUSTOM: CustomFrame = {
  svg: '<svg xmlns="http://www.w3.org/2000/svg" width="60" height="40" viewBox="0 0 60 40"><rect width="60" height="40" fill="none" stroke="#000"/></svg>',
  width: 60,
  height: 40,
  slice: 10,
  borderPx: 18,
  paddingPx: 12,
};

describe("custom problem frame", () => {
  it("is only selected while the drawing is present", () => {
    const withDrawing = { frame: { enabled: true, styleId: "custom", custom: CUSTOM } };
    expect(getProblemFrameStyleId(withDrawing)).toBe("custom");
    expect(getProblemCustomFrame(withDrawing)).toBe(CUSTOM);
    const lostDrawing = { frame: { enabled: true, styleId: "custom" } };
    expect(getProblemFrameStyleId(lostDrawing)).toBe("fancybox");
    expect(getProblemCustomFrame(lostDrawing)).toBeUndefined();
  });

  it("keeps the drawing when a built-in style is chosen and again when the drawing is reselected", () => {
    const problem = { type: "problem", frame: { enabled: true, styleId: "custom", custom: CUSTOM } } as unknown as SigmaBlock;
    const builtIn = setProblemFrameStyle(problem, "doublebox") as { frame: { styleId: string; custom?: unknown } };
    expect(builtIn.frame).toMatchObject({ styleId: "doublebox", custom: CUSTOM });
    const again = setProblemCustomFrame(builtIn as unknown as SigmaBlock, CUSTOM) as { frame: { styleId: string } };
    expect(again.frame.styleId).toBe("custom");
  });

  it("measures an untrusted drawing's chrome from validated numbers, however the document was made", () => {
    const hostile = {
      ...CUSTOM,
      borderPx: "1px;position:fixed;inset:0" as unknown as number,
      paddingPx: Number.NaN,
      slice: 1e9,
    };
    expect(getProblemFrameChromePaddingPx("custom", hostile)).toEqual({ x: 28, y: 28 });
  });

  it("measures the chrome of a custom frame from its own border and padding", () => {
    expect(getProblemFrameChromePaddingPx("custom", CUSTOM)).toEqual({ x: 30, y: 30 });
  });
});

describe("normalizeProblemFrameInput", () => {
  const loose = '<svg viewBox="0 0 100 60"><rect x="2" y="2" width="96" height="56" fill="none" stroke="#c2410c" stroke-width="4"/></svg>';

  it("stores a loosely written drawing in the canonical form the schema accepts", () => {
    const frame = normalizeProblemFrameInput({ custom: { svg: loose, borderPx: 20 } });
    expect(frame).toMatchObject({ enabled: true, styleId: "custom", custom: { width: 100, height: 60, slice: 15, borderPx: 20, paddingPx: 12 } });
    expect(frame.custom?.svg).toContain('xmlns="http://www.w3.org/2000/svg"');
  });

  it("passes the built-in styles through and never invents a drawing for them", () => {
    expect(normalizeProblemFrameInput({ enabled: true, styleId: "doublebox", custom: "nope" }))
      .toEqual({ enabled: true, styleId: "doublebox" });
  });

  it("refuses a drawing that cannot be used instead of saving something the file would reject", () => {
    expect(() => normalizeProblemFrameInput({ custom: { svg: "<svg><rect/></svg>" } })).toThrow(/noViewBox/);
  });
});
