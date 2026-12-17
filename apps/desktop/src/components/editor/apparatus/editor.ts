import type { ApparatusPart, ApparatusSpec, OverlayApparatusShape, SigmaDocument } from "@/features/document";
import { isApparatusSpec } from "@/features/document/apparatus-validation";
import { createOverlayClipboardPayload } from "@/lib/editor-clipboard";
import { isShapeLockedInTree } from "../overlay-canvas/grouping";
import { createOverlayShapeId } from "../overlay-canvas/ids";

export const OPEN_APPARATUS_EVENT = "sigma-studio:open-apparatus";

export function apparatusPayload(spec: ApparatusSpec) {
  const scale = Math.min(1, 440 / spec.width, 440 / spec.height);
  const shape: OverlayApparatusShape = {
    id: createOverlayShapeId(), type: "apparatusShape", x: 80, y: 80,
    props: { w: spec.width * scale, h: spec.height * scale, spec: structuredClone(spec) },
  };
  return createOverlayClipboardPayload([shape], {});
}

export function editedApparatus(doc: SigmaDocument, original: OverlayApparatusShape, spec: ApparatusSpec): SigmaDocument {
  const layout = doc.pageLayout, overlay = layout?.overlay, snapshot = overlay?.overlaySnapshot;
  if (!snapshot || !layout || !overlay || !isApparatusSpec(spec)) return doc;
  const shape = snapshot.shapes.find(item => item.id === original.id);
  if (shape?.type !== "apparatusShape" || isShapeLockedInTree(snapshot.shapes, shape) ||
      JSON.stringify(shape.props.spec) !== JSON.stringify(original.props.spec)) return doc;
  const shapes = snapshot.shapes.map(item => item === shape ? { ...shape, props: { ...shape.props, spec } } : item);
  return { ...doc, pageLayout: { ...layout, overlay: { ...overlay, overlaySnapshot: { ...snapshot, shapes } } } };
}

export function changePart(spec: ApparatusSpec, key: string, patch: Partial<ApparatusPart>): ApparatusSpec {
  const parts = spec.parts.map(p => p.key === key ? { ...p, ...patch } : p);
  const connections = patch.clamp === undefined && patch.reverse === undefined ? spec.connections : spec.connections.map(c => {
    const p = parts.find(item => item.key === key);
    if (!p || p.kind !== "stand" || c.kind !== "clamp") return c;
    const at = { part: key, u: p.reverse ? 0 : 1, v: (p.clamp ?? 35) / 100 };
    return { ...c, from: c.from.part === key ? at : c.from, to: c.to.part === key ? at : c.to };
  });
  return { ...spec, parts, connections };
}

export function removeItem(spec: ApparatusSpec, key: string): ApparatusSpec {
  return { ...spec, parts: spec.parts.filter(p => p.key !== key),
    connections: spec.connections.filter(c => c.key !== key && c.from.part !== key && c.to.part !== key) };
}
