import { hydride } from "@/features/chemistry/structures";
import type { OverlayChemicalStructureShape } from "@/features/document";

/** Use the two Lewis templates without bringing the desktop search dictionary into viewer tests. */
export function chargedStructures(blockId: string): OverlayChemicalStructureShape[] {
  return [
    { id: "ammoniumDots", spec: hydride("N", 4, true, 1) },
    { id: "hydroxideDots", spec: hydride("O", 1, true, -1) },
  ].map(({ id, spec }, index) => ({
    id, type: "chemicalStructureShape", x: 0, y: 0,
    anchor: { type: "block", blockId, dx: 40 + index * 200, dy: 300 },
    props: { spec, w: spec.width, h: spec.height },
  }));
}
