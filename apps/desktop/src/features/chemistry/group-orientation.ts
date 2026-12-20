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

export function orientedGroup(label: string, parent: { x: number }, end: { x: number }): Pick<ChemicalNode, "label" | "attachment"> {
  const normal = forwardGroup(label);
  const reversed = groups.get(normal);
  // Regular polygons and quarter turns can leave a subpixel horizontal offset.
  if (reversed && parent.x - end.x > 1e-6) return { label: reversed, attachment: "last" };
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
    if (!parent || !groups.has(forwardGroup(n.label))) return n;
    const group = orientedGroup(n.label, parent, n);
    if (n.label === group.label && n.attachment === group.attachment) return n;
    const next = { ...n, ...group };
    if (!group.attachment) delete next.attachment;
    return next;
  }) };
}
