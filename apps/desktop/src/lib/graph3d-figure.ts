import type { Graph3DSpec, OverlayGraph3DShape } from "@/features/document";
import { followIdReferences } from "@/features/document/model/id-references";
import { getGraph3DPreviewSourceHash } from "@/features/drawing";

/**
 * What the figure is drawn from. A shared document puts the figure's id before those of its parts
 * (`separateInsertedIds`), maybe after a picture was taken, which changes nothing that is drawn: here the
 * ids of the parts, and what refers to them, are without it. Nothing else is read that way, as an
 * expression or a name may begin like such an id.
 */
export function readGraph3DFigureSpec({ id, props }: OverlayGraph3DShape): Graph3DSpec {
  const partIds = new Set<string>();
  const written = JSON.stringify(props.spec, (key, value) => {
    if (key === "id") partIds.add(value);
    return value;
  });
  const prefix = `${id}_`;
  const earlierIds = new Map([...partIds].flatMap((partId) => {
    const earlierId = partId.startsWith(prefix) ? partId.slice(prefix.length) : partId;
    return partIds.has(earlierId) ? [] : [[partId, earlierId]];
  }));
  if (earlierIds.size === 0) return props.spec;
  const readId = (partId: string) => earlierIds.get(partId) ?? partId;
  return followIdReferences(JSON.parse(written, (key, value) => key === "id" ? readId(value) : value) as Graph3DSpec, readId);
}

/** Whether the picture stored with the figure says that it was taken of the figure as it is. */
export function isGraph3DPreviewOfFigure(figure: OverlayGraph3DShape): boolean {
  const { spec, previewSourceHash } = figure.props;
  return previewSourceHash === getGraph3DPreviewSourceHash(spec)
    || previewSourceHash === getGraph3DPreviewSourceHash(readGraph3DFigureSpec(figure));
}
