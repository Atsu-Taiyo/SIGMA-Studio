import type {
  Graph3DSpec,
  OverlayAsset,
  OverlayGraph3DShape,
  OverlayShape,
  OverlayShapeId,
  OverlaySnapshot,
} from "@/features/document";
import {
  estimateGraph3DSampleCells,
  getGraph3DPreviewSourceHash,
  GRAPH3D_PICTURE_BEFORE_RESHAPE,
  MAX_SCALAR_FIELD_RESOLUTION,
  recordGraph3DPictureAsEarlier,
} from "@/features/drawing";

/**
 * What the picture stored with a 3D figure is worth, decided here for every surface: what the canvas
 * shows, what the page prints (`graph3d-still.tsx`), and what a picture just taken may replace.
 *
 * A stored picture may be the only good one of its figure, so it gives way only when its author is known
 * to have changed the figure or its box since, only to a picture that lacks nothing, and only once: an
 * author who undoes that keeps it.
 */
export type Graph3DPictureState =
  /** There is no picture, or it shows nothing of the figure. */
  | "none"
  /** Nothing says which figure it shows: it may be the right one. */
  | "undated"
  /** It was made before the figure was changed. */
  | "older"
  /** It is of the figure as far as is known, but was made before its box got other proportions. */
  | "reshaped"
  /** It shows the figure as it is. */
  | "current";

/** Earlier versions could store a picture taken of a figure already out of the page: 3px wide. */
const MIN_PICTURE_SIDE = 8;

export function readGraph3DPictureState({ props }: OverlayGraph3DShape, picture: OverlayAsset | undefined): Graph3DPictureState {
  if (!picture || Math.min(picture.props.w, picture.props.h) < MIN_PICTURE_SIDE) return "none";
  if (props.previewSourceHash === undefined) return "undated";
  if (props.previewSourceHash === GRAPH3D_PICTURE_BEFORE_RESHAPE) return fitsBox(props, picture.props) ? "undated" : "reshaped";
  return props.previewSourceHash === getGraph3DPreviewSourceHash(props.spec) ? "current" : "older";
}

/**
 * What the canvas may compute of a figure that has some picture without being asked to: sixteen solids at
 * the highest density take 3.4 GB, and sixty end the app together with the change that outdated the picture.
 */
const MAX_UNASKED_SAMPLE_CELLS = 16 * MAX_SCALAR_FIELD_RESOLUTION ** 3;

/** Whether the canvas draws the figure itself, for lack of a picture that can stand for it. */
export function isGraph3DPictureDue(state: Graph3DPictureState, spec: Graph3DSpec): boolean {
  return state === "none" || (isPictureOutdated(state) && estimateGraph3DSampleCells(spec) <= MAX_UNASKED_SAMPLE_CELLS);
}

const isPictureOutdated = (state: Graph3DPictureState) => state === "older" || state === "reshaped";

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
  const state = readGraph3DPictureState(shape, picture);
  if (state === "none") return true;
  // A picture taken while the figure was being resized is not of the box it ended up with.
  if (state === "undated" || !capture.complete || !fitsBox(shape.props, { w: capture.width, h: capture.height })) return false;
  if (isPictureOutdated(state)) return !isGraph3DPictureBroughtBack(shape);
  return (capture.animated && !picture!.props.isAnimated)
    || !fitsBox(shape.props, picture!.props)
    || (picture!.props.w < capture.width && picture!.props.w < shape.props.w);
}

type Size = { w: number; h: number };

/** `.overlay-graph3d-shape` has a border of 1px, and the picture is of what is inside it. */
const BORDER_PX = 2;
/** What rounding a picture to whole pixels, or drawing one for the box with its border, can cut off. */
const UNSEEN_CUT_PX = 4;

/** Whether a picture fills the figure's box without being cut. */
function fitsBox({ w, h }: Size, picture: Size): boolean {
  const box = { w: Math.max(1, w - BORDER_PX), h: Math.max(1, h - BORDER_PX) };
  const scale = Math.max(box.w / picture.w, box.h / picture.h);
  return isUnseen(picture.w * scale, box.w) && isUnseen(picture.h * scale, box.h);
}

const isUnseen = (drawn: number, box: number) => drawn - box <= Math.max(UNSEEN_CUT_PX, box * 0.02);

