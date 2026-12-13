import type { OverlayGraph3DShape, OverlaySnapshot, SigmaDocument } from "@/features/document";

/** The ids of the 3D figures that `after` has drawn otherwise than `before`, or with another picture, wherever on the page. */
export function listChangedFigures(before: SigmaDocument, after: SigmaDocument): string[] {
  const earlier = new Map(listFigures(before).map((figure) => [figure.id, figure]));
  return listFigures(after).flatMap(({ id, props, picture }) => {
    const was = earlier.get(id);
    const isSame = was && was.picture === picture && (was.props === props || JSON.stringify(was.props) === JSON.stringify(props));
    return isSame ? [] : [id];
  });
}

function listFigures(document: SigmaDocument): (Pick<OverlayGraph3DShape, "id" | "props"> & { picture: string | undefined })[] {
  return listLayers(document).flatMap(({ shapes, assets }) => (
    shapes.flatMap((shape) => (
      shape.type === "graph3dShape" ? [{ id: shape.id, props: shape.props, picture: assets[shape.props.previewAssetId ?? ""]?.props.src }] : []
    ))
  ));
}

/** The figure layers of the page, its header and its footer. */
export function listLayers({ pageLayout }: SigmaDocument): OverlaySnapshot[] {
  return [pageLayout?.overlay, pageLayout?.header?.overlay, pageLayout?.footer?.overlay].flatMap((overlay) => overlay?.overlaySnapshot ?? []);
}
