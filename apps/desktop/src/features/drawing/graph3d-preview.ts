import type { Graph3DSpec, OverlayGraph3DShape } from "@/features/document";

/** Stable-enough derived-preview key; canonical data remains the Graph3DSpec. */
export function getGraph3DPreviewSourceHash(spec: Graph3DSpec): string {
  return hashSource(JSON.stringify(spec));
}

/**
 * What the figure is drawn from. A shared document puts the figure's id before those of its parts
 * (`separateInsertedIds`), maybe after a picture was taken, which changes nothing that is drawn.
 */
export function describeGraph3DFigure({ id, props }: OverlayGraph3DShape): string {
  return JSON.stringify(props.spec).replaceAll(`"${id}_`, '"');
}

/** Whether the picture stored with the figure says that it was taken of the figure as it is. */
export function isGraph3DPreviewOfFigure(figure: OverlayGraph3DShape): boolean {
  const { spec, previewSourceHash } = figure.props;
  return previewSourceHash === getGraph3DPreviewSourceHash(spec) || previewSourceHash === hashSource(describeGraph3DFigure(figure));
}

function hashSource(source: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < source.length; index += 1) {
    hash ^= source.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  // v2 stores only the WebGL scene. TeX labels stay as a live DOM overlay in every view.
  return `v2:fnv1a32:${(hash >>> 0).toString(16).padStart(8, "0")}`;
}
