import { useState, type PointerEvent, type KeyboardEvent } from "react";
import { TEX_BODY_FONT_FAMILY, type ChemicalNode, type ChemicalStructureSpec } from "@/features/document";
import { atomLabel, chemicalStructureLayout, electronPosition } from "@/features/rendering/adapters";
import { ChemicalStructureView } from "@/features/rendering/adapters/react";
import { useT } from "@/lib/i18n/react";
import { orientedGroup } from "@/features/chemistry/group-orientation";
import { endpoint, nearSegment, paint, type Pen, type Point } from "./structure-tools";
import { additionPoint, enclosingIon, type ElectronSide } from "./structure-edits";
import { useTouchCanvas } from "./use-touch-canvas";
import styles from "./StructureEditor.module.css";

/** So far from its middle a finger takes a small mark, where nothing else is as near. */
const MARK_REACH = 16, DOT_REACH = 10;

interface Props {
  touch: boolean;
  spec: ChemicalStructureSpec;
  atom?: ChemicalNode;
  selected: string | null;
  extending: boolean;
  keys: string[];
  zoom: number;
  moving: boolean;
  pen: Pen;
  group: string;
  electrons: boolean;
  onDraw: (node: ChemicalNode, point: Point, target?: string) => void;
  onMove: (node: ChemicalNode, delta: Point) => void;
  menu: (key: string, point: Point) => void;
  onSelect: (atom: ChemicalNode) => void;
  onCharge: (node: ChemicalNode) => void;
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

export function StructureCanvas({ touch, spec, atom, selected, keys, moving, pen, group, electrons, zoom, menu, onDraw, onMove, extending, onSelect, onCharge, onBond, onDots }: Props) {
  const t = useT("chrome");
  const layout = chemicalStructureLayout(spec);
  const [x, y, width, height] = layout.viewBox.split(" ").map(Number);
  const byKey = new Map(spec.nodes.map(n => [n.key, n]));
  const suggested = atom && extending && !moving ? additionPoint(spec, atom) : null;
  const [drag, setDrag] = useState<{ node: ChemicalNode; origin: Point; end?: Point }>();
  const [hover, setHover] = useState<Point>();
  const source = drag?.node ?? atom;
  const end = drag?.end ?? hover ?? (group ? suggested : undefined);
  const existing = end && "key" in end ? byKey.get(String(end.key)) : undefined;
  const tip = source && end && !existing ? { ...end, ...orientedGroup(group || "C", source, end), key: "end" } : undefined;
  const targetNode = existing ?? tip;
  const preview = source && targetNode && !moving && extending && chemicalStructureLayout({
    version: 1, width, height,
    nodes: [{ ...source, key: "start" }, { ...targetNode, key: "end" }],
    bonds: [paint({ key: "preview", from: "start", to: "end", order: 1 }, pen)],
  });
  const [skip, setSkip] = useState(false);
  const surface = useTouchCanvas(touch);
  function point(e: PointerEvent<SVGRectElement>) {
    return new DOMPoint(e.clientX, e.clientY).matrixTransform(e.currentTarget.ownerSVGElement!.getScreenCTM()!.inverse());
  }
  function destination(e: PointerEvent<SVGRectElement>, node: ChemicalNode, origin: Point) {
    const p = point(e);
    const target = spec.nodes.find(n => {
      if (n === node) return false;
      const { box } = atomLabel(n);
      return Math.hypot(n.x - p.x, n.y - p.y) < 18 ||
        (p.x >= box.left && p.x <= box.right && p.y >= box.top && p.y <= box.bottom);
    });
    return moving ? { x: node.x + p.x - origin.x, y: node.y + p.y - origin.y }
      : target ?? endpoint(node, p, e.altKey);
  }
  const context = (key: string) => (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    menu(key, { x: e.clientX, y: e.clientY });
  };
  // Leave room for the guide without moving the atom under the pointer when selected.
  const padX = 80;
  const padY = 80;
  const box = atom && atomLabel(atom).box;
  const dotTargets = [
    ["top", t("chemistryEditor.top")],
    ["right", t("chemistryEditor.right")],
    ["bottom", t("chemistryEditor.bottom")],
    ["left", t("chemistryEditor.left")],
  ] as const;
  return (
    <svg ref={surface} className={styles.canvas} style={{ width: zoom + "%", height: zoom + "%" }} viewBox={[x - padX, y - padY, width + padX * 2, height + padY * 2].join(" ")}>
      <g transform={`translate(${x} ${y})`} pointerEvents="none" aria-hidden="true">
        <ChemicalStructureView spec={spec} width={width} height={height} />
      </g>
      {atom && suggested && !drag && !preview && (
        <g className={styles.guide} pointerEvents="none" aria-hidden="true">
          <line x1={atom.x + (suggested.x - atom.x) * 0.45} y1={atom.y + (suggested.y - atom.y) * 0.45} x2={suggested.x} y2={suggested.y} strokeDasharray="1 5" />
          <circle cx={suggested.x} cy={suggested.y} r={1} />
        </g>
      )}
      {preview && <g fontFamily={TEX_BODY_FONT_FAMILY} fontWeight="normal" pointerEvents="none" aria-hidden="true" opacity={0.5} fill="currentColor">
        {preview.lines.map((line, i) => <line key={i} stroke="currentColor" strokeWidth={1.6} {...line} />)}
        {preview.wedges.map(points => <polygon key={points} points={points} />)}
        {tip && atomLabel(tip).labels.map(({ x, y, size, text, width }, i) => <text key={i} x={x} y={y} fontSize={size}
          textLength={width} lengthAdjust="spacingAndGlyphs">{text}</text>)}
      </g>}
      {drag?.end && moving && (
        <g className={styles.guide} pointerEvents="none" aria-hidden="true">
          <line x1={drag.node.x} y1={drag.node.y} x2={drag.end.x} y2={drag.end.y} strokeDasharray="1 5" />
          <circle cx={drag.end.x} cy={drag.end.y} r={3} />
        </g>
      )}
      {spec.bonds.map((bond, index) => {
        const a = byKey.get(bond.from)!;
        const b = byKey.get(bond.to)!;
        const hit = layout.bondTargets.get(bond.key);
        return (
          <rect onContextMenu={context(bond.key)} key={bond.key} className={styles.bond} aria-pressed={selected === bond.key}
            transform={`translate(${a.x} ${a.y}) rotate(${Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI})`}
            x={hit?.start} y={-8} width={hit?.width ?? Math.hypot(b.x - a.x, b.y - a.y)} height={16} rx={5}
            {...target(t("chemistryEditor.bond", { index: index + 1, order: bond.order }), () => onBond(bond.key))} />
        );
      })}
      {spec.nodes.map((node, index) => {
        const { box } = atomLabel(node);
        const label = node.label ? t("chemistryEditor.atom", { index: index + 1, label: node.label })
          : t("chemistryEditor.vertex", { index: index + 1 });
        return (
          <rect key={node.key} className={styles.atom} aria-pressed={keys.includes(node.key)}
            onContextMenu={context(node.key)}
            onPointerDown={e => {
              if (e.button !== 0) return;
              setSkip(false);
              e.currentTarget.setPointerCapture(e.pointerId);
              setDrag({ node, origin: point(e) });
            }}
            onPointerMove={e => {
              if (drag?.node !== node) return;
              const p = point(e);
              if (Math.hypot(p.x - drag.origin.x, p.y - drag.origin.y) < 5) return;
              setDrag({ ...drag, end: destination(e, node, drag.origin) });
            }}
            onPointerCancel={() => setDrag(undefined)}
            onPointerUp={e => {
              setDrag(undefined);
              if (drag?.node !== node || !drag.end) return;
              setSkip(true);
              const end = destination(e, node, drag.origin);
              if (moving) onMove(node, { x: end.x - node.x, y: end.y - node.y });
              else onDraw(node, end, "key" in end ? String(end.key) : undefined);
            }}
            x={node.label ? box.left - 2 : node.x - 9} y={box.top - 2}
            width={node.label ? box.right - box.left + 4 : 18} height={box.bottom - box.top + 4} rx={6}
            {...target(label, () => { if (!skip) onSelect(node); setSkip(false); })} />
        );
      })}
      {atom && extending && !moving && !drag && Array.from({ length: 12 }, (_, i) => {
        const angle = i * Math.PI / 6;
        const p = {
          x: atom.x + (i % 6 === 3 ? 0 : 66 * Math.cos(angle)),
          y: atom.y + (i % 6 === 0 ? 0 : 66 * Math.sin(angle)),
        };
        if (spec.nodes.some(n => {
          const { box } = atomLabel(n);
          return (p.x > box.left - 13 && p.x < box.right + 13 && p.y > box.top - 13 && p.y < box.bottom + 13)
            || (n !== atom && nearSegment(n, atom, p, 18));
        }) || spec.bonds.some(b => {
          const a = byKey.get(b.from)!, z = byKey.get(b.to)!;
          const other = a === atom ? z : z === atom ? a : undefined;
          return nearSegment(p, a, z, 18) || (other && nearSegment(other, atom, p, 18));
        })) return null;
        const press = {
          onPointerEnter: () => setHover(p), onPointerLeave: () => setHover(undefined),
          ...target(t("chemistryEditor.direction", { angle: i * 30 }), () => { setHover(undefined); onDraw(atom, p); }),
        };
        const behindTip = tip && atomLabel(tip).box;
        const covered = behindTip && p.x >= behindTip.left - 8 && p.x <= behindTip.right + 8 && p.y >= behindTip.top - 8 && p.y <= behindTip.bottom + 8;
        const mark = <circle className={styles.guide} opacity={covered ? 0 : hover ? 0.25 : 1} key={i} cx={p.x} cy={p.y} r={i % 3 ? 5 : 8}
          {...(!touch && press)} />;
        return touch ? <g key={i} {...press}><circle cx={p.x} cy={p.y} r={MARK_REACH} fill="transparent" />{mark}</g> : mark;
      })}
      {spec.nodes.map(node => {
        if (!node.electrons || (electrons && atom === node)) return null;
        const { box } = atomLabel(node);
        return dotTargets.map(([side, name]) => {
          if (!node.electrons?.[side]) return null;
          const { x, y } = electronPosition(node, box, side);
          return <circle key={side} className={styles.atom} cx={x} cy={y} r={DOT_REACH}
            {...target(node.label + " " + name, () => onCharge(node))} />;
        });
      })}
      {layout.charges.map(({ key, x, y, size, width }) => {
        const node = spec.nodes.find(n => n.key === key || enclosingIon(spec, n)?.key === key);
        if (!node) return null;
        const name = t(node.key === key ? "chemistryEditor.atomCharge" : "chemistryEditor.ionCharge");
        return <rect key={key} className={styles.atom} x={x - 2} y={y - size} width={width + 4} height={size + 2}
          {...target(node.label + " " + name, () => onCharge(node))} />;
      })}
      {electrons && atom && box && dotTargets.map(([side, label]) => {
        const { x, y } = electronPosition(atom, box, side);
        const press = target(label, () => onDots(side));
        const mark = <circle key={side} className={styles.dot} cx={x} cy={y} r={atom.label ? 6 : 4} {...(!touch && press)} />;
        return touch ? <g key={side} {...press}><circle cx={x} cy={y} r={DOT_REACH} fill="transparent" />{mark}</g> : mark;
      })}
    </svg>
  );
}
