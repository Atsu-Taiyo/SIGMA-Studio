import { MousePointer2, BoxSelect, RotateCw, FlipHorizontal2, FlipVertical2, Grid3X3, ClipboardPaste, Minus, Plus, Redo2, Trash2, Undo2 } from "lucide-react";
import { useLayoutEffect, useState } from "react";
import { Button, IconButton } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { Inline, Stack } from "@/components/ui/layout";
import { ModalBody, ModalFrame, ModalHeader } from "@/components/ui/Modal";
import type { ChemicalNode, ChemicalStructureSpec } from "@/features/document";
import { orientGroups, swapGroupOrder } from "@/features/chemistry/group-orientation";
import { MathPreview } from "@/features/rendering/adapters/react";
import { chargeText } from "@/features/rendering/adapters";
import { isComposingKeyboardEvent } from "@/lib/composing-key";
import { useT } from "@/lib/i18n/react";
import { areStructurallyEqual } from "@/lib/structural-equality";
import { ContextMenu, ContextMenuItem } from "@/components/ui/ContextMenu";
import { TextField } from "@/components/ui/TextField";
import { expectedBonds } from "@/features/chemistry/check-molecule";
import { seed, extend, paint, paste, ringAt, transform, type Pen, type Point } from "./structure-tools";
import { chemicalTemplates } from "@/features/chemistry/catalog";
import { StructureIcon } from "./StructureIcon";
import { StructureCanvas } from "./StructureCanvas";
import { addAtom, changeCharge, cycleDots, deletePart, fitNodes, enclosingIon, replaceAtom } from "./structure-edits";
import styles from "./StructureEditor.module.css";

function GroupFormula({ group }: { group: string }) {
  return <MathPreview tex={`\\mathrm{${group.replace(/(\d+)/gu, "_{$1}")}}`} />;
}

function ChargeControl({ label, value = 0, disabled, change }: {
  label: string; value?: number; disabled: boolean; change: (delta: number) => void;
}) {
  const t = useT("chrome");
  return (
    <Inline justify="between">
      <span>{label}</span>
      <Inline gap="xs">
        <IconButton size="sm" label={t("chemistryEditor.decrease", { target: label })}
          disabled={disabled || !Number.isSafeInteger(value - 1)} onClick={() => change(-1)}><Minus size={14} /></IconButton>
        <output className={styles.charge}>{value ? chargeText(value) : 0}</output>
        <IconButton size="sm" label={t("chemistryEditor.increase", { target: label })}
          disabled={disabled || !Number.isSafeInteger(value + 1)} onClick={() => change(1)}><Plus size={14} /></IconButton>
      </Inline>
    </Inline>
  );
}

