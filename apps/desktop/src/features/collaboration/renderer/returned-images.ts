import type { OverlaySnapshot, SigmaDocument } from "@/features/document";

import { LOCAL_ORIGIN, type SharedDocument } from "../model/shared-document";
import type { ObjectValue } from "../model/value";
import { listLayers } from "./changed-figures";

/**
 * Puts back the images that a shape of `document`, which `shared` holds, shows and that were deleted. An image is
 * deleted with the last shape that shows it. A step that is taken back, or done again, can return another shape to it,
 * and has nothing of that deletion: it was in a step of its own, or another device's.
 */
export function putBackImages(shared: SharedDocument, document: SigmaDocument): void {
  // A shared document marks what is deleted in the one, and keeps its content in the other.
  const deleted = shared.doc.getMap<boolean>("deleted");
  const entities = shared.doc.getMap<{ toJSON(): unknown }>("entities");
  const listMissing = ({ shapes, assets }: OverlaySnapshot) => shapes.flatMap(({ props }) => {
    const id = "assetId" in props ? props.assetId : "previewAssetId" in props ? props.previewAssetId : undefined;
    return id !== undefined && !(id in assets) && deleted.get(id) && entities.has(id) ? [id] : [];
  });
  if (listLayers(document).every((layer) => listMissing(layer).length === 0)) return;
  const after = JSON.parse(JSON.stringify(document)) as SigmaDocument;
  const ids = listLayers(after).flatMap((layer) => {
    const missing = listMissing(layer);
    Object.assign(layer.assets, Object.fromEntries(missing.map((id) => [id, entities.get(id)!.toJSON()])));
    return missing;
  });
  shared.doc.transact(() => {
    ids.forEach((id) => deleted.delete(id));
    shared.change(JSON.parse(JSON.stringify(document)) as ObjectValue, after as unknown as ObjectValue);
  }, LOCAL_ORIGIN);
}
