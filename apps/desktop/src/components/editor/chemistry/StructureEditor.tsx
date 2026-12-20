import { Minus, Plus, Redo2, Trash2, Undo2 } from "lucide-react";
import { useId, useLayoutEffect, useState } from "react";
import { Button, IconButton } from "@/components/ui/Button";
import { Inline, Stack } from "@/components/ui/layout";
import { ModalBody, ModalFrame, ModalHeader } from "@/components/ui/Modal";
import type { ChemicalNode, ChemicalStructureSpec } from "@/features/document";
import { chargeText } from "@/features/rendering/adapters";
import { useT } from "@/lib/i18n/react";
import { areStructurallyEqual } from "@/lib/structural-equality";
import { isComposingKeyboardEvent } from "../overlay-canvas/selection-command-model";
import { ContextMenu, ContextMenuItem } from "@/components/ui/ContextMenu";
import { expectedBonds } from "@/features/chemistry/check-molecule";
import { seed, extend, paint, paste, ringAt, transform, type Pen, type Point } from "./structure-tools";
import { StructureCanvas } from "./StructureCanvas";
import { addAtom, changeCharge, cycleBond, cycleDots, deletePart, enclosingIon, replaceAtom } from "./structure-edits";
import styles from "./StructureEditor.module.css";

function ChargeControl({ label, value = 0, disabled, change }: {
  label: string; value?: number; disabled: boolean; change: (delta: number) => void;
}) {
  const t = useT("chrome");
  return (
    <Inline justify="between">
      <span>{label}</span>
      <Inline gap="xs">
        <IconButton size="sm" label={t("chemistryEditor.decrease", { target: label })}
          disabled={disabled || !Number.isSafeInteger(value - 1)} onClick={() => change(-1)}><Minus size={15} /></IconButton>
        <output className={styles.charge}>{value ? chargeText(value) : 0}</output>
        <IconButton size="sm" label={t("chemistryEditor.increase", { target: label })}
          disabled={disabled || !Number.isSafeInteger(value + 1)} onClick={() => change(1)}><Plus size={15} /></IconButton>
      </Inline>
    </Inline>
  );
}

