import type { ChemicalStructureSpec, OverlayChemicalStructureShape } from "@/features/document";
import { createOverlayClipboardPayload } from "@/lib/editor-clipboard";
import { createOverlayShapeId } from "../overlay-canvas/ids";

export function chemicalPayload(spec: ChemicalStructureSpec) {
  const shape: OverlayChemicalStructureShape = {
    id: createOverlayShapeId(), type: "chemicalStructureShape", x: 80, y: 80,
    props: { w: spec.width, h: spec.height, spec: structuredClone(spec) },
  };
  return createOverlayClipboardPayload([shape], {});
}

/** The figure with another structure. Its box stays: the structure is drawn into it. */
export const withStructure = (shape: OverlayChemicalStructureShape, spec: ChemicalStructureSpec): OverlayChemicalStructureShape =>
  ({ ...shape, props: { ...shape.props, spec } });
