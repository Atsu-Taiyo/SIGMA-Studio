// @vitest-environment node
import { describe, expect, it } from "vitest";

import { BUILTIN_BOX_STYLES, createBoxBlock } from "@/lib/box-blocks";
import { PROBLEM_FRAME_STYLE_OPTIONS } from "@/lib/problem-frame";

import { SigmaDocParseError, parseSigmaDocument, renderSigmaDocHtml, type SigmaDocument } from "./server";

type Block = SigmaDocument["content"][number];
type Box = Extract<Block, { type: "boxBlock" }>;
type Frame = NonNullable<Box["frame"]>;

const paragraph = (id: string) => ({ type: "paragraph", id, children: [{ type: "text", text: "本文" }] });
const documentOf = (...content: unknown[]): SigmaDocument => ({
  version: "2.0",
  docId: "doc_box_colors",
  metadata: { title: "枠" },
  content: content as Block[],
  outputProfiles: {
    student: { includeAnswers: false, showHints: false, showSolutions: false },
    teacher: { includeAnswers: true, showHints: true, showSolutions: true },
    answerBook: { includeAnswers: true, showHints: true, showSolutions: true },
  },
});
const boxWith = (frame: Frame, styleId = "fancybox") => ({
  type: "boxBlock", id: "box", styleId, title: [{ type: "text", text: "見出し" }], frame, blocks: [paragraph("p")],
});
const openedFrame = (frame: Frame, styleId?: string) => (
  (parseSigmaDocument(documentOf(boxWith(frame, styleId))).content[0] as Box).frame
);

describe("box colors in the viewer", () => {
  // アプリに枠を足したら、ここが自動で試す。落ちたら、その枠の色の形を `box-colors.ts` が知らない。
  it.each(BUILTIN_BOX_STYLES.map((style) => [style.id, style] as const))("opens the app's %s box with every color kept", (id, style) => {
    const document = documentOf({ ...createBoxBlock(id, "見出し", { subtitleText: "例", bodyText: "本文" }) });
    const opened = parseSigmaDocument(document);
    expect((opened.content[0] as Box).frame).toEqual(style.frame);

    const { html, errors } = renderSigmaDocHtml(document);
    expect(errors).toEqual([]);
    expect(html).toContain("本文");
    const ground = style.frame?.titleBackgroundColor;
    if (ground) expect(html).toContain(`--sigma-doc-box-title-background:${ground}`);
  });

  it.each(PROBLEM_FRAME_STYLE_OPTIONS.map(({ id }) => id))("opens a problem in the app's %s frame", (styleId) => {
    const { html, errors } = renderSigmaDocHtml(documentOf({
      type: "problem", id: "q", tags: [], lead: [], prompt: [paragraph("p")], hints: [], solution: [], frame: { enabled: true, styleId },
    }));
    expect(errors).toEqual([]);
    expect(html).toContain("本文");
  });

  it.each([
    "radial-gradient(#ffffff, #000000)",
    "linear-gradient(45deg, #c4c8dc, #dcdcec)",
    "linear-gradient(90deg, #c4c8dc, #dcdcec, #ffffff)",
    "linear-gradient(90deg, red, blue)",
    "linear-gradient(90deg, #c4c8dc, #dcdcec), #ffffff",
    "var(--anything)",
    "color-mix(in srgb, red, blue)",
  ])("opens the document without a title ground it does not know: %s", (ground) => {
    const input = documentOf(boxWith({
      borderColor: "#123456",
      titleBackgroundColor: ground,
      titleColor: "#ffffff",
      decorations: [{ type: "titleBand", heightPx: 22, backgroundColor: ground, ruleColor: "#654321" }],
    }));
    const before = structuredClone(input);
    expect((parseSigmaDocument(input).content[0] as Box).frame).toEqual({
      borderColor: "#123456",
      decorations: [{ type: "titleBand", heightPx: 22, ruleColor: "#654321" }],
    });
    expect(input).toEqual(before);
    expect(renderSigmaDocHtml(input).html).not.toContain(ground);
  });

  it("accepts the gradient only as the ground of a title", () => {
    const gradient = "linear-gradient(90deg, #c4c8dc, #dcdcec)";
    expect(openedFrame({
      borderColor: gradient,
      backgroundColor: gradient,
      bodyColor: "#ffffff",
      decorations: [{ type: "shadow", offsetXPx: 1, offsetYPx: 1, color: gradient }, { type: "leftBar", widthPx: 4, color: "#111111" }],
    })).toEqual({ decorations: [{ type: "leftBar", widthPx: 4, color: "#111111" }] });
  });

  it("cleans a box nested in a problem", () => {
    const opened = parseSigmaDocument(documentOf({
      type: "problem", id: "q", tags: [], lead: [], prompt: [boxWith({ borderColor: "var(--x)", borderWidthPx: 2 })], hints: [], solution: [],
    }));
    expect(opened.content[0]).toMatchObject({ prompt: [{ frame: { borderWidthPx: 2 } }] });
    expect(JSON.stringify(opened)).not.toContain("var(--x)");
  });

  it.each([
    "url(https://example.com/a.png)",
    "linear-gradient(90deg, #c4c8dc, #dcdcec), url(https://example.com/a.png)",
    "linear-gradient(90deg, #c4c8dc, #dcdcec);position:fixed",
    "image-set('a.png' 1x)",
    "red;position:fixed;inset:0",
    "linear-gradient(90deg, #c4c8dc, #dcdcec)/*",
  ])("still refuses the document for %s", (value) => {
    for (const frame of [{ titleBackgroundColor: value }, { decorations: [{ type: "titleBand" as const, backgroundColor: value }] }]) {
      expect(() => openedFrame(frame)).toThrow(SigmaDocParseError);
    }
  });
});
