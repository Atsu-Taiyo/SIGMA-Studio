import type { OverlayShape } from "@/features/document";
import type { MeasuredBlock } from "@/features/drawing";
import type { BuiltFlowModel, FlowRenderPlan } from "@/features/rendering/core";

import { withDrawnLines } from "./layout-snapshot";
import { composeFlowMeasurement, type FlowMeasurement } from "./incremental-layout";

/** 描いた行に付いていく図形 (anchor.follow が "text")。版では決めない。 */
export function drawnLineTargets(shapes: readonly OverlayShape[]): Set<string> {
  return new Set(shapes.flatMap((shape) => shape.anchor?.type === "block" && shape.anchor.follow === "text" ? [shape.id] : []));
}

/** Lines of a paragraph that continues on the next page hang their figures where they are drawn. */
export function placeSplitLines(
  measurement: FlowMeasurement,
  plan: Pick<FlowRenderPlan, "fragmentSources" | "fragmentReplicas">,
): FlowMeasurement {
  const moved = withDrawnLines(measurement.rects, {
    boxFragmentSourceLayouts: plan.fragmentSources, boxBlockFragmentLayouts: plan.fragmentReplicas,
  });
  if (!moved.size) return measurement;
  return {
    ...measurement,
    rects: new Map([...measurement.rects].map(([id, block]) => [id, moved.get(id) ?? block])),
    anchorable: measurement.anchorable.map((block) => moved.get(block.id) ?? block),
  };
}

/**
 * measureFlowBlocks reads the DOM with the *previous* displacements. The body
 * will already use the new ones in this commit. Publish its anchors at those
 * positions too, not a frame later when the DOM is measured again (#857).
 *
 * Probe node rectangles have the applied displacements stripped off. Add the
 * new model offsets, not the display offsets (which also include page spread).
 * Do not put these projected values into the incremental DOM/line caches.
 */
export function placeBlockAnchors(
  measurement: FlowMeasurement,
  built: Pick<BuiltFlowModel, "units">,
  plan: Pick<FlowRenderPlan, "unitDisplacements" | "nodeDisplacements">,
  shapes: readonly Pick<OverlayShape, "anchor" | "hidden">[],
): FlowMeasurement {
  const targets = new Set<string>();
  for (const shape of shapes) {
    if (!shape.hidden && shape.anchor?.type === "block") targets.add(shape.anchor.blockId);
  }
  if (!targets.size) return measurement;

  const moved = new Map<string, MeasuredBlock>();
  for (const unit of built.units) {
    const base = plan.unitDisplacements[unit.id];
    for (const node of unit.nodes) {
      if (!targets.delete(node.id)) continue;
      const block = measurement.rects.get(node.id);
      const offset = plan.nodeDisplacements[node.id];
      if (!block || block.undrawn || !base || !offset) continue;
      const top = node.top + base.dy + offset.dy;
      const left = node.left + base.dx + offset.dx;
      const dx = left - (block.left ?? left);
      const dy = top - block.top;
      if (Math.abs(dx) < 0.05 && Math.abs(dy) < 0.05) continue;
      moved.set(node.id, {
        ...block, top, left,
        lines: block.lines?.map((line) => ({
          ...line, top: line.top + dy,
          ...(line.left !== undefined && { left: line.left + dx }),
        })),
      });
    }
    if (!targets.size) break;
  }

  // No second DOM pass; only rebuild the sorted views when an actual target
  // changed columns/pages. The raw measurement is still the reuse baseline.
  if (!moved.size) return measurement;
  return composeFlowMeasurement(measurement.segments.map((segment) => ({
    ...segment,
    entries: segment.entries.map((entry) => {
      const block = moved.get(entry.block.id);
      return block ? { ...entry, block } : entry;
    }),
  })));
}
