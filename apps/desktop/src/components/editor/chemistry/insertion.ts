import type { ChemicalStructureSpec, OverlayChemicalStructureShape } from "@/features/document";
import { createOverlayClipboardPayload } from "@/lib/editor-clipboard";
import { createOverlayShapeId } from "../overlay-canvas/ids";

// Read support must ship first. Only the CI preview build opts in.
export function chemicalInsertionEnabled() {
  return process.env.NEXT_PUBLIC_SIGMA_CHEMISTRY_PREVIEW === "1";
}

export function chemicalPayload(spec: ChemicalStructureSpec) {
  const shape: OverlayChemicalStructureShape = {
    id: createOverlayShapeId(), type: "chemicalStructureShape", x: 80, y: 80,
    props: { w: spec.width, h: spec.height, spec: structuredClone(spec) },
  };
  return createOverlayClipboardPayload([shape], {});
}
