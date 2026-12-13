import type { OverlayAsset, OverlayGraph3DShape, OverlaySnapshot, SigmaDocument } from "@/features/document";
import { getGraph3DPreviewSourceHash } from "@/features/drawing";

import { isSameGraph3DFigure, readGraph3DPicture, readGraph3DPictureState } from "../overlay-canvas/graph3d-picture";

/**
 * `document` with `picture` stored with `figure`, or, for null, without the outdated picture it has. The
 * same document when it no longer has the figure as it was drawn: changed again, undone or deleted.
 */
export function storeGraph3DPicture(
  document: SigmaDocument,
  figure: OverlayGraph3DShape,
  picture: OverlayAsset | null,
): SigmaDocument {
  return mapFigures(document, (shape, stored) => {
    if (!isSameGraph3DFigure(shape, figure)) return undefined;
    if (picture) return picture;
    const state = readGraph3DPictureState(shape, stored);
    return state === "older" || state === "reshaped" ? null : undefined;
  });
}

/**
 * A picture belongs to the change that asked for it, but comes later, when the undo history may hold states
 * in between. Returns what puts the pictures that `after` has over `before` in those as well, so that
 * undoing something else does not bring back an outdated one, or null when `after` has no such picture.
 */
export function followGraph3DPictures(
  before: SigmaDocument,
  after: SigmaDocument,
): ((state: SigmaDocument) => SigmaDocument) | null {
  const taken: { figure: OverlayGraph3DShape; replaced: string | undefined; picture: OverlayAsset | null }[] = [];
  const figures = new Map(listFigures(after).map((item) => [item.shape.id, item]));
  for (const { shape, picture } of listFigures(before)) {
    const now = figures.get(shape.id);
    if (!now || now.picture?.props.src === picture?.props.src || !isSameGraph3DFigure(now.shape, shape)) continue;
    taken.push({ figure: shape, replaced: picture?.props.src, picture: now.picture ?? null });
  }
  if (taken.length === 0) return null;
  return (state) => mapFigures(state, (shape, stored) => (
    taken.find(({ figure, replaced }) => isSameGraph3DFigure(shape, figure) && stored?.props.src === replaced)?.picture
  ));
}

const REGIONS = ["body", "header", "footer"] as const;

function readSnapshot({ pageLayout }: SigmaDocument, region: (typeof REGIONS)[number]): OverlaySnapshot | undefined {
  return (region === "body" ? pageLayout?.overlay : pageLayout?.[region]?.overlay)?.overlaySnapshot;
}

function listFigures(document: SigmaDocument): { shape: OverlayGraph3DShape; picture: OverlayAsset | undefined }[] {
  return REGIONS.flatMap((region) => {
    const snapshot = readSnapshot(document, region);
    return (snapshot?.shapes ?? []).flatMap((shape) => (
      shape.type === "graph3dShape" ? [{ shape, picture: readGraph3DPicture(shape, snapshot!.assets) }] : []
    ));
  });
}

/** Stores with each 3D figure the picture that `choose` returns: null for none, undefined to leave it as it is. */
function mapFigures(
  document: SigmaDocument,
  choose: (shape: OverlayGraph3DShape, stored: OverlayAsset | undefined) => OverlayAsset | null | undefined,
): SigmaDocument {
  let next = document;
  for (const region of REGIONS) {
    const snapshot = readSnapshot(document, region);
    if (!snapshot) continue;
    const assets = { ...snapshot.assets };
    let changed = false;
    const shapes = snapshot.shapes.map((shape) => {
      if (shape.type !== "graph3dShape") return shape;
      const picture = choose(shape, readGraph3DPicture(shape, snapshot.assets));
      if (picture === undefined) return shape;
      changed = true;
      const props = { ...shape.props };
      if (props.previewAssetId) delete assets[props.previewAssetId];
      delete props.previewAssetId;
      delete props.previewSourceHash;
      if (!picture) return { ...shape, props };
      assets[picture.id] = picture;
      return { ...shape, props: { ...props, previewAssetId: picture.id, previewSourceHash: getGraph3DPreviewSourceHash(props.spec) } };
    });
    if (!changed) continue;
    const layout = next.pageLayout!;
    const overlay = { ...(region === "body" ? layout.overlay : layout[region]!.overlay), overlaySnapshot: { ...snapshot, shapes, assets } };
    next = {
      ...next,
      pageLayout: region === "body" ? { ...layout, overlay } : { ...layout, [region]: { ...layout[region]!, overlay } },
    };
  }
  return next;
}
