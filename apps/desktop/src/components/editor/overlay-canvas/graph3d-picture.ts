import {
  pruneUnusedOverlayAssets,
  type Graph3DSpec,
  type OverlayAsset,
  type OverlayGraph3DShape,
  type OverlayShape,
  type OverlayShapeId,
  type OverlaySnapshot,
} from "@/features/document";
import {
  estimateGraph3DSampleCells,
  getGraph3DPreviewSourceHash,
  graph3DHasPageAnimation,
  MAX_SCALAR_FIELD_RESOLUTION,
} from "@/features/drawing";
import { isGraph3DPreviewOfFigure, readGraph3DFigureSpec } from "@/lib/graph3d-figure";
import type { Translate } from "@/lib/i18n";

import { createOverlayAssetId } from "./ids";

/**
 * What the picture stored with a 3D figure is worth, decided here for every surface: what the canvas
 * shows, what the page prints (`graph3d-still.tsx`), and what a picture just taken may replace.
 *
 * A stored picture may be the only good one of its figure, and replacing it cannot be told from an edit
 * by whoever undoes next. So a picture is taken only of a figure that has none, and of one whose author
 * just changed it (`Graph3DPictureRequests`). Neither selecting a figure nor undoing a change asks for one.
 */
export type Graph3DPictureState =
  /** There is no picture, or it shows nothing of the figure. */
  | "none"
  /** Nothing says which figure it shows: it may be the right one. */
  | "undated"
  /** It was made before the figure was changed. */
  | "older"
  /** It is of the figure as far as is known, but of a box with other proportions. */
  | "reshaped"
  /** It shows the figure as it is. */
  | "current";

/** Earlier versions could store a picture taken of a figure already out of the page: 3px wide. */
const MIN_PICTURE_SIDE = 8;

/** Recorded for a picture that did not say which figure it shows, once its figure is changed. No figure has this hash. */
const BEFORE_A_CHANGE = "before-change";

export function readGraph3DPictureState(figure: OverlayGraph3DShape, picture: OverlayAsset | undefined): Graph3DPictureState {
  const { props } = figure;
  if (!picture || Math.min(picture.props.w, picture.props.h) < MIN_PICTURE_SIDE) return "none";
  const dated = props.previewSourceHash !== undefined;
  if (dated && !isGraph3DPreviewOfFigure(figure)) return "older";
  if (!fitsBox(props, picture.props)) return "reshaped";
  return dated ? "current" : "undated";
}

/**
 * What the canvas may compute of a figure that has some picture without being asked to: sixteen solids at
 * the highest density take 3.4 GB, and sixty end the app together with the change that outdated the picture.
 */
const MAX_UNASKED_SAMPLE_CELLS = 16 * MAX_SCALAR_FIELD_RESOLUTION ** 3;

export const isGraph3DTooDenseToDrawUnasked = (spec: Graph3DSpec) => estimateGraph3DSampleCells(spec) > MAX_UNASKED_SAMPLE_CELLS;

/** Whether the canvas draws the figure itself, for lack of a picture that can stand for it. */
export function isGraph3DPictureDue(state: Graph3DPictureState, spec: Graph3DSpec): boolean {
  return state === "none" || ((state === "older" || state === "reshaped") && !isGraph3DTooDenseToDrawUnasked(spec));
}

/** A picture just taken of the figure on the canvas. */
export interface Graph3DCapture {
  width: number;
  height: number;
  animated: boolean;
  /** Nothing of the figure is missing from it. */
  complete: boolean;
}

/**
 * What to do with a picture taken of the figure, because it has none or its author asked for one
 * (`isGraph3DPictureWanted`): `store` it, or `keep` the one it has. One that lacks a part never replaces
 * another. `retake` is for one taken while the figure was being resized, which is not of the box it has now.
 */
export function judgeGraph3DCapture(
  shape: OverlayGraph3DShape,
  picture: OverlayAsset | undefined,
  capture: Graph3DCapture,
): "store" | "keep" | "retake" {
  const state = readGraph3DPictureState(shape, picture);
  if (state === "none") return "store";
  if (!fitsBox(shape.props, { w: capture.width, h: capture.height })) return "retake";
  const adds = state !== "current" || !isSharpEnough(shape, picture!) || (capture.animated && !picture!.props.isAnimated);
  return capture.complete && adds ? "store" : "keep";
}

