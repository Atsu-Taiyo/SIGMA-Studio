import { useLayoutEffect, useState } from "react";
import { readRenderedTextFontSize, type SelectionFontSize } from "@/components/tiptap/text-format-font-size";
import { getOverlayTextFormatState, overlayTextBlockInlineRuns, type OverlayShape, type OverlayTextBlock, type SigmaDocument, type TextAlign } from "@/features/document";
import { getShapeRotation, isOverlayRichTextShape } from "@/features/drawing";
import { inkShapes, withInkShapes } from "@/lib/notebook-ink";
import { BASE_EDITOR_LINE_HEIGHT } from "../editor-shell/constants";
import { fontFamilyFormatValue } from "../editor-shell/FontFamilyMenuContent";
import type { SelectionToolbarTextBinding } from "../editor-shell/selection-toolbar/binding";
import { clampBoxedTextPaddingY, clampBoxedTextRoundness, getFontFamilyLabel, normalizeToolbarFontFamily } from "../editor-shell/toolbar-formatting";
import type { TextShapeCommand } from "../overlay-canvas/text-format";
import { measuredShapeHeight, measureOverlayTextContentHeight, measureOverlayTextNaturalWidth, overlayTextBoxHeightForContent } from "../overlay-canvas/text-shape-measure";
import { findOverlayShapeElement } from "../page-canvas/comment-geometry";

export type TextBox = Extract<OverlayShape, { type: "text" | "callout" }>;

/** How a text looks and what changes it: the binding of the toolbar of the editor of the material, and the height of the lines. */
export interface TextFormat {
  text: SelectionToolbarTextBinding;
  lineHeight: string;
  /** Left out where the lines have no height of their own (a cell of a table). */
  setLineHeight?(value: string): void;
  /** The size at the caret, also of an editor which the toolbar does not know (`NotebookShapeEditor`). */
  written: SelectionFontSize;
  /** A font which was chosen: it comes first in the list, and new text begins with it. */
  fontUsed(font: string): void;
}
export type SendFormat = (command: TextShapeCommand, value?: string) => void;
type Look = Partial<SelectionToolbarTextBinding> & { lineHeight?: string };

/** The same format for a text which the toolbar does not know: `own` is how that looks, and `send` changes it. */
export function textFormatFor(format: TextFormat, send: SendFormat, own: Look = {}): TextFormat {
  const look = { ...format.text, ...format.written, ...own };
  return {
    ...format,
    lineHeight: own.lineHeight ?? format.lineHeight,
    setLineHeight: value => send("lineHeight", value),
    text: {
      ...look, enabled: true, disabledReason: undefined, canAlign: true, canBlockStyle: false,
      fontFamily: { ...look.fontFamily, select: value => { const font = fontFamilyFormatValue(value); format.fontUsed(font); send("fontFamily", font); } },
      toggleInline: command => send(command),
      applyBlockStructure: value => send("blockStyle", value),
      setFontSize: size => send("fontSize", String(size)),
      stepFontSize: direction => send("fontSizeStep", String(direction)),
      toggleBoxed: () => send("boxed"),
      selectBoxedVariant: variant => look.boxed && look.boxedVariant === variant ? send("boxed") : send("boxedVariant", variant),
      setBoxedPaddingY: value => send("boxedPaddingY", String(clampBoxedTextPaddingY(value))),
      setBoxedRoundness: value => send("boxedRoundness", String(clampBoxedTextRoundness(value))),
      setTextColor: color => send("color", color),
      setTextBackgroundColor: color => send("backgroundColor", color ?? ""),
      applyTextAlign: align => send("textAlign", align),
    },
  };
}

/** The same format, each change of which goes through `when`: it may have to wait (`onceConverted`). */
export function heldFormat({ text, setLineHeight, ...format }: TextFormat, when: (change: () => void) => void): TextFormat {
  const held = <A extends unknown[]>(change: (...args: A) => void) => (...args: A) => when(() => change(...args));
  return { ...format, setLineHeight: setLineHeight && held(setLineHeight), text: { ...text,
    fontFamily: { ...text.fontFamily, select: held(text.fontFamily.select) },
    toggleInline: held(text.toggleInline), applyBlockStyle: held(text.applyBlockStyle), applyBlockStructure: held(text.applyBlockStructure),
    setFontSize: held(text.setFontSize), stepFontSize: held(text.stepFontSize), toggleBoxed: held(text.toggleBoxed),
    selectBoxedVariant: held(text.selectBoxedVariant), setBoxedPaddingY: held(text.setBoxedPaddingY), setBoxedRoundness: held(text.setBoxedRoundness),
    setTextColor: held(text.setTextColor), setTextBackgroundColor: held(text.setTextBackgroundColor), applyTextAlign: held(text.applyTextAlign),
    insertBoxBlock: held(text.insertBoxBlock) } };
}

/** What all values are, or nothing where they differ. */
const shared = <T,>(values: readonly T[]): { value?: T; mixed: boolean } =>
  values.every(value => value === values[0]) ? { value: values[0], mixed: false } : { mixed: true };
