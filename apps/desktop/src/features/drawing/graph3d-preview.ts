import type { Graph3DSpec, OverlayGraph3DShape } from "@/features/document";

/** Stable-enough derived-preview key; canonical data remains the Graph3DSpec. */
export function getGraph3DPreviewSourceHash(spec: Graph3DSpec): string {
  const source = JSON.stringify(spec);
  let hash = 0x811c9dc5;
  for (let index = 0; index < source.length; index += 1) {
    hash ^= source.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  // v2 stores only the WebGL scene. TeX labels stay as a live DOM overlay in every view.
  return `v2:fnv1a32:${(hash >>> 0).toString(16).padStart(8, "0")}`;
}

/** Recorded for a picture that did not say which figure it shows, once its figure is changed. No figure has this hash. */
const BEFORE_A_CHANGE = "before-change";
/** Recorded for a picture whose figure is as it was, in a box of other proportions. No figure has this hash. */
export const GRAPH3D_PICTURE_BEFORE_RESHAPE = "before-reshape";

/**
 * `after` is the figure `before` as it was changed, still with the picture stored with it, which is recorded
 * as made before the change wherever the hash it has does not tell.
 */
export function recordGraph3DPictureAsEarlier(before: OverlayGraph3DShape, after: OverlayGraph3DShape): OverlayGraph3DShape {
  if (after.props.previewAssetId === undefined) return after;
  const { previewSourceHash: pictured, spec, w, h } = before.props;
  const hash = getGraph3DPreviewSourceHash(spec);
  const says = (previewSourceHash: string): OverlayGraph3DShape => ({ ...after, props: { ...after.props, previewSourceHash } });
  if (hash !== getGraph3DPreviewSourceHash(after.props.spec)) {
    return pictured === undefined || pictured === GRAPH3D_PICTURE_BEFORE_RESHAPE ? says(BEFORE_A_CHANGE) : after;
  }
  const reshaped = Math.abs((after.props.w / after.props.h) / (w / h) - 1) > 0.001;
  return reshaped && (pictured === undefined || pictured === hash) ? says(GRAPH3D_PICTURE_BEFORE_RESHAPE) : after;
}