export function createGraph3DPictureAsset(
  dataUrl: string,
  { width, height, animated }: Graph3DCapture,
  tShape: Translate<"shape">,
): OverlayAsset {
  return {
    id: createOverlayAssetId(),
    type: "image",
    props: {
      // The capture is supersampled above the shape's document size so it stays sharp when the
      // document is zoomed in or printed; the asset records what was actually rendered.
      w: Math.max(1, Math.round(width)),
      h: Math.max(1, Math.round(height)),
      name: tShape(animated ? "graph3d.animationFileName" : "graph3d.previewFileName"),
      // An animated PNG: the page and the viewer play it, print and the SVG export read the
      // still frame it also carries.
      isAnimated: animated,
      mimeType: "image/png",
      src: dataUrl,
      fileSize: Math.max(0, Math.floor((dataUrl.split(",")[1]?.length ?? 0) * 0.75)),
    },
  };
}

/**
 * The figure layer with `picture` stored with `figure`, or, for null, without the one it has. It never takes
 * the id of another image, which another figure or an undo may go back to. The image it replaces goes unless
 * something else on the layer shows it: another figure, or an image on the page.
 */
export function putGraph3DPicture(
  snapshot: OverlaySnapshot,
  figure: OverlayGraph3DShape,
  picture: OverlayAsset | null,
): OverlaySnapshot {
  const props = { ...figure.props };
  delete props.previewAssetId;
  delete props.previewSourceHash;
  const assets = { ...snapshot.assets };
  if (picture) {
    const id = picture.id in assets ? createOverlayAssetId() : picture.id;
    assets[id] = { ...picture, id };
    props.previewAssetId = id;
    props.previewSourceHash = getGraph3DPreviewSourceHash(props.spec);
  }
  const shapes = snapshot.shapes.map((shape): OverlayShape => shape.id === figure.id ? { ...figure, props } : shape);
  return pruneUnusedOverlayAssets({ ...snapshot, shapes, assets });
}

type Size = { w: number; h: number };

/** `.overlay-graph3d-shape` has a border of 1px, and the picture is of what is inside it. */
export const GRAPH3D_BORDER_PX = 2;
/** What rounding a picture to whole pixels, or drawing one for the box with its border, can cut off. */
const UNSEEN_CUT_PX = 4;

/** Whether a picture fills the figure's box without being cut. */
function fitsBox({ w, h }: Size, picture: Size): boolean {
  const box = { w: Math.max(1, w - GRAPH3D_BORDER_PX), h: Math.max(1, h - GRAPH3D_BORDER_PX) };
  const scale = Math.max(box.w / picture.w, box.h / picture.h);
  return isUnseen(picture.w * scale, box.w) && isUnseen(picture.h * scale, box.h);
}

const isUnseen = (drawn: number, box: number) => drawn - box <= Math.max(UNSEEN_CUT_PX, box * 0.02);

/** Whether the picture has at least a pixel for each one of the figure's box. */
const isSharpEnough = (shape: OverlayGraph3DShape, picture: OverlayAsset) => picture.props.w >= shape.props.w - UNSEEN_CUT_PX;

/** Where in the figure's box a picture made for another box is whole, or null when it fills the box. */
export function placeGraph3DPicture({ w, h }: Size, picture: Size): Size & { x: number; y: number } | null {
  if (fitsBox({ w, h }, picture)) return null;
  const scale = Math.min(w / picture.w, h / picture.h);
  const size = { w: picture.w * scale, h: picture.h * scale };
  return { x: (w - size.w) / 2, y: (h - size.h) / 2, ...size };
}

/**
 * The figures of one document whose author changed them and that still wait for a picture of it, as they
 * were left. Whoever draws such a figure first answers the request: the canvas, or, once the author has
 * gone back to the text, `Graph3DPictureFinisher`. A figure that was changed again or undone is another
 * one (`isSameGraph3DFigure`), so nothing is stored with it.
 */
export type Graph3DPictureRequests = Map<OverlayShapeId, OverlayGraph3DShape>;

/** Whether a figure of `snapshot` still waits for a picture of it, as it is now. */
export function isGraph3DPictureOwed(requests: Graph3DPictureRequests, snapshot: OverlaySnapshot | undefined): boolean {
  return [...requests.values()].some((requested) => {
    const figure = snapshot && findFigure(snapshot, requested.id);
    return figure !== undefined && isSameGraph3DFigure(requested, figure);
  });
}

/**
 * Waits until no figure of `read()` waits for a picture of it any more: the canvas that draws it answers the
 * request (a moving figure takes seconds). False when `limitMs` passed first. For a save that would otherwise
 * keep the picture from before the change.
 */
