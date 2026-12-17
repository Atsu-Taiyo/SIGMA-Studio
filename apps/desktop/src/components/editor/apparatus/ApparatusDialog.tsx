import { useRef, useState, type PointerEvent } from "react";
import { Button } from "@/components/ui/Button";
import { ModalBody, ModalFrame, ModalHeader } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import { blankSetup, connect, instruments, part, setups, type SetupName } from "@/features/apparatus/catalog";
import type { ApparatusConnection, ApparatusKind, ApparatusPart, ApparatusSpec } from "@/features/document";
import { apparatusKinds, isApparatusSpec } from "@/features/document/apparatus-validation";
import { apparatusRoute, ApparatusView } from "@/features/rendering/adapters/react";
import { useT } from "@/lib/i18n/react";
import { changePart, removeItem } from "./editor";
import { LinkFields, NumberField, PartFields } from "./Inspector";
import styles from "./Apparatus.module.css";

interface Props {
  initial?: ApparatusSpec;
  onApply: (spec: ApparatusSpec) => boolean;
  onClose: () => void;
}

function socket(p: ApparatusPart, other: ApparatusPart): [string, number, number] {
  if (p.kind === "stand") return [p.key, p.reverse ? 0 : 1, (p.clamp ?? 35) / 100];
  if (p.kind === "meter" || p.kind === "source" || p.kind === "condenser") return [p.key, p.x < other.x ? 1 : 0, .5];
  if (other.kind === "stand") return [p.key, .5, Math.min(1, Math.max(0,
    (other.y + other.height * (other.clamp ?? 35) / 100 - p.y) / p.height))];
  return [p.key, .5, 0];
}

function Thumbnail({ kind }: { kind: ApparatusKind }) {
  const { width, height } = instruments[kind];
  return <span aria-hidden className={styles.thumbnail}>
    <ApparatusView width={32} height={32} spec={{ ...blankSetup(), width: width + 20, height: height + 20,
      parts: [part(kind, kind, 10, 10)] }} />
  </span>;
}