const alignOf = (block: OverlayTextBlock): TextAlign | undefined => block.type === "list" ? block.items[0]?.align : "align" in block ? block.align : undefined;

/** How the text of a whole box looks. Its marks are read as the toolbar of the editor of the material reads them. */
export function boxLook({ props: { blocks, color } }: TextBox, fonts: SelectionToolbarTextBinding["fontFamily"]): Look {
  const runs = blocks.flatMap(block => overlayTextBlockInlineRuns(block)).filter(run => run.type === "text");
  const font = shared(runs.map(run => normalizeToolbarFontFamily(run.fontFamily))), value = font.mixed ? "" : normalizeToolbarFontFamily(font.value);
  const listed = [...fonts.customOptions, ...fonts.groups.flatMap(group => group.options)];
  return {
    ...getOverlayTextFormatState(blocks),
    textColor: shared(runs.map(run => run.color ?? color)).value ?? (runs.length ? "" : color),
    textBackgroundColor: shared(runs.map(run => run.backgroundColor)).value ?? null,
    textAlign: shared(blocks.map(alignOf)).value ?? "left",
    lineHeight: shared(blocks.map(block => "lineHeight" in block ? block.lineHeight : undefined)).value ?? BASE_EDITOR_LINE_HEIGHT,
    fontFamily: { ...fonts, value, mixed: font.mixed, label: font.mixed ? "" : getFontFamilyLabel(value, fonts.customOptions), isKnownOption: font.mixed || listed.some(option => option.value === value) },
  };
}

export const textOfBox = (canvas: HTMLElement, id: string) => findOverlayShapeElement(canvas, id)?.querySelector<HTMLElement>(".overlay-text-shape-content");

/** The size of the letters of a whole box, as it is drawn: headings have their own. */
export function useBoxSize(canvas: HTMLElement, box?: TextBox): SelectionFontSize {
  const [measured, set] = useState<{ id: string; size: SelectionFontSize }>();
  useLayoutEffect(() => {
    if (!box) return;
    // After the paper has drawn the change.
    const frame = requestAnimationFrame(() => {
      const content = textOfBox(canvas, box.id);
      if (content) set({ id: box.id, size: readRenderedTextFontSize(content) });
    });
    return () => cancelAnimationFrame(frame);
  }, [canvas, box]);
  return measured && measured.id === box?.id ? measured.size : { fontSize: null, fontSizeMixed: false };
}

/** How high the text of a box is drawn, once that no longer changes: the frames around letters find their place a little later. */
function drawnHeight(canvas: HTMLElement, box: TextBox, then: (height: number) => void) {
  const rotated = getShapeRotation(box) !== 0;
  let height = 0, same = 0, frames = 0;
  const look = () => {
    const content = textOfBox(canvas, box.id);
    if (!content) return;
    const now = measureOverlayTextContentHeight(content, { rotated });
    same = now === height ? same + 1 : 0; height = now;
    if (same === STILL_FRAMES || ++frames === MOST_FRAMES) then(height); else requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
}
const STILL_FRAMES = 4, MOST_FRAMES = 40;

/**
 * A box follows its letters. The paper finds the new height by itself, but the note has to know it: the frame around
 * what is chosen goes by it. A box as wide as its text, as the text tool makes it, stays so: else the last letter would
 * go to a new line at the first step. Asked before the change; after it `fit` is told the width, and then the height of the text.
 * `widens`: left out for a width chosen by hand, which stays.
 */
export function followsItsText(canvas: HTMLElement, box: TextBox, widens = true): ((fit: (size: BoxSize) => void) => void) | undefined {
  const content = textOfBox(canvas, box.id), { w } = box.props;
  if (!content) return;
  const tight = widens && box.type === "text" && (measureOverlayTextNaturalWidth(content) ?? Infinity) <= w + 1;
  return fit => requestAnimationFrame(() => requestAnimationFrame(() => {
    const now = tight && textOfBox(canvas, box.id), width = now && measureOverlayTextNaturalWidth(now);
    if (width && width > w) fit({ width: Math.ceil(width) + 2 });
    drawnHeight(canvas, box, height => fit({ height }));
  }));
}
/** What `followsItsText` tells of the text of a box. */
export interface BoxSize { width?: number; height?: number }

/** The note with boxes as large as their text. `room`: how wide one may become which begins there. */
export function fittedBox(d: SigmaDocument, sizes: ReadonlyMap<string, BoxSize>, room: (x: number) => number): SigmaDocument {
  let changed = false;
  const shapes = inkShapes(d).map((shape): OverlayShape => {
    const size = sizes.get(shape.id);
    if (!size || !isOverlayRichTextShape(shape)) return shape;
    const w = size.width ? Math.max(shape.props.w, Math.min(size.width, room(shape.x))) : shape.props.w;
    const h = size.height ? measuredShapeHeight(shape, overlayTextBoxHeightForContent(shape, size.height)) : shape.props.h;
    if (w === shape.props.w && h === shape.props.h) return shape;
    changed = true;
    return { ...shape, props: { ...shape.props, w, h } } as OverlayShape;
  });
  return changed ? withInkShapes(d, shapes) : d;
}
