import type { ChemicalNode, ChemicalStructureSpec } from "@/features/document";

// Condensed structural formulae are not reversible strings. Each pair names
// the same group with its attachment on the left and right respectively.
const groups = new Map([
  ["OH", "HO"], ["NH2", "H2N"], ["COOH", "HOOC"], ["CH2OH", "HOCH2"],
  ["CH3", "H3C"], ["SH", "HS"], ["CHO", "OHC"], ["CN", "NC"],
]);
const forward = new Map(Array.from(groups, ([label, reversed]) => [reversed, label]));

export function forwardGroup(label: string) {
  return forward.get(label) ?? label;
}

export function swapGroupOrder(node: ChemicalNode): ChemicalNode | undefined {
  const reversed = groups.get(node.label);
  if (reversed) return { ...node, label: reversed, attachment: "last", manualLabelOrder: true };
  const normal = forward.get(node.label);
  if (!normal) return undefined;
  return { ...node, label: normal, attachment: "first", manualLabelOrder: true };
}

type Point = Pick<ChemicalNode, "x" | "y">;

export function orientedGroup(label: string, parent: Point, end: Point): Pick<ChemicalNode, "label" | "attachment"> {
  const normal = forwardGroup(label);
  if (normal === "CH3") return label === "H3C" ? { label, attachment: "last" } : { label };
  const reversed = groups.get(normal);
  // At 60 degrees and steeper, keep the normal spelling. Allow for roundoff
  // from regular polygons and quarter turns at the exact boundary.
  if (reversed && Math.sqrt(3) * (parent.x - end.x) > Math.abs(parent.y - end.y) + 1e-6) {
    return { label: reversed, attachment: "last" };
  }
  return { label: normal };
}

export function orientGroups(spec: ChemicalStructureSpec): ChemicalStructureSpec {
  const byKey = new Map(spec.nodes.map(n => [n.key, n]));
  const parents = new Map<string, ChemicalNode | undefined>();
  for (const { from, to } of spec.bonds) {
    parents.set(from, parents.has(from) ? undefined : byKey.get(to));
    parents.set(to, parents.has(to) ? undefined : byKey.get(from));
  }
  return { ...spec, nodes: spec.nodes.map(n => {
    const parent = parents.get(n.key);
    if (!parent || n.manualLabelOrder || forwardGroup(n.label) === "CH3" || !groups.has(forwardGroup(n.label))) return n;
    const group = orientedGroup(n.label, parent, n);
    if (n.label === group.label && n.attachment === group.attachment) return n;
    const next = { ...n, ...group };
    if (!group.attachment) delete next.attachment;
    return next;
  }) };
}
