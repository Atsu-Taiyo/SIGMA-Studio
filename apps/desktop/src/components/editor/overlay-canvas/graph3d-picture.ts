import type { Graph3DSpec, OverlayAsset, OverlayGraph3DShape } from "@/features/document";
import { getGraph3DPreviewSourceHash } from "@/features/drawing";

/**
 * What the picture stored with a 3D figure is worth, decided here for every surface: what the canvas
 * shows, what the page prints (`graph3d-still.tsx`), and what a picture just taken may replace.
 *
 * A stored picture may be the only good one of its figure, so it gives way only when it is known to be
 * of an earlier figure, and only to a picture that lacks nothing.
 */
export type Graph3DPictureState =
  /** There is no picture, or it shows nothing of the figure. */
  | "none"
  /** Nothing says which figure it shows: it may be the right one. */
  | "undated"
  /** It was made before the figure was changed. */
  | "older"
  /** It shows the figure as it is. */
  | "current";

/** Earlier versions could store a picture taken of a figure already out of the page: 3px wide. */
const MIN_PICTURE_SIDE = 8;

/** Recorded for an undated picture once its figure is changed. No figure has this hash. */
const FIGURE_BEFORE_A_CHANGE = "before-change";

export function readGraph3DPictureState({ props }: OverlayGraph3DShape, picture: OverlayAsset | undefined): Graph3DPictureState {
  if (!picture || Math.min(picture.props.w, picture.props.h) < MIN_PICTURE_SIDE) return "none";
  if (props.previewSourceHash === undefined) return "undated";
  return props.previewSourceHash === getGraph3DPreviewSourceHash(props.spec) ? "current" : "older";
}

/** Whether the canvas draws the figure itself, for lack of a picture that can stand for it. */
export function isGraph3DPictureDue(state: Graph3DPictureState): boolean {
  return state === "none" || state === "older";
}

/** A picture just taken of the figure on the canvas. */
export interface Graph3DCapture {
  width: number;
  height: number;
  animated: boolean;
  /** Nothing of the figure is missing from it. */
  complete: boolean;
}

/** Whether a picture just taken of the figure may take the place of the one stored with it. */
export function mayReplaceGraph3DPicture(
  shape: OverlayGraph3DShape,
  picture: OverlayAsset | undefined,
  capture: Graph3DCapture,
): boolean {
  switch (readGraph3DPictureState(shape, picture)) {
    case "none": return true;
    case "undated": return false;
    case "older": return capture.complete;
    case "current": return capture.complete
      && ((capture.animated && !picture!.props.isAnimated) || !fitsFigure(shape, picture!, capture));
  }
}

/** Whether the picture was made for the figure's box: in its proportions, and no smaller than it. */
function fitsFigure({ props }: OverlayGraph3DShape, { props: { w, h } }: OverlayAsset, capture: Graph3DCapture): boolean {
  const sameProportions = Math.abs((w / h) / (capture.width / capture.height) - 1) < 0.02;
  return sameProportions && (w >= capture.width || w >= props.w);
}

/**
 * The figure as its author changed it. A picture that did not say which figure it shows is now known to
 * be of an earlier one.
 */
export function changeGraph3DSpec(shape: OverlayGraph3DShape, spec: Graph3DSpec): OverlayGraph3DShape {
  const { previewAssetId, previewSourceHash, spec: previous } = shape.props;
  const becomesOlder = previewAssetId !== undefined && previewSourceHash === undefined
    && getGraph3DPreviewSourceHash(previous) !== getGraph3DPreviewSourceHash(spec);
  return { ...shape, props: { ...shape.props, spec, ...(becomesOlder ? { previewSourceHash: FIGURE_BEFORE_A_CHANGE } : {}) } };
}
