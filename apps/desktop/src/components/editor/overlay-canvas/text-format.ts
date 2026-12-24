import { applyTextFormatCommand, normalizeTextFormatBoxedVariant, updateParagraphAttributes } from "@/components/tiptap/text-format-controller";
import {
  fontSizeToOverlaySize,
  formatOverlayTextBlocks,
  normalizeLineHeight,
  parseFontSizeStepDirection,
  stepFontSize,
  type OverlayTextCommand,
} from "@/features/document";
import { getTextShapeFontSizePt } from "@/features/drawing";
import type { Editor as TiptapEditor } from "@tiptap/core";
import type { OverlayShape } from "./types";

/** 図形の中の文字へ送る書式。`blockStyle` (箇条書き・引用など) は、文字を編集している間だけ効く。 */
export type TextShapeCommand = OverlayTextCommand | "blockStyle";

type TextShape = Extract<OverlayShape, { type: "text" | "callout" }>;
type TextShapePatch = Partial<Pick<TextShape["props"], "blocks" | "fontSize" | "size">>;

/** 文字の箱を丸ごと選んでいるときの書式。中の文字すべてが同じ書式になる。変えるものが無ければ undefined。 */
export function formatTextShape(shape: TextShape, command: TextShapeCommand, value?: string): TextShapePatch | undefined {
  if (command === "blockStyle") {
    return undefined;
  }
  if (command === "fontSize" || command === "fontSizeStep") {
    // ＋ / −: the shape's size and every run's own size each move one step, keeping their difference.
    const direction = command === "fontSizeStep" ? parseFontSizeStepDirection(value) : null;
    const fontSize = command === "fontSize" ? Number(value) : direction ? stepFontSize(getTextShapeFontSizePt(shape), direction) : NaN;
    return value && Number.isFinite(fontSize)
      ? { fontSize, size: fontSizeToOverlaySize(fontSize), blocks: formatOverlayTextBlocks(shape.props.blocks, command, value) }
      : undefined;
  }
  return { blocks: formatOverlayTextBlocks(shape.props.blocks, command, value) };
}

/** 図形や表のセルの文字を編集しているときの書式。選んだ範囲か、次に打つ文字に付く。 */
export function formatTextEditor(textEditor: TiptapEditor, command: TextShapeCommand, value?: string): void {
  const stepDirection = command === "fontSizeStep" ? parseFontSizeStepDirection(value) : null;
  if (command === "fontSize" && value) {
    textEditor.chain().focus().setFontSize(Number(value)).run();
  } else if (stepDirection) {
    textEditor.chain().focus().stepFontSize(stepDirection).run();
  } else if (command === "bold") {
    textEditor.chain().focus().toggleBold().run();
  } else if (command === "italic") {
    textEditor.chain().focus().toggleItalic().run();
  } else if (command === "underline") {
    textEditor.chain().focus().toggleUnderline().run();
  } else if (command === "boxed") {
    textEditor.chain().focus().toggleBoxedText().run();
  } else if (command === "boxedPaddingY" && value) {
    const paddingY = Number.parseFloat(value);
    if (Number.isFinite(paddingY) && paddingY >= 0) {
      textEditor.chain().focus().setBoxedTextPaddingY(paddingY).run();
    }
  } else if (command === "boxedVariant" && value) {
    const variant = normalizeTextFormatBoxedVariant(value);
    if (variant) {
      textEditor.chain().focus().setBoxedTextVariant(variant).run();
    }
  } else if (command === "boxedRoundness" && value) {
    const roundness = Number.parseFloat(value);
    if (Number.isFinite(roundness) && roundness >= 0) {
      textEditor.chain().focus().setBoxedTextRoundness(roundness).run();
    }
  } else if (command === "color" && value) {
    textEditor.chain().focus().setTextColor(value).run();
  } else if (command === "backgroundColor") {
    const chain = textEditor.chain().focus();
    if (value) {
      chain.setTextBackgroundColor(value).run();
    } else {
      chain.unsetTextBackgroundColor().run();
    }
  } else if (command === "fontFamily") {
    const chain = textEditor.chain().focus();
    if (value) {
      chain.setFontFamily(value).run();
    } else {
      chain.unsetFontFamily().run();
    }
  } else if (command === "lineHeight" && value) {
    const lineHeight = normalizeLineHeight(value);
    if (lineHeight) {
      updateParagraphAttributes(textEditor, textEditor.chain().focus(), "paragraph", { lineHeight }).run();
    }
  } else if (command === "textAlign" && value) {
    updateParagraphAttributes(textEditor, textEditor.chain().focus(), "paragraph", { textAlign: value }).run();
  } else if (command === "blockStyle" && value) {
    applyTextFormatCommand(textEditor, { command, value }, {
      selection: null,
      blockNodeType: "paragraph",
      allowBlockStyle: true,
    });
  }
}
