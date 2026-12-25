import { useRef } from "react";
import type { OverlayTextBlock, SigmaDocument } from "@/features/document";
import { getPageMetrics, isWhiteboardPageLayout } from "@/features/document/application/page-layout";
import { createTextBoxFollower, getShapeRotation, isOverlayRichTextShape, preserveRotatedTextResizeTopLeft, textBoxSpan, type TextBoxFollower, type TextBoxPaper } from "@/features/drawing";
import { inkShapes, withInkShapes } from "@/lib/notebook-ink";
import { placementArea } from "../overlay-canvas/figure-placement";
import { createOverlayTextWidthReader, measuredShapeHeight, measureOverlayTextContentHeight, overlayTextBoxHeightForContent } from "../overlay-canvas/text-shape-measure";
import { areOverlayTextBlocksEqual } from "../overlay-canvas/use-shape-editor-controller";
import { onceFontsAreLoaded } from "../text-flow/measured-fonts";
import { textOfBox, type TextBox } from "./text-format";

type Change = (doc: SigmaDocument) => SigmaDocument;
type Commit = (change: Change, options?: { coalesce: true }) => boolean;

/** The frames around letters find their place a little after the paper has drawn a change. */
const STILL_FRAMES = 4, MOST_FRAMES = 40;

/** The paper before whose edge the lines of a box end (`textBoxSpan`). A board has none. */
export const linesEndAt = ({ pageLayout }: SigmaDocument): TextBoxPaper | undefined =>
  isWhiteboardPageLayout(pageLayout) ? undefined : placementArea(getPageMetrics(pageLayout), { x: 0, y: 0 });

export interface BoxSize { w?: number; h?: number }
/** The box with a new size for its text. The first letter stays where it is, also in a turned box. */
export function sizedBox<T extends TextBox>(box: T, { w = box.props.w, h = box.props.h }: BoxSize): T {
  return w === box.props.w && h === box.props.h ? box : preserveRotatedTextResizeTopLeft(box, { ...box, props: { ...box.props, w, h } });
}

/**
 * Boxes whose text is changed without being written in: by the format of the whole box, or by words which are replaced.
 * They become as large as their text is drawn then, in the same step of undo. The paper finds the new height by itself,
 * but the note has to know it: the frame around what is chosen goes by it. The width is that of the text where it was
 * before (`createTextBoxFollower`).
 */
export function useBoxSizes(canvas: HTMLElement | null, commit: Commit) {
  /** The boxes of the last change: after the next one it is still known which of them follow their text. */
  const followed = useRef(new Map<string, { follower: TextBoxFollower; read: (text: HTMLElement) => number }>());
  /** Gives the boxes of the last change their width at once, before the next one. */
  const early = useRef<() => void>(undefined);

  /** Looks at the boxes until the paper no longer draws them in another way. `texts`: what a change has made of them, for their width may follow it. */
  const look = (boxes: readonly TextBox[], texts?: ReadonlyMap<string, OverlayTextBlock[]>) => {
    const drawn = new Map<string, { width?: number; height: number }>(), known = followed.current;
    /** The change may be undone, or somebody else may have changed the text. The paper can still draw what was there before. */
    const isAnother = ({ id, props }: TextBox) => {
      const text = texts?.get(id);
      return !!text && !areOverlayTextBlocksEqual(props.blocks, text);
    };
    const fit = (by: (box: TextBox, now: { width?: number; height: number }, paper?: TextBoxPaper) => TextBox) => commit(d => {
      const paper = linesEndAt(d), all = inkShapes(d);
      const next = all.map(shape => {
        const now = isOverlayRichTextShape(shape) ? drawn.get(shape.id) : undefined;
        return now && isOverlayRichTextShape(shape) && !isAnother(shape) ? by(shape, now, paper) : shape;
      });
      return next.some((shape, i) => shape !== all[i]) ? withInkShapes(d, next) : d;
    }, { coalesce: true });
    const again = () => {
      let other = false;
      for (const box of boxes) {
        const text = canvas && textOfBox(canvas, box.id);
        if (!text) continue;
        const width = texts && known.get(box.id)?.read(text), height = measureOverlayTextContentHeight(text, { rotated: getShapeRotation(box) !== 0 });
        const before = drawn.get(box.id);
        if (before && before.width === width && before.height === height) continue;
        other = true;
        drawn.set(box.id, { width, height });
      }
      if (other && texts) fit((box, { width }, paper) => {
        const span = textBoxSpan(box, paper);
        if (!span || width === undefined || !texts.has(box.id)) return box;
        return sizedBox(box, { w: known.get(box.id)?.follower.follow(span, () => width) });
      });
      return other;
    };
    let still = 0, frames = 0;
    const next = () => requestAnimationFrame(() => {
      still = again() ? 0 : still + 1;
      if (still < STILL_FRAMES && ++frames < MOST_FRAMES) { next(); return; }
      fit((box, { height }) => sizedBox(box, { h: measuredShapeHeight(box, overlayTextBoxHeightForContent(box, height)) }));
      // Until a font which was just chosen is there, the letters are drawn in another one.
      onceFontsAreLoaded(() => { still = frames = 0; next(); });
    });
    if (texts) early.current = again;
    requestAnimationFrame(next);
  };

  return {
    /** Changes the text of these boxes. */
    changeText(boxes: readonly TextBox[], change: Change): boolean {
      early.current?.();
      if (!boxes.length) return commit(change);
      followed.current = new Map(boxes.flatMap(({ id }) => {
        const text = canvas && textOfBox(canvas, id);
        if (!text) return [];
        const box = followed.current.get(id) ?? { follower: createTextBoxFollower(), read: createOverlayTextWidthReader() };
        box.follower.saw(box.read(text));
        return [[id, box]];
      }));
      const texts = new Map<string, OverlayTextBlock[]>();
      const done = commit(d => {
        const next = change(d);
        if (next === d) return d;
        const were = new Map(inkShapes(d).map(shape => [shape.id, shape]));
        return withInkShapes(next, inkShapes(next).map(shape => {
          const was = were.get(shape.id);
          if (shape === was || !isOverlayRichTextShape(shape) || !followed.current.has(shape.id)) return shape;
          texts.set(shape.id, shape.props.blocks);
          // Larger letters make the box higher by themselves, and a turned one would go to another place.
          return was && isOverlayRichTextShape(was) ? preserveRotatedTextResizeTopLeft(was, shape) : shape;
        }));
      });
      if (done) look(boxes, texts);
      return done;
    },
    /** These boxes have another width or place: they are as high as their lines are now. */
    fitHeight: (boxes: readonly TextBox[]) => look(boxes),
  };
}