export function StructureEditor({ initial, stale, onClose, onApply, onChange, touch = false }: {
  initial: ChemicalStructureSpec;
  stale: boolean;
  onClose: () => void;
  /** Only a new drawing waiting to be inserted has a final action. */
  onApply?: (spec: ChemicalStructureSpec) => void;
  /** Each step, also one back or forward. */
  onChange?: (spec: ChemicalStructureSpec) => void;
  /** Drawn with fingers and the pencil. The text field is entered only by a press on it, which brings up the keyboard. */
  touch?: boolean;
}) {
  const t = useT("chrome");
  const common = useT("common");
  const [history, setHistory] = useState({ steps: [initial], index: 0 });
  const { steps, index } = history;
  function stepTo(steps: ChemicalStructureSpec[], index: number) {
    setHistory({ steps, index });
    onChange?.(steps[index]);
  }
  const spec = steps[index];
  const [selected, setSelected] = useState<string | null>(initial.nodes.length === 1 ? initial.nodes[0].key : null);
  const [confirming, setConfirming] = useState(false);
  const [pen, setPen] = useState<Pen>("single");
  const [zoom, setZoom] = useState(100);
  const [moving, setMoving] = useState(false);
  const [multi, setMulti] = useState(false);
  const [extra, setExtra] = useState<string[]>([]);
  const [menu, setMenu] = useState<Point>();
  const [clip, setClip] = useState<Pick<ChemicalStructureSpec, "nodes" | "bonds">>();
  const [input, setInput] = useState("");
  const [typed, setTyped] = useState<{ value: string; from: number }>();
  const [field, setField] = useState<HTMLInputElement | null>(null);
  const atom = spec.nodes.find(n => n.key === selected);
  const swapped = atom && swapGroupOrder(atom);
  const ion = atom && enclosingIon(spec, atom);
  const keys = spec.nodes.filter(n => extra.includes(n.key) || n.key === selected).map(n => n.key);
  const bond = spec.bonds.find(b => b.key === selected);
  const canDelete = !!bond || (keys.length > 0 && keys.length < spec.nodes.length);
  const orders = new Map<string, number>();
  for (const b of spec.bonds) {
    for (const key of [b.from, b.to]) orders.set(key, (orders.get(key) ?? 0) + b.order);
  }
  const over = spec.nodes.filter(n => (orders.get(n.key) ?? 0) > (expectedBonds(n.label || "C", n.charge ?? 0) ?? Infinity));
  const pens = ["single", "double", "triple", "wedge", "hashed", "bold"] as const;
  const rings = ["five", "six", "benzene"] as const;
  const [charges, showCharges] = useState(false);
  const transforms = { rotate: RotateCw, leftRight: FlipHorizontal2, upDown: FlipVertical2, tidy: Grid3X3 };
  const actions = Object.keys(transforms) as (keyof typeof transforms)[];
  const attached = spec.bonds.find(b => b.from === selected || b.to === selected);
  const parent = attached && spec.nodes.find(n => n.key === (attached.from === selected ? attached.to : attached.from));
  const swapLabel = t("chemistryEditor.swapOH");
  const [beforeOH, afterOH] = swapLabel.split("OH");
  const swapContent = (atom?.label === "OH" || atom?.label === "HO") && parent &&
    <span>{beforeOH}<GroupFormula group="OH" />{afterOH}</span>;
  function swapOH() {
    if (atom && parent) record(fitNodes(replaceAtom(spec, { ...atom, y: 2 * parent.y - atom.y })));
  }
  function sugar(kind: "haworth" | "chair") {
    const template = chemicalTemplates.find(item => item.id === (kind === "chair" ? "glucoseChair" : "betaGlucose"))!.spec;
    record(areStructurallyEqual(spec, seed) ? template : paste(spec, template), null);
  }
  function arrange(action: keyof typeof transforms) {
    record(transform(spec, keys.length > 1 ? keys : spec.nodes.map(n => n.key), action));
  }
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
    setMulti(false);
    setExtra([]);
    setMoving(false);
    if (bond) record({ ...spec, bonds: spec.bonds.map(b => b === bond ? paint(b, tool) : b) });
  }

  function reverse() {
    if (bond) record({ ...spec, bonds: spec.bonds.map(b => b === bond ? { ...b, from: b.to, to: b.from } : b) });
  }
  const label = input.trim();
  const dirty = !areStructurallyEqual(spec, initial);
  function dismiss() {
    if (label || ((onApply || stale) && dirty)) setConfirming(true);
    else onClose();
  }

  useLayoutEffect(() => {
    if (atom?.key && !menu && !touch) field?.select();
  }, [atom?.key, field, menu, touch]);

  function select(node: ChemicalNode) {
    if (multi && keys.includes(node.key)) {
      setSelected(null);
      setExtra(keys.filter(k => k !== node.key));
      return;
    }
    setSelected(node.key);
    setTyped(undefined);
    setExtra(multi ? keys : []);
    if (!touch) field?.select();
  }

  // Disabling the focused field (or removing the active SVG part) would send
  // the next shortcut to document.body, outside this dialog's undo history.
  function focusDialog() {
    field?.closest<HTMLElement>('[role="dialog"]')?.focus({ preventScroll: true });
  }

  function record(next: ChemicalStructureSpec, key: string | null = selected, typeLabel = false) {
    if (areStructurallyEqual(spec, next)) return;
    if (!key || key !== selected) focusDialog();
    const at = typeLabel && typed ? typed.from + 1 : index + 1;
    stepTo([...steps.slice(0, at), orientGroups(next)], at);
    if (!typeLabel) setTyped(undefined);
    setSelected(key);
    if (!key || key !== selected) setExtra([]);
  }

  function travel(to: number) {
    if (!steps[to]) return;
    focusDialog();
    stepTo(steps, to);
    setSelected(null);
    setExtra([]);
    setTyped(undefined);
  }

  function rename(value: string, typingLabel = false) {
    if (!atom || value === atom.label) return;
    const next = { ...atom, label: value };
    delete next.attachment;
    delete next.manualLabelOrder;
    if (value === "H3C") next.attachment = "last";
    record(replaceAtom(spec, next), atom.key, typingLabel);
  }

  function append() {
    if (!atom || !label) return;
    const next = addAtom(spec, atom, label);
    next.bonds[next.bonds.length - 1] = paint(next.bonds.at(-1)!, pen);
    record(next, next.nodes.at(-1)!.key);
    setInput("");
  }

  function remove() {
    if (!canDelete) return;
    record(bond ? deletePart(spec, bond.key) : keys.reduce(deletePart, spec), null);
  }

  return (
    <>
    <ModalFrame open size="lg" onDismiss={dismiss} onKeyDown={event => {
      event.stopPropagation();
      if (isComposingKeyboardEvent(event.nativeEvent)) return;
      const key = event.key.toLowerCase();
      if (!(event.target instanceof HTMLInputElement) && (event.metaKey || event.ctrlKey) && ["c", "v", "d"].includes(key)) {
        event.preventDefault();
        if (key === "c" && keys.length) setClip(fragment);
        if (key === "v" && clip) duplicate(clip);
        if (key === "d") duplicate();
      } else if ((event.target === field || !(event.target instanceof HTMLInputElement)) && (event.metaKey || event.ctrlKey) && (key === "z" || key === "y")) {
        event.preventDefault();
        travel(index + (key === "y" || event.shiftKey ? 1 : -1));
      } else if (key === "enter" && event.target === field) {
        event.preventDefault();
        field?.blur();
      } else if ((key === "delete" || key === "backspace") && !(event.target instanceof HTMLInputElement)) {
        event.preventDefault();
        remove();
      }
    }}>
      <ModalHeader title={t("chemistryEditor.edit")} description={t("chemistryEditor.hint")} onClose={dismiss}
        actions={<>
          <IconButton size="sm" tone="ghost" label={t("toolbar.undo")} disabled={!index}
            onClick={() => travel(index - 1)}><Undo2 size={16} /></IconButton>
          <IconButton size="sm" tone="ghost" label={t("toolbar.redo")} disabled={index === steps.length - 1}
            onClick={() => travel(index + 1)}><Redo2 size={16} /></IconButton>
        </>} />
      <ModalBody className={styles.body}>
        <Stack gap="xs" className={styles.tools}>
          <Inline gap="sm" wrap>
            <Inline gap="xs">
              <IconButton size="sm" label={t("chemistryEditor.move")} aria-pressed={moving && !multi}
                onClick={() => { setMoving(true); setMulti(false); setExtra([]); }}><MousePointer2 size={16} /></IconButton>
              <IconButton size="sm" label={t("chemistryEditor.multi")} aria-pressed={multi}
                onClick={() => { setMulti(true); setMoving(true); setExtra([]); }}><BoxSelect size={16} /></IconButton>
            </Inline>
            <Inline gap="xs" className={styles.section}>
              <span className={styles.hint}>{t("chemistryEditor.cycle")}</span>
              {pens.map(p => <IconButton size="sm" key={p} aria-pressed={bond ? (bond.style ?? pens[bond.order - 1]) === p : !moving && pen === p}
                label={t(`chemistryEditor.${p}`)} tooltip={{ label: t(`chemistryEditor.${p}`) }}
                onClick={() => applyPen(p)}><StructureIcon tool={p} /></IconButton>)}
            </Inline>
            <Inline gap="xs" className={styles.section}>
              <span className={styles.hint}>{t("chemistryEditor.ringTools")}</span>
              {rings.map(k => <IconButton size="sm" key={k} label={t(`chemistryEditor.${k}`)} tooltip={{ label: t(`chemistryEditor.${k}`) }}
                onClick={() => record(ringAt(spec, selected, k), null)}><StructureIcon tool={k} /></IconButton>)}
              {(["haworth", "chair"] as const).map(k => <IconButton size="sm" key={k} label={t(`chemistryEditor.${k}`)}
                tooltip={{ label: t(`chemistryEditor.${k}`) }} onClick={() => sugar(k)}><StructureIcon tool={k} /></IconButton>)}
            </Inline>
            <Inline gap="xs" className={styles.section}>
              <IconButton size="sm" label={t("chemistryEditor.zoomOut")} disabled={zoom <= 100} onClick={() => setZoom(zoom - 25)}><Icon name="zoomOut" /></IconButton>
              <Button size="sm" onClick={() => setZoom(100)}>{zoom}%</Button>
              <IconButton size="sm" label={t("chemistryEditor.zoomIn")} disabled={zoom >= 300} onClick={() => setZoom(zoom + 25)}><Icon name="zoomIn" /></IconButton>
            </Inline>
          </Inline>
          <div className={styles.viewport} data-touch={touch || undefined} data-charges={charges || undefined}>
        <StructureCanvas touch={touch} electrons={charges} spec={spec} selected={selected} atom={atom} extending={!multi} keys={keys} zoom={zoom} moving={moving} pen={pen} group={label}
          menu={(key, p) => { setSelected(key); setExtra([]); setTyped(undefined); setMenu(p); }}
          onMove={(node, delta) => record(transform(spec, keys.includes(node.key) ? keys : [node.key], delta), keys.includes(node.key) ? selected : node.key)}
          onDraw={(node, point, target) => {
            const next = extend(spec, node, point, label || "C", pen, target);
            record(next, target ?? next.nodes.at(-1)!.key);
            if (!target) setInput("");
          }}
          onSelect={node => select(node)}
          onCharge={node => { setMulti(false); setSelected(node.key); setExtra([]); setTyped(undefined); showCharges(true); }}
          onBond={key => {
            setExtra([]);
            setSelected(key);
            setTyped(undefined);
          }}
          onDots={side => atom && record(cycleDots(spec, atom, side))} />
          </div>
          {over.length > 0 && <span role="status">{t("chemistryEditor.warning")} ({over.map(n => n.label || "C").join(", ")})</span>}
          <Inline gap="xs" wrap>
            {bond?.order === 1 && bond.style && bond.style !== "bold" && <Button size="sm" onClick={reverse}>{t("chemistryEditor.reverse")}</Button>}
            {swapContent && <Button size="sm" aria-label={swapLabel} onClick={swapOH}>{swapContent}</Button>}
            {keys.length > 0 && <>
              <IconButton size="sm" label={t("chemistryEditor.copy")} onClick={() => setClip(fragment)}><Icon name="copy" /></IconButton>
              <IconButton size="sm" label={t("chemistryEditor.duplicate")} onClick={() => duplicate()}><Icon name="duplicate" /></IconButton>
            </>}
            {clip && <IconButton size="sm" label={t("chemistryEditor.paste")} onClick={() => duplicate(clip)}><ClipboardPaste size={16} /></IconButton>}
            {spec.nodes.length > 1 && <span className={styles.hint}>{t("chemistryEditor.arrange")}</span>}
            {spec.nodes.length > 1 && actions.map(k => {
              const Icon = transforms[k];
              return <IconButton key={k} size="sm" label={t(`chemistryEditor.${k}`)} onClick={() => arrange(k)}><Icon size={16} /></IconButton>;
            })}
            {index > 0 && <Button size="sm" onClick={() => {
              setMoving(false);
              setMulti(false);
              setExtra([]);
              setPen("single");
              setZoom(100);
              record(seed, "start");
            }}>{t("chemistryEditor.reset")}</Button>}
          </Inline>
          {menu && <ContextMenu point={menu} onClose={() => setMenu(undefined)}>
            {bond && pens.map(p => <ContextMenuItem key={p} onSelect={() => applyPen(p)}>{t(`chemistryEditor.${p}`)}</ContextMenuItem>)}
            {bond?.order === 1 && bond.style && bond.style !== "bold" && <ContextMenuItem onSelect={reverse}>{t("chemistryEditor.reverse")}</ContextMenuItem>}
            {swapped && <ContextMenuItem onSelect={() => record(replaceAtom(spec, swapped))}>
              {t("chemistryEditor.swapGroupOrder")}
            </ContextMenuItem>}
            {atom && <ContextMenuItem onSelect={() => duplicate()}>{t("chemistryEditor.duplicate")}</ContextMenuItem>}
            {atom && <ContextMenuItem onSelect={() => setClip(fragment)}>{t("chemistryEditor.copy")}</ContextMenuItem>}
            {clip && <ContextMenuItem onSelect={() => duplicate(clip)}>{t("chemistryEditor.paste")}</ContextMenuItem>}
            {atom && <ContextMenuItem onSelect={() => { select(atom); setMoving(false); }}>{t("chemistryEditor.extend")}</ContextMenuItem>}
            {atom && <ContextMenuItem onSelect={() => showCharges(true)}>{t("chemistryEditor.chargeTools")}</ContextMenuItem>}
            {swapContent && <ContextMenuItem aria-label={swapLabel} onSelect={swapOH}>{swapContent}</ContextMenuItem>}
            {actions.map(k => <ContextMenuItem key={k} onSelect={() => arrange(k)}>{t(`chemistryEditor.${k}`)}</ContextMenuItem>)}
            {rings.map(k => <ContextMenuItem key={k} onSelect={() => record(ringAt(spec, selected, k), null)}>{t(`chemistryEditor.${k}`)}</ContextMenuItem>)}
            <ContextMenuItem danger disabled={!canDelete} onSelect={remove}>{common("actions.delete")}</ContextMenuItem>
          </ContextMenu>}
        </Stack>
        {atom && !multi && <Stack gap="xs" className={styles.tools}>
          <Inline gap="xs" align="end" wrap>
            <label className={styles.label}>{t("chemistryEditor.label")}
              <TextField ref={setField} value={typed?.value ?? atom.label} className={styles.input}
                onFocus={event => event.target.select()} onBlur={() => setTyped(undefined)}
                onChange={event => {
                  const value = event.target.value;
                  setTyped({ value, from: typed?.from ?? index });
                  rename(value.trim(), true);
                }}
                autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} />
            </label>
            <label className={styles.label}>{t("chemistryEditor.next")}
              <TextField className={styles.input} value={input} placeholder="C" onChange={event => setInput(event.target.value)}
                onKeyDown={event => {
                  if (event.key === "Enter" && !isComposingKeyboardEvent(event.nativeEvent)) { event.preventDefault(); append(); }
                }}
                autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} />
            </label>
            <IconButton size="sm" label={t("chemistryEditor.extend")} disabled={!label} onClick={append}><Plus size={14} /></IconButton>
            <Button size="sm" data-charge-tool="" aria-pressed={charges} onClick={() => showCharges(!charges)}>{t("chemistryEditor.chargeTools")}</Button>
          </Inline>
          <Inline gap="xs" wrap>
            <span className={styles.hint}>{t("chemistryEditor.groups")}</span>
            {["OH", "H", "O", "N", "C", "CH", "CH2", "CH3", "CH2OH", "NH2", "COOH", "Cl"].map(group =>
              <Button key={group} size="sm" aria-label={group} onClick={() => rename(group)}>
                <GroupFormula group={group} />
              </Button>)}
          </Inline>
          {charges && <Inline gap="md" wrap className={styles.charges}>
            <ChargeControl label={t("chemistryEditor.atomCharge")} value={atom?.charge} disabled={!atom}
              change={n => atom && record(changeCharge(spec, atom, n, false))} />
            <ChargeControl label={t("chemistryEditor.ionCharge")} value={ion?.charge} disabled={!atom}
              change={n => atom && record(changeCharge(spec, atom, n, true))} />
          </Inline>}
        </Stack>}
      </ModalBody>
      <Inline className={styles.footer} justify="between">
        {(canDelete || !onApply) && <Button tone="danger" disabled={!canDelete} onClick={remove}>
          <Trash2 size={14} />{common("actions.delete")}
        </Button>}
        {stale && <span role="alert">{t("chemistryEditor.stale")}</span>}
        {onApply && <Button className={styles.footerActions} tone="primary" disabled={stale || !dirty || !!label}
          onClick={() => onApply(spec)}>{t("chemistryEditor.insert")}</Button>}
      </Inline>
    </ModalFrame>
    {confirming && <ModalFrame open layer="nested" size="sm" onDismiss={() => setConfirming(false)}>
      <ModalHeader title={t("chemistryEditor.question")} onClose={() => setConfirming(false)} />
      <ModalBody>
        <Inline justify="end" wrap>
          <Button data-modal-initial-focus onClick={() => setConfirming(false)}>{t("chemistryEditor.resume")}</Button>
          <Button tone="danger-solid" onClick={onClose}>{t("chemistryEditor.discard")}</Button>
        </Inline>
      </ModalBody>
    </ModalFrame>}
    </>
  );
}
