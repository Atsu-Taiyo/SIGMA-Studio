import type { OverlayShape } from "@/features/document";

/** An apparatus label is a regular text box with one editable mhchem expression. */
export function chemicalFormula(shape: OverlayShape) {
  if (shape.type !== "text" || shape.props.blocks.length !== 1) return;
  const [block] = shape.props.blocks;
  if (block.type !== "paragraph" || block.children.length !== 1) return;
  const [child] = block.children;
  if (child.type === "mathInline" && /\\ce\s*\{/.test(child.tex)) return child;
}
