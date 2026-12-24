import type { OverlayBounds, OverlayShape } from "@/features/document";

import { getShapeRotation } from "./shape-bounds";
import { getTextShapeLineHeightPx } from "./text-shape-font";

/**
 * The width of a text box which follows its text: a letter more makes it wider instead of going to a new line, and a letter
 * less makes it narrower. The text tool of the iPad app makes such boxes.
 *
 * Nothing in the note tells them from a box whose width somebody chose, and nothing has to: a box follows its text when it
 * is exactly as wide as its text. A box made by a click on the PC (`DEFAULT_TEXT_SHAPE_WIDTH`) or by dragging is not, and
 * keeps its width.
 *
 * The one place for this rule: the canvas of the material and the note of the iPad app both ask here.
 */

/** A box before its first letter: two letters wide. No text makes one narrower. */
export const START_TEXT_BOX_WIDTH = getTextShapeLineHeightPx("m") * 2;
/** Beside the text there is room for the caret, and for another browser which draws the letters a little wider. */
const BESIDE_TEXT_PX = 2;
/** Text goes no closer to the edge of the paper. */
const PAPER_EDGE_PX = 16;
/** Two browsers measure the same text up to a pixel apart. */
const SAME_WIDTH_PX = 1;

/** The paper on the canvas, and what its margins leave of it (`placementArea`). A board has none. */
export interface TextBoxPaper {
  page: Pick<OverlayBounds, "x" | "w">;
  margins: Pick<OverlayBounds, "x" | "w">;
}

/** How wide a text box is, and how wide its text may make it. */
export interface TextBoxSpan {
  w: number;
  room: number;
}

/** Nothing for what is no text box, and for one whose text is laid out in another way than from edge to edge. */
export function textBoxSpan(shape: OverlayShape | undefined, paper?: TextBoxPaper): TextBoxSpan | undefined {
  if (shape?.type !== "text" || shape.props.textWrap || shape.props.textScaleX) {
    return undefined;
  }
  const { x, props: { w } } = shape;
  // The edges are to the right only of a box which lies straight.
  if (!paper || getShapeRotation(shape) !== 0) {
    return { w, room: Infinity };
  }
  // A box which was laid over the margin may go on to the edge of the paper, and one which lies beyond that stays.
  const edge = [paper.margins.x + paper.margins.w, paper.page.x + paper.page.w - PAPER_EDGE_PX]
    .find((right) => x + w <= right + SAME_WIDTH_PX);
  return { w, room: edge === undefined ? w : edge - x };
}

export interface TextBoxFollower {
  /** The text is this wide, and the writer did not make it so: the box was opened, or an undo or somebody else changed it. */
  saw(textWidth: number): void;
  /**
   * The writer changed the text. Returns the width for the box, or nothing for a box which keeps its own.
   * `shown`: the change is not in the note yet, as while a formula is being written.
   */
  follow(box: TextBoxSpan, textWidth: () => number, options?: { shown?: boolean }): number | undefined;
}

/**
 * Follows one box for as long as somebody writes in it. Whether the box follows its text is found out at the first change,
 * and holds until it gets a width from elsewhere: text which fills a box of a chosen width by chance does not make that one
 * follow, and text which has come to the edge of the paper and goes on in a new line is still followed back.
 */
export function createTextBoxFollower(): TextBoxFollower {
  /** As wide as the box would be around the text in the note. Not known for a box which keeps its width. */
  let around: number | undefined;
  let follows: boolean | undefined;
  /** The widths for which `follows` holds: the one in the note, and the last two from here, as the drawing may be one behind. */
  let own: number | undefined;
  let given: (number | undefined)[] = [];

  return {
    saw(textWidth) {
      around = widthAround(textWidth);
    },
    follow({ w, room }, textWidth, options) {
      if (w !== own && !given.includes(w)) {
        follows = undefined;
        own = w;
        given = [];
      }
      const next = follows === false ? undefined : widthAround(textWidth());
      if (next !== undefined) {
        around ??= next;
        follows ??= Math.abs(w - around) <= SAME_WIDTH_PX;
      }
      if (next === undefined || !follows) {
        around = undefined;
        return undefined;
      }
      // Another colour or alignment leaves the text as wide as it was.
      const width = next === around ? own : Math.max(START_TEXT_BOX_WIDTH, Math.min(next, room));
      if (width !== given[0]) {
        given = [width, given[0]];
      }
      if (!options?.shown) {
        around = next;
        own = width;
      }
      return width;
    },
  };
}

function widthAround(textWidth: number): number {
  return Math.max(START_TEXT_BOX_WIDTH, Math.ceil(textWidth) + BESIDE_TEXT_PX);
}
