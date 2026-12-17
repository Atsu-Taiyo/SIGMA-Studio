import { Minus, Plus, Redo2, Trash2, Undo2 } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { Button, IconButton } from "@/components/ui/Button";
import { Inline, Stack } from "@/components/ui/layout";
import { ModalBody, ModalFrame, ModalHeader } from "@/components/ui/Modal";
import type { ChemicalNode, ChemicalStructureSpec } from "@/features/document";
import { chargeText } from "@/features/rendering/adapters";
import { useT } from "@/lib/i18n/react";
import { areStructurallyEqual } from "@/lib/structural-equality";
import { isComposingKeyboardEvent } from "../overlay-canvas/selection-command-model";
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
  const [selected, setSelected] = useState<string | null>(null);
  const [rename, setRename] = useState(false);
  const [guide, setGuide] = useState(false);
  const [input, setInput] = useState("");
  const fieldId = useId();
  const field = useRef<HTMLInputElement>(null);
  const atom = spec.nodes.find(n => n.key === selected);
  const ion = atom && enclosingIon(spec, atom);
  const canDelete = selected !== null && (!atom || spec.nodes.length > 1);
  const label = input.trim();
  const canSubmit = atom && (rename ? label !== atom.label : Boolean(label));

  useLayoutEffect(() => {
    if (atom?.key) field.current?.select();
  }, [atom?.key, rename]);

  function select(node: ChemicalNode, editLabel = false) {
    setSelected(node.key);
    setRename(editLabel);
    setGuide(!editLabel);
    setInput(editLabel ? node.label : "");
    field.current?.select();
  }

  // Disabling the focused field (or removing the active SVG part) would send
  // the next shortcut to document.body, outside this dialog's undo history.
  function focusDialog() {
    field.current?.closest<HTMLElement>('[role="dialog"]')?.focus({ preventScroll: true });
  }

  function record(next: ChemicalStructureSpec, key: string | null = selected) {
    if (areStructurallyEqual(spec, next)) return;
    if (!key || key !== selected) focusDialog();
    setHistory({ steps: [...steps.slice(0, index + 1), next], index: index + 1 });
    setSelected(key);
    setGuide(false);
    setInput("");
    setRename(false);
  }

  function travel(to: number) {
    if (!steps[to]) return;
    focusDialog();
    setHistory({ steps, index: to });
    setSelected(null);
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
      record(addAtom(spec, atom, value), null);
    }
  }

  function remove() {
    if (selected && canDelete) record(deletePart(spec, selected), null);
  }

  return (
    <ModalFrame open size="lg" onDismiss={onClose} onKeyDown={event => {
      event.stopPropagation();
      if (isComposingKeyboardEvent(event.nativeEvent)) return;
      const key = event.key.toLowerCase();
      if ((event.metaKey || event.ctrlKey) && (key === "z" || key === "y")) {
        event.preventDefault();
        travel(index + (key === "y" || event.shiftKey ? 1 : -1));
      } else if (key === "enter" && event.target === field.current) {
        event.preventDefault();
        if (canSubmit) submit(label);
      } else if ((key === "delete" || key === "backspace") && (event.target !== field.current || (!input && !rename))) {
        event.preventDefault();
        remove();
      }
    }}>
      <ModalHeader title={t("chemistryEditor.edit")} description={t("chemistryEditor.guide")} onClose={onClose}
        actions={<>
          <IconButton size="sm" tone="ghost" label={t("toolbar.undo")} disabled={!index}
            onClick={() => travel(index - 1)}><Undo2 size={17} /></IconButton>
          <IconButton size="sm" tone="ghost" label={t("toolbar.redo")} disabled={index === steps.length - 1}
            onClick={() => travel(index + 1)}><Redo2 size={17} /></IconButton>
        </>} />
      <ModalBody className={styles.body}>
        <StructureCanvas spec={spec} selected={selected} atom={atom} extending={!rename && (guide || !!input)}
          onSelect={node => select(node)}
          onBond={key => record(cycleBond(spec, key, initial), key)}
          onDots={side => atom && record(cycleDots(spec, atom, side))} />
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
              <input id={fieldId} ref={field} className={styles.input} value={input} disabled={!atom}
                onChange={event => setInput(event.target.value)} autoComplete="off" spellCheck={false} />
              <Button size="sm" disabled={!canSubmit} onClick={() => submit(label)}>
                {common(rename ? "actions.edit" : "actions.add")}
              </Button>
            </Inline>
          </div>
          <Inline gap="xs" wrap>
            {["OH", "H", "O", "N", "C", "CH3", "NH2", "COOH", "Cl"].map(group =>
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