export default function ApparatusDialog({ initial, onApply, onClose }: Props) {
  const t = useT("shape");
  const [history, setHistory] = useState<ApparatusSpec[]>(() => [initial ?? blankSetup()]);
  const [index, setIndex] = useState(0);
  const [selected, select] = useState(initial?.parts[0]?.key ?? "");
  const [failed, setFailed] = useState(false);
  const [preview, setPreview] = useState<ApparatusSpec | null>(null);
  const drag = useRef<{ x: number; y: number; p: ApparatusPart } | null>(null);
  const spec = preview ?? history[index];
  const parts = new Map(spec.parts.map(p => [p.key, p]));
  const current = parts.get(selected);
  const link = spec.connections.find(c => c.key === selected);
  const options = spec.parts.map((p, i) => ({ value: p.key,
    label: `${i + 1} · ${t(`apparatus.${p.kind}`)} ${p.label ?? ""}`.trim() }));
  const all = [...options, ...spec.connections.map((c, i) => ({ value: c.key,
    label: `${i + 1} · ${t(`apparatus.${c.kind === "clamp" ? "grip" : c.kind}`)} ${c.label ?? ""}`.trim() }))];

  function save(next: ApparatusSpec, key = selected) {
    setFailed(false);
    setHistory([...history.slice(Math.max(0, index - 59), index + 1), next]);
    setIndex(Math.min(index + 1, 60));
    select(key);
  }
  function travel(to: number) {
    const next = history[to];
    setIndex(to);
    if (![...next.parts, ...next.connections].some(item => item.key === selected)) select(next.parts[0]?.key ?? "");
  }
  function add(kind: ApparatusKind, original?: ApparatusPart) {
    const key = crypto.randomUUID();
    const { width, height } = instruments[kind];
    const shift = (spec.parts.length % 5) * 12;
    const p = original ? { ...original, x: original.x + 16, y: original.y + 16, key } :
      part(kind, key, Math.round((spec.width - width) / 2) + shift, Math.round((spec.height - height) / 2) + shift);
    save({ ...spec, parts: [...spec.parts, p] }, key);
  }
  function attach(kind: ApparatusConnection["kind"], target: string) {
    const other = parts.get(target);
    if (!other || !current) return;
    const key = crypto.randomUUID();
    const c = connect(key, kind, socket(current, other), socket(other, current));
    save({ ...spec, connections: [...spec.connections, c] }, key);
  }
  function point(e: PointerEvent<SVGSVGElement>) {
    const matrix = e.currentTarget.getScreenCTM();
    return matrix && new DOMPoint(e.clientX, e.clientY).matrixTransform(matrix.inverse());
  }
  function begin(e: PointerEvent<SVGSVGElement>) {
    if (e.button !== 0 || !e.isPrimary) return;
    const key = (e.target as Element).getAttribute("data-item") ?? "";
    select(key);
    const p = parts.get(key), at = point(e);
    if (!p || !at) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: at.x - p.x, y: at.y - p.y, p };
  }
  function move(e: PointerEvent<SVGSVGElement>) {
    if (!drag.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const at = point(e);
    if (!at) return;
    const { x, y, p } = drag.current;
    setPreview(changePart(history[index], p.key, {
      x: Math.round(Math.min(spec.width - p.width / 2, Math.max(-p.width / 2, at.x - x))),
      y: Math.round(Math.min(spec.height - p.height / 2, Math.max(-p.height / 2, at.y - y))),
    }));
  }
  function end() {
    drag.current = null;
    setPreview(null);
  }

  return <ModalFrame open size="xl" ariaLabel={t("apparatus.title")} onDismiss={onClose}>
    <ModalHeader title={t("apparatus.title")} onClose={onClose} />
    <ModalBody padding="lg" className={styles.body}>
      <div className={styles.actions}>
        <strong>{t("apparatus.preset")}</strong>
        {(Object.keys(setups) as SetupName[]).map(name =>
          <Button key={name} size="sm" data-testid={"apparatus-preset-" + name}
            onClick={() => save(setups[name], "")}>{t(`apparatus.${name}`)}</Button>)}
      </div>
      <div className={styles.columns}>
        <div className={styles.palette}>
          <strong>{t("apparatus.parts")}</strong>
          {apparatusKinds.map(kind =>
            <Button key={kind} tone="ghost" data-testid={"apparatus-add-" + kind} className={styles.instrument}
              disabled={spec.parts.length >= 128} onClick={() => add(kind)}><Thumbnail kind={kind} />{t(`apparatus.${kind}`)}</Button>)}
        </div>
        <div className={styles.stage} data-testid="apparatus-stage">
          <ApparatusView spec={spec} width={spec.width} height={spec.height} />
          {!spec.parts.length && <p>{t("apparatus.empty")}</p>}
          <svg viewBox={`0 0 ${spec.width} ${spec.height}`} className={styles.handles}
            onPointerDown={begin} onPointerMove={move} onPointerUp={() => { if (preview) save(preview); end(); }}
            onLostPointerCapture={end} onPointerCancel={end}>
            {spec.parts.map(p => <rect key={p.key} data-item={p.key} data-selected={p === current}
              x={p.x} y={p.y} width={p.width} height={p.height}
              transform={`rotate(${p.angle ?? 0} ${p.x + p.width / 2} ${p.y + p.height / 2})`} />)}
            {spec.connections.map(c => <polyline key={c.key} data-item={c.key} data-selected={c === link}
              points={apparatusRoute(parts, c).map(p => p.x + "," + p.y).join(" ")} />)}
          </svg>
        </div>
        <div className={styles.inspector} data-testid="apparatus-inspector">
          {all.length > 0 && <Select aria-label={t("apparatus.edit")} variant="field" value={selected} options={all}
            onChange={select} placeholder={t("apparatus.edit")} />}
          {(current || link) && <div className={styles.actions}>
            {current && <>
              <Button size="sm" disabled={spec.parts.length >= 128} onClick={() => add(current.kind, current)}>{t("apparatus.copy")}</Button>
              <Button size="sm" onClick={() => save({ ...spec, parts: [...spec.parts.filter(p => p !== current), current] })}>{t("apparatus.front")}</Button>
            </>}
            <Button size="sm" tone="danger" onClick={() => save(removeItem(spec, selected), "")}>{t("apparatus.remove")}</Button>
          </div>}
          {current && <PartFields key={current.key} p={current} update={patch => save(changePart(spec, selected, patch))}
            options={spec.connections.length >= 256 ? [] : options.filter(o => o.value !== selected)} attach={attach} />}
          {link && <LinkFields key={link.key} link={link} options={options} spec={spec}
            update={patch => save({ ...spec, connections: spec.connections.map(c => c === link ? { ...c, ...patch } : c) })} />}
          {!current && !link && <>
            <span>{t("apparatus.guide")}</span>
            <strong>{t("apparatus.canvas")}</strong>
            <div className={styles.pair}>
              <NumberField name="width" value={spec.width} update={width => save({ ...spec, width })} />
              <NumberField name="height" value={spec.height} update={height => save({ ...spec, height })} />
            </div>
          </>}
        </div>
      </div>
      <div className={styles.row}>
        <div className={styles.actions}>
          <Button size="sm" disabled={index === 0} onClick={() => travel(index - 1)}>{t("apparatus.undo")}</Button>
          <Button size="sm" disabled={index === history.length - 1} onClick={() => travel(index + 1)}>{t("apparatus.redo")}</Button>
        </div>
        {failed && <span role="alert">{t("apparatus.error")}</span>}
        <div className={styles.actions}>
          <Button onClick={onClose}>{t("apparatus.cancel")}</Button>
          <Button tone="primary" disabled={!isApparatusSpec(spec)} data-testid="apparatus-apply"
            onClick={() => setFailed(!onApply(spec))}>{t(initial ? "apparatus.apply" : "apparatus.insert")}</Button>
        </div>
      </div>
    </ModalBody>
  </ModalFrame>;
}