export async function waitForGraph3DPictures(
  requests: Graph3DPictureRequests,
  read: () => OverlaySnapshot | undefined,
  { limitMs = 15_000, intervalMs = 100 }: { limitMs?: number; intervalMs?: number } = {},
): Promise<boolean> {
  const until = Date.now() + limitMs;
  while (isGraph3DPictureOwed(requests, read())) {
    if (Date.now() >= until) return false;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  return true;
}

/** Whether both are the same figure in the same box, wherever on the page. */
export function isSameGraph3DFigure(one: OverlayGraph3DShape, other: OverlayGraph3DShape): boolean {
  return one.id === other.id && one.props.w === other.props.w && one.props.h === other.props.h && hasSameSpec(one, other);
}

const hasSameSpec = (one: OverlayGraph3DShape, other: OverlayGraph3DShape) => (
  one.props.spec === other.props.spec
  || JSON.stringify(readGraph3DFigureSpec(one)) === JSON.stringify(readGraph3DFigureSpec(other))
);

/** Whether a picture taken of the figure on the canvas now has a use. `base` is what the canvas last took in or wrote. */
export function isGraph3DPictureWanted(
  shape: OverlayGraph3DShape,
  assets: Record<string, OverlayAsset>,
  base: OverlaySnapshot,
  requests: Graph3DPictureRequests,
): boolean {
  const picture = readGraph3DPicture(shape, assets);
  if (readGraph3DPictureState(shape, picture) === "none") return true;
  const requested = requests.get(shape.id);
  // What differs from `base` is an edit of this canvas that it has yet to write.
  return Boolean(requested && isSameGraph3DFigure(requested, shape)) || leavesWithoutPicture(findFigure(base, shape.id), shape, picture);
}

/**
 * The shapes a canvas writes over `base`, with a request for each figure that its author changed and that
 * has no picture of it yet. Every edit of the canvas is written through here and nothing else is: neither
 * an undo, nor what someone else changed, asks for a picture.
 */
export function requestGraph3DPictures(
  base: OverlaySnapshot,
  shapes: OverlayShape[],
  assets: Record<string, OverlayAsset>,
  requests: Graph3DPictureRequests,
): OverlayShape[] {
  let recorded = false;
  const next = shapes.map((shape) => {
    if (shape.type !== "graph3dShape") return shape;
    const before = findFigure(base, shape.id);
    if (!leavesWithoutPicture(before, shape, readGraph3DPicture(shape, assets))) return shape;
    const changed = before ? recordPictureAsEarlier(before, shape) : shape;
    recorded ||= changed !== shape;
    requests.set(shape.id, changed);
    return changed;
  });
  return recorded ? next : shapes;
}

/** Opening a figure to edit it gives one that moves on the page a picture that moves: AI tools can only store a still one. */
export function requestMovingGraph3DPicture(
  shape: OverlayGraph3DShape,
  assets: Record<string, OverlayAsset>,
  requests: Graph3DPictureRequests,
): void {
  const picture = readGraph3DPicture(shape, assets);
  if (graph3DHasPageAnimation(shape.props.spec) && readGraph3DPictureState(shape, picture) === "current" && !picture!.props.isAnimated) {
    requests.set(shape.id, shape);
  }
}

/** Whether the author who made `shape` of `before` left it without a picture of it. */
function leavesWithoutPicture(
  before: OverlayGraph3DShape | undefined,
  shape: OverlayGraph3DShape,
  picture: OverlayAsset | undefined,
): boolean {
  const state = readGraph3DPictureState(shape, picture);
  if (state === "none") return true;
  // Pasted with the picture of the one it is a copy of.
  if (!before) return state === "older" || state === "reshaped";
  if (isSameGraph3DFigure(before, shape)) return false;
  const stands = state === "current" || (state === "undated" && hasSameSpec(before, shape));
  return !stands || !isSharpEnough(shape, picture!);
}

/** `after` is `before` as its author changed it, still with a picture that does not tell it is of the one before. */
function recordPictureAsEarlier(before: OverlayGraph3DShape, after: OverlayGraph3DShape): OverlayGraph3DShape {
  if (after.props.previewAssetId === undefined || after.props.previewSourceHash !== undefined) return after;
  if (hasSameSpec(before, after)) return after;
  return { ...after, props: { ...after.props, previewSourceHash: BEFORE_A_CHANGE } };
}

const findFigure = ({ shapes }: OverlaySnapshot, id: OverlayShapeId): OverlayGraph3DShape | undefined => {
  const shape = shapes.find((candidate) => candidate.id === id);
  return shape?.type === "graph3dShape" ? shape : undefined;
};

export const readGraph3DPicture = ({ props }: OverlayGraph3DShape, assets: Record<string, OverlayAsset>): OverlayAsset | undefined => (
  assets[props.previewAssetId ?? ""]
);
