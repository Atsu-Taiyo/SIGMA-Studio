import { describe, expect, it, vi } from "vitest";
import type { OverlayShape } from "@/features/document";
import { DEFAULT_FONT_FAMILY_VALUE } from "../editor-shell/constants";
import { buildInsertShape } from "../overlay-canvas/shapes/create-shape";
import { boxLook, textFormatFor, type TextBox, type TextFormat } from "./text-format";

const SERIF = '"Noto Serif JP", serif';
const fonts = { value: "", label: "", mixed: false, isKnownOption: true, query: "", customOptions: [], recentOptions: [], groups: [{ id: "basic", label: "", options: [{ label: "Serif", value: SERIF }] }] } as unknown as TextFormat["text"]["fontFamily"];
const run = (text: string, more: object = {}) => ({ type: "text", id: text, text, ...more });
const box = (...blocks: object[]) => {
  const shape = buildInsertShape({ kind: "insert", command: "text" }, { x: 0, y: 0 }, { x: 100, y: 40 }, "t")! as Extract<OverlayShape, { type: "text" }>;
  return { ...shape, props: { ...shape.props, color: "#111111", blocks } } as unknown as TextBox;
};
const line = (children: object[], more: object = {}) => ({ type: "paragraph", id: "p", children, ...more });

describe("how the letters of a whole box look", () => {
  it("tells what all of them have", () => {
    const look = boxLook(box(line([run("a", { marks: ["bold"], fontFamily: SERIF, backgroundColor: "#ffff00" })], { align: "center", lineHeight: "2" }),
      line([run("b", { marks: ["bold", "italic"], fontFamily: SERIF, backgroundColor: "#ffff00" })], { align: "center", lineHeight: "2" })), fonts);
    expect(look).toMatchObject({ bold: true, italic: false, textColor: "#111111", textBackgroundColor: "#ffff00", textAlign: "center", lineHeight: "2" });
    expect(look.fontFamily).toMatchObject({ value: SERIF, mixed: false, isKnownOption: true });
  });
  it("tells nothing where they differ", () => {
    const look = boxLook(box(line([run("a", { color: "#ff0000", fontFamily: SERIF }), run("b", { backgroundColor: "#ffff00" })])), fonts);
    expect(look).toMatchObject({ textColor: "", textBackgroundColor: null, textAlign: "left", lineHeight: "1.75" });
    expect(look.fontFamily).toMatchObject({ value: "", mixed: true });
  });
});

describe("the format of a text which the toolbar does not know", () => {
  const known = { text: { enabled: false, disabledReason: "-", fontFamily: fonts, boxed: true, boxedVariant: "oval" }, lineHeight: "1.75", written: { fontSize: 14, fontSizeMixed: false } } as unknown as TextFormat;
  const sent = (change: (format: TextFormat) => void, own?: Parameters<typeof textFormatFor>[2]) => {
    const send = vi.fn(), fontUsed = vi.fn();
    change(textFormatFor({ ...known, fontUsed }, send, own));
    return [...send.mock.calls, ...fontUsed.mock.calls.map(([font]) => ["used", font])];
  };
  it("is sent in the words of the toolbar", () => {
    expect(sent(({ text }) => { text.toggleInline("bold"); text.setFontSize(10.5); text.stepFontSize(-1); text.applyTextAlign("right"); text.applyBlockStructure("quote"); }))
      .toEqual([["bold"], ["fontSize", "10.5"], ["fontSizeStep", "-1"], ["textAlign", "right"], ["blockStyle", "quote"]]);
    expect(sent(({ text }) => { text.setTextBackgroundColor("#ffff00"); text.setTextBackgroundColor(null); }))
      .toEqual([["backgroundColor", "#ffff00"], ["backgroundColor", ""]]);
    expect(sent(format => format.setLineHeight!("2"))).toEqual([["lineHeight", "2"]]);
  });
  it("remembers a font which was chosen; the font of the note takes the own one away", () => {
    expect(sent(({ text }) => text.fontFamily.select(SERIF))).toEqual([["fontFamily", SERIF], ["used", SERIF]]);
    expect(sent(({ text }) => text.fontFamily.select(DEFAULT_FONT_FAMILY_VALUE))).toEqual([["fontFamily", ""], ["used", ""]]);
  });
  it("takes the frame of the letters away when the same one is chosen again", () => {
    expect(sent(({ text }) => { text.selectBoxedVariant("oval"); text.selectBoxedVariant("thick"); })).toEqual([["boxed"], ["boxedVariant", "thick"]]);
    expect(sent(({ text }) => text.selectBoxedVariant("oval"), { boxed: false })).toEqual([["boxedVariant", "oval"]]);
  });
  it("can be used with the size at the caret, whatever the toolbar says of its own text", () => {
    expect(textFormatFor({ ...known, fontUsed: vi.fn() }, vi.fn()).text).toMatchObject({ enabled: true, disabledReason: undefined, fontSize: 14, canAlign: true, canBlockStyle: false });
  });
});
