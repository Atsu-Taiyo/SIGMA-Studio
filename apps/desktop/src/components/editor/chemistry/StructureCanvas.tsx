import type { KeyboardEvent } from "react";
import type { ChemicalNode, ChemicalStructureSpec } from "@/features/document";
import { atomLabel, chemicalStructureLayout, electronPosition } from "@/features/rendering/adapters";
import { ChemicalStructureView } from "@/features/rendering/adapters/react";
import { useT } from "@/lib/i18n/react";
import { additionPoint, type ElectronSide } from "./structure-edits";
import styles from "./StructureEditor.module.css";

interface Props {
  spec: ChemicalStructureSpec;
  atom?: ChemicalNode;
  selected: string | null;
  extending: boolean;
  onSelect: (atom: ChemicalNode) => void;
  onBond: (key: string) => void;
  onDots: (side: ElectronSide) => void;
}

function target(label: string, activate: () => void) {
  return {
    role: "button", tabIndex: 0, "aria-label": label, onClick: activate,
    onKeyDown(event: KeyboardEvent<SVGElement>) {
      if (event.key === " " || event.key === "Enter") {
        event.preventDefault();
        activate();
      }
    },
  };
}

export function StructureCanvas({ spec, atom, selected, extending, onSelect, onBond, onDots }: Props) {
  const t = useT("chrome");
  const [x, y, width, height] = chemicalStructureLayout(spec).viewBox.split(" ").map(Number);
  const byKey = new Map(spec.nodes.map(n => [n.key, n]));
  const end = atom && extending ? additionPoint(spec, atom) : null;
  // Leave room for the guide without moving the atom under the pointer when selected.
  const padX = 56;
  const padY = 56;
  const box = atom && atomLabel(atom).box;
  const dotTargets = [
    ["top", t("chemistryEditor.top")],
    ["right", t("chemistryEditor.right")],
    ["bottom", t("chemistryEditor.bottom")],
    ["left", t("chemistryEditor.left")],
  ] as const;
  return (
    <svg className={styles.canvas} viewBox={[x - padX, y - padY, width + padX * 2, height + padY * 2].join(" ")}>
      <g transform={`translate(${x} ${y})`} pointerEvents="none" aria-hidden="true">
        <ChemicalStructureView spec={spec} width={width} height={height} />
      </g>
      {atom && end && (
        <g className={styles.guide} pointerEvents="none" aria-hidden="true">
          <line x1={atom.x} y1={atom.y} x2={end.x} y2={end.y} strokeDasharray="1 5" />
          <circle cx={end.x} cy={end.y} r={3} />
        </g>
      )}
      {spec.bonds.map((bond, index) => {
        const a = byKey.get(bond.from)!;
        const b = byKey.get(bond.to)!;
        return (
          <rect key={bond.key} className={styles.bond} aria-pressed={selected === bond.key}
            transform={`translate(${a.x} ${a.y}) rotate(${Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI})`}
            y={-8} width={Math.hypot(b.x - a.x, b.y - a.y)} height={16} rx={5}
            {...target(t("chemistryEditor.bond", { index: index + 1, order: bond.order }), () => onBond(bond.key))} />
        );
      })}
      {spec.nodes.map((node, index) => {
        const { box } = atomLabel(node);
        const label = node.label ? t("chemistryEditor.atom", { index: index + 1, label: node.label })
          : t("chemistryEditor.vertex", { index: index + 1 });
        return (
          <rect key={node.key} className={styles.atom} aria-pressed={selected === node.key}
            x={node.label ? box.left - 2 : node.x - 9} y={box.top - 2}
            width={node.label ? box.right - box.left + 4 : 18} height={box.bottom - box.top + 4} rx={6}
            {...target(label, () => onSelect(node))} />
        );
      })}
      {atom && box && dotTargets.map(([side, label]) => {
        const { x, y } = electronPosition(atom, box, side);
        return (
          <circle key={side} className={styles.dot} cx={x} cy={y} r={atom.label ? 6 : 4}
            {...target(label, () => onDots(side))} />
        );
      })}
    </svg>
  );
}