export function StructureEditor({ initial, stale, onClose, onApply }: {
  initial: ChemicalStructureSpec;
  stale: boolean;
  onClose: () => void;
  onApply: (spec: ChemicalStructureSpec) => void;
}) {
  const t = useT("chrome");
  const common = useT("common");
  const [history, setHistory] = useState({ steps: [initial], index: 0 });
  const { steps, index } = history;
  const spec = steps[index];
  const [selected, setSelected] = useState<string | null>(initial.nodes.length === 1 ? initial.nodes[0].key : null);
  const [rename, setRename] = useState(false);
  const [pen, setPen] = useState<Pen | "cycle">("cycle");
  const [zoom, setZoom] = useState(100);
  const [moving, setMoving] = useState(false);
  const [multi, setMulti] = useState(false);
  const [extra, setExtra] = useState<string[]>([]);
  const [menu, setMenu] = useState<Point>();
  const [clip, setClip] = useState<Pick<ChemicalStructureSpec, "nodes" | "bonds">>();
  const [input, setInput] = useState("");
  const fieldId = useId();
  const [field, setField] = useState<HTMLInputElement | null>(null);
  const atom = spec.nodes.find(n => n.key === selected);
  const ion = atom && enclosingIon(spec, atom);
  const keys = spec.nodes.filter(n => extra.includes(n.key) || n.key === selected).map(n => n.key);
  const bond = spec.bonds.find(b => b.key === selected);
  const canDelete = !!bond || (keys.length > 0 && keys.length < spec.nodes.length);
  const orders = new Map<string, number>();
  for (const b of spec.bonds) {
    for (const key of [b.from, b.to]) orders.set(key, (orders.get(key) ?? 0) + b.order);
  }
  const over = spec.nodes.filter(n => (orders.get(n.key) ?? 0) > (expectedBonds(n.label || "C", n.charge ?? 0) ?? Infinity));
  const pens = ["cycle", "single", "double", "triple", "wedge", "hashed", "bold"] as const;
  const rings = ["five", "six", "benzene"] as const;
  const fragment = { nodes: spec.nodes.filter(n => keys.includes(n.key)), bonds: spec.bonds };
  function duplicate(source = fragment) {
    if (!source.nodes.length) return;
    const next = paste(spec, source);
    record(next, next.nodes.at(-1)!.key);
    setExtra(next.nodes.slice(spec.nodes.length).map(n => n.key));
    setMoving(true);
  }
  function applyPen(tool: typeof pen) {
    setPen(tool);
    setMoving(false);
    if (bond && tool !== "cycle") record({ ...spec, bonds: spec.bonds.map(b => b === bond ? paint(b, tool) : b) });
  }

  function reverse() {
    if (bond) record({ ...spec, bonds: spec.bonds.map(b => b === bond ? { ...b, from: b.to, to: b.from } : b) });
  }
  const label = input.trim();
  const canSubmit = atom && (rename ? label !== atom.label : Boolean(label));

  useLayoutEffect(() => {
    if (atom?.key) field?.select();
  }, [atom?.key, rename, field]);

  function select(node: ChemicalNode, editLabel = false) {
    if (multi && !editLabel && keys.includes(node.key)) {
      setSelected(null);
      setExtra(keys.filter(k => k !== node.key));
      return;
    }
    setSelected(node.key);
    setRename(editLabel);
    setExtra(multi && !editLabel ? keys : []);
    setInput(editLabel ? node.label : "");
    field?.select();
  }

  // Disabling the focused field (or removing the active SVG part) would send
  // the next shortcut to document.body, outside this dialog's undo history.
  function focusDialog() {
    field?.closest<HTMLElement>('[role="dialog"]')?.focus({ preventScroll: true });
  }

  function record(next: ChemicalStructureSpec, key: string | null = selected) {
    if (areStructurallyEqual(spec, next)) return;
    if (!key || key !== selected) focusDialog();
    setHistory({ steps: [...steps.slice(0, index + 1), next], index: index + 1 });
    setSelected(key);
    if (!key || key !== selected) setExtra([]);
    setInput("");
    setRename(false);
  }

  function travel(to: number) {
    if (!steps[to]) return;
    focusDialog();
    setHistory({ steps, index: to });
    setSelected(null);
    setExtra([]);
    setInput("");
    setRename(false);
  }

  function submit(value: string) {
    if (!atom) return;
    if (rename) {
      const next = { ...atom, label: value };
      if (value !== atom.label) delete next.attachment;
      record(replaceAtom(spec, next));
    } else if (value) {
      const next = addAtom(spec, atom, value);
      if (pen !== "cycle") next.bonds[next.bonds.length - 1] = paint(next.bonds.at(-1)!, pen);
      record(next, null);
    }
  }

  function remove() {
    if (!canDelete) return;
    record(bond ? deletePart(spec, bond.key) : keys.reduce(deletePart, spec), null);
  }

  return (
    <ModalFrame open size="lg" onDismiss={onClose} onKeyDown={event => {
      event.stopPropagation();
      if (isComposingKeyboardEvent(event.nativeEvent)) return;
      const key = event.key.toLowerCase();
      if (event.target !== field && (event.metaKey || event.ctrlKey) && ["c", "v", "d"].includes(key)) {
        event.preventDefault();
        if (key === "c" && keys.length) setClip(fragment);
        if (key === "v" && clip) duplicate(clip);
        if (key === "d") duplicate();
      } else if ((event.metaKey || event.ctrlKey) && (key === "z" || key === "y")) {
        event.preventDefault();
        travel(index + (key === "y" || event.shiftKey ? 1 : -1));
      } else if (key === "enter" && event.target === field) {
        event.preventDefault();
        if (canSubmit) submit(label);
      } else if ((key === "delete" || key === "backspace") && (event.target !== field || (!input && !rename))) {
        event.preventDefault();
        remove();
      }
    }}>
      <ModalHeader title={t("chemistryEditor.edit")} description={t("chemistryEditor.hint")} onClose={onClose}
        actions={<>
          <IconButton size="sm" tone="ghost" label={t("toolbar.undo")} disabled={!index}
            onClick={() => travel(index - 1)}><Undo2 size={17} /></IconButton>
          <IconButton size="sm" tone="ghost" label={t("toolbar.redo")} disabled={index === steps.length - 1}
            onClick={() => travel(index + 1)}><Redo2 size={17} /></IconButton>
        </>} />
      <ModalBody className={styles.body}>
        <Stack gap="xs" className={styles.tools}>
          <Inline gap="xs" wrap>
            {pens.map(p => <Button size="sm" key={p} aria-pressed={pen === p && !moving}
              onClick={() => applyPen(p)}>{t(`chemistryEditor.${p}`)}</Button>)}
            <Button size="sm" disabled={!bond?.style || bond.style === "bold"} onClick={reverse}>{t("chemistryEditor.reverse")}</Button>
            <Button size="sm" aria-pressed={moving} onClick={() => setMoving(!moving)}>{t("chemistryEditor.move")}</Button>
            <Button size="sm" aria-pressed={multi} onClick={() => { setMulti(!multi); setExtra([]); }}>{t("chemistryEditor.multi")}</Button>
          </Inline>
          <div className={styles.viewport}>
        <StructureCanvas spec={spec} selected={selected} atom={atom} extending={!rename} keys={keys} zoom={zoom} moving={moving}
          menu={(key, p) => { setSelected(key); setExtra([]); setMenu(p); }}
          onMove={(node, delta) => record(transform(spec, keys.includes(node.key) ? keys : [node.key], delta), keys.includes(node.key) ? selected : node.key)}
          onDraw={(node, point, target) => {
            const next = extend(spec, node, point, rename ? "C" : label || "C", pen === "cycle" ? "single" : pen, target);
            record(next, target ?? next.nodes.at(-1)!.key);
          }}
          onSelect={node => select(node)}
          onBond={key => {
            setExtra([]);
            setSelected(key);
            if (!moving) record(pen === "cycle" ? cycleBond(spec, key, initial)
              : { ...spec, bonds: spec.bonds.map(b => b.key === key ? paint(b, pen) : b) }, key);
          }}
          onDots={side => atom && record(cycleDots(spec, atom, side))} />
          </div>
          {over.length > 0 && <span role="status">{t("chemistryEditor.warning")} ({over.map(n => n.label || "C").join(", ")})</span>}
          <Inline gap="xs" wrap>
            {rings.map(k => <Button key={k} size="sm" onClick={() => record(ringAt(spec, selected, k), null)}>{t(`chemistryEditor.${k}`)}</Button>)}
            {(["rotate", "leftRight", "upDown", "tidy"] as const).map(k =>
              <Button key={k} size="sm" onClick={() => record(transform(spec, keys.length ? keys : spec.nodes.map(n => n.key), k))}>{t(`chemistryEditor.${k}`)}</Button>)}
            <Button size="sm" disabled={!keys.length} onClick={() => setClip(fragment)}>{t("chemistryEditor.copy")}</Button>
            <Button size="sm" disabled={!clip} onClick={() => duplicate(clip)}>{t("chemistryEditor.paste")}</Button>
            <Button size="sm" disabled={!keys.length} onClick={() => duplicate()}>{t("chemistryEditor.duplicate")}</Button>
            <Button size="sm" disabled={zoom <= 100} onClick={() => setZoom(zoom - 25)}>−</Button>
            <Button size="sm" onClick={() => setZoom(100)}>{zoom}%</Button>
            <Button size="sm" disabled={zoom >= 300} onClick={() => setZoom(zoom + 25)}>＋</Button>
            <Button size="sm" onClick={() => {
              setMoving(false);
              setMulti(false);
              setExtra([]);
              setPen("cycle");
              setZoom(100);
              record(seed, "start");
            }}>{t("chemistryEditor.reset")}</Button>
          </Inline>
          {menu && <ContextMenu point={menu} onClose={() => setMenu(undefined)}>
            {bond && pens.slice(1).map(p => <ContextMenuItem key={p} onSelect={() => applyPen(p)}>{t(`chemistryEditor.${p}`)}</ContextMenuItem>)}
            {bond?.style && bond.style !== "bold" && <ContextMenuItem onSelect={reverse}>{t("chemistryEditor.reverse")}</ContextMenuItem>}
            {atom && <ContextMenuItem onSelect={() => select(atom, true)}>{t("chemistryEditor.rename")}</ContextMenuItem>}
            {atom && <ContextMenuItem onSelect={() => duplicate()}>{t("chemistryEditor.duplicate")}</ContextMenuItem>}
            {rings.map(k => <ContextMenuItem key={k} onSelect={() => record(ringAt(spec, selected, k), null)}>{t(`chemistryEditor.${k}`)}</ContextMenuItem>)}
            <ContextMenuItem disabled={!canDelete} onSelect={remove}>{common("actions.delete")}</ContextMenuItem>
          </ContextMenu>}
        </Stack>
        <Stack gap="md" className={styles.tools}>
          <Inline gap="xs">
            <Button size="sm" aria-pressed={!rename} disabled={!atom} onClick={() => atom && select(atom)}>
              {t("chemistryEditor.extend")}
            </Button>
            <Button size="sm" aria-pressed={rename} disabled={!atom} onClick={() => atom && select(atom, true)}>
              {t("chemistryEditor.rename")}
            </Button>
          </Inline>
          <div className={styles.label}>
            <label htmlFor={fieldId}>{t("chemistryEditor.label")}</label>
            <Inline>
              <input id={fieldId} ref={setField} className={styles.input} value={input} disabled={!atom}
                onChange={event => setInput(event.target.value)} autoComplete="off" spellCheck={false} />
              <Button size="sm" disabled={!canSubmit} onClick={() => submit(label)}>
                {common(rename ? "actions.edit" : "actions.add")}
              </Button>
            </Inline>
          </div>
          <Inline gap="xs" wrap>
            {["OH", "H", "O", "N", "C", "CH", "CH2", "CH3", "CH2OH", "NH2", "COOH", "Cl"].map(group =>
              <Button key={group} size="sm" disabled={!atom} onClick={() => submit(group)}>{group}</Button>)}
          </Inline>
          <Stack className={styles.charges}>
            <ChargeControl label={t("chemistryEditor.atomCharge")} value={atom?.charge} disabled={!atom}
              change={n => atom && record(changeCharge(spec, atom, n, false))} />
            <ChargeControl label={t("chemistryEditor.ionCharge")} value={ion?.charge} disabled={!atom}
              change={n => atom && record(changeCharge(spec, atom, n, true))} />
          </Stack>
          <span className={styles.hint}>{t("chemistryEditor.electrons")}</span>
        </Stack>
      </ModalBody>
      <Inline className={styles.footer} justify="between">
        <Button tone="danger" disabled={!canDelete} onClick={remove}>
          <Trash2 size={15} />{common("actions.delete")}
        </Button>
        {stale && <span role="alert">{t("chemistryEditor.stale")}</span>}
        <Inline>
          <Button onClick={onClose}>{common("actions.cancel")}</Button>
          <Button tone="primary" disabled={stale || areStructurallyEqual(spec, initial)}
            onClick={() => onApply(spec)}>{common("actions.apply")}</Button>
        </Inline>
      </Inline>
    </ModalFrame>
  );
}