/** Where in the figure's box a picture made for another box is whole, or null when it fills the box. */
export function placeGraph3DPicture({ w, h }: Size, picture: Size): Size & { x: number; y: number } | null {
  if (fitsBox({ w, h }, picture)) return null;
  const scale = Math.min(w / picture.w, h / picture.h);
  const size = { w: picture.w * scale, h: picture.h * scale };
  return { x: (w - size.w) / 2, y: (h - size.h) / 2, ...size };
}

/**
 * The shapes about to be written over `base`, with the pictures that an author's resize has outdated recorded
 * as such. Every edit of the canvas is written through here, and nothing else is: an undo is not an edit.
 */
export function outdateReshapedGraph3DPictures(
  base: OverlaySnapshot,
  shapes: OverlayShape[],
  assets: Record<string, OverlayAsset>,
): OverlayShape[] {
  let changed = false;
  const next = shapes.map((shape) => {
    if (shape.type !== "graph3dShape") return shape;
    const before = base.shapes.find(({ id }) => id === shape.id);
    if (before === shape || before?.type !== "graph3dShape") return shape;
    const picture = readPicture(shape, assets);
    const pictureBefore = readPicture(before, base.assets);
    // Taken again in the new box, or put back into the box it was made for.
    if (!picture || picture.props.src !== pictureBefore?.props.src || fitsBox(shape.props, picture.props)) return shape;
    // A drag that went on after it was written works from the figure as it was when the drag began.
    const losesRecord = isPictureOutdated(readGraph3DPictureState(before, pictureBefore))
      && !isPictureOutdated(readGraph3DPictureState(shape, picture));
    const outdated = losesRecord
      ? { ...shape, props: { ...shape.props, previewSourceHash: before.props.previewSourceHash } }
      : recordGraph3DPictureAsEarlier(before, shape);
    changed ||= outdated !== shape;
    return outdated;
  });
  return changed ? next : shapes;
}

const readPicture = ({ props }: OverlayGraph3DShape, assets: Record<string, OverlayAsset>): OverlayAsset | undefined => (
  assets[props.previewAssetId ?? ""]
);

/**
 * Figures, as they were with an outdated picture, that only an undo can bring back: `found` before a change
 * of the author, or with a picture that was then `replaced`. That picture stays with them, or the undo
 * would be undone. Kept for as long as the app runs, like the undo steps of its materials: the canvas
 * itself is gone whenever the author is in the text.
 */
const broughtBack = new Map<string, "found" | "replaced">();

const keyOf = ({ id, props }: OverlayGraph3DShape) => (
  [id, props.w, props.h, props.previewSourceHash, getGraph3DPreviewSourceHash(props.spec)].join(" ")
);

/** Whether the outdated picture of the figure is one its author went back to. */
export function isGraph3DPictureBroughtBack(shape: OverlayGraph3DShape): boolean {
  return broughtBack.has(keyOf(shape));
}

/** Follows the figures of one canvas, to tell which of their outdated pictures an undo step holds. */
export function createGraph3DPictureLog() {
  const held = new Set<string>();
  const seen = new Map<OverlayShapeId, { shape: OverlayGraph3DShape; source: string | undefined }>();
  return {
    /** To be called with the shapes of the canvas every time they change. */
    follow(shapes: readonly OverlayShape[], assets: Record<string, OverlayAsset>): void {
      for (const shape of shapes) {
        if (shape.type !== "graph3dShape") continue;
        const before = seen.get(shape.id);
        if (before?.shape === shape) continue;
        const source = readPicture(shape, assets)?.props.src;
        seen.set(shape.id, { shape, source });
        // Another picture, or only moved: nothing about the figure changed under the picture.
        if (!before || before.source !== source || before.shape.props === shape.props) continue;
        const [from, to] = [keyOf(before.shape), keyOf(shape)];
        if (from === to) continue;
        if (!held.has(from)) broughtBack.set(from, "found");
        if (broughtBack.get(to) === "found") continue;
        broughtBack.delete(to);
        held.add(to);
      }
    },
    /**
     * Records that `picture` gives way to a new one, and tells whether that has to be an undo step of its own:
     * no step holds an outdated picture, unless the change that outdated it was made on this canvas. The new
     * one is then part of that change.
     */
    replace(shape: OverlayGraph3DShape, picture: OverlayAsset | undefined): { ownStep: boolean } {
      if (!isPictureOutdated(readGraph3DPictureState(shape, picture))) return { ownStep: false };
      const key = keyOf(shape);
      broughtBack.set(key, "replaced");
      return { ownStep: !held.has(key) };
    },
  };
}
