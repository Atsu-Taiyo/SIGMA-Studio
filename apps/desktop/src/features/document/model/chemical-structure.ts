/**
 * One diagram, including disconnected molecules in a reaction. All coordinates
 * are CSS px in the unscaled width × height box, origin at its top left, +x
 * right and +y down. Resizing changes only the outer shape's w/h.
 *
 * Keys are unique across parts of this shape only. Address a part by (shape.id,
 * key), never by a nested document id. Copying a diagram preserves its keys.
 * Add optional fields within v1. Readers preserve fields they do not yet use.
 */
export interface ChemicalStructureSpec {
  version: 1;
  width: number;
  height: number;
  nodes: ChemicalNode[];
  bonds: ChemicalBond[];
  brackets?: ChemicalBracket[];
  arrows?: ChemicalReactionArrow[];
  pluses?: ChemicalPosition[];
}

export interface ChemicalPosition {
  key: string;
  x: number;
  y: number;
}

export interface ChemicalNode extends ChemicalPosition {
  /** Plain display order (CH3, H3C, COOH). Digits are subscripts. Empty for a skeletal vertex or open bond end. */
  label: string;
  /** Element centred on (x, y). Defaults to the first element, e.g. O in OH. */
  attachment?: "first" | "last";
  /** Keep the spelling chosen in the context menu when the molecule moves. */
  manualLabelOrder?: true;
  /** Signed ionic charge, e.g. 2 for 2+, -1 for −. Absent when neutral. */
  charge?: number;
  /** Dots on this node only. A shared pair is specified once, on one side of one atom. */
  electrons?: Partial<Record<"top" | "right" | "bottom" | "left", 0 | 1 | 2>>;
}

export interface ChemicalBond {
  key: string;
  from: string;
  to: string;
  order: 1 | 2 | 3;
  /** Single bonds only. The narrow end of a wedge is at `from`. */
  style?: "wedge" | "hashed" | "bold";
  /** For a ring, inset the second stroke looking from `from` to `to`. */
  inset?: "left" | "right";
}

/** Top-left corner and size of the brackets. Bonds can cross them. */
export type ChemicalBracket = ChemicalPosition & {
  width: number;
  height: number;
} & ({ kind: "ion"; charge: number } | { kind: "polymer"; repeat: "n" });

/** Horizontal arrow from (x,y) to (endX,y), with optional plain-text conditions. */
export interface ChemicalReactionArrow extends ChemicalPosition {
  endX: number;
  kind: "forward" | "equilibrium";
  above?: string;
  below?: string;
}
