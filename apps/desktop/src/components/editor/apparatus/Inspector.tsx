import { useId, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Select, type SelectOption } from "@/components/ui/Select";
import { Switch } from "@/components/ui/settings/Switch";
import { instruments } from "@/features/apparatus/catalog";
import type { ApparatusConnection, ApparatusPart, ApparatusPoint, ApparatusSpec } from "@/features/document";
import { apparatusLimits } from "@/features/document/apparatus-validation";
import { useT } from "@/lib/i18n/react";
import { ColorPalette } from "../ColorPalette";
import { SettingsNumberField } from "../SettingsNumberField";
import styles from "./Apparatus.module.css";

type Numeric = keyof typeof apparatusLimits | "x" | "y" | "width" | "height" | "labelX" | "labelY";

export function NumberField({ name, value, update, percent }: {
  name: Numeric; value: number; update: (v: number) => void; percent?: boolean;
}) {
  const id = useId();
  const t = useT("shape");
  const [min, max] = percent ? [0, 100] : name === "width" || name === "height" ? [1, 10000] :
    name === "x" || name === "y" || name === "labelX" || name === "labelY" ? [-20000, 20000] : apparatusLimits[name];
  return <SettingsNumberField id={id} label={t(`apparatus.${name}`)} value={value} min={min} max={max}
    decimals={2} integer={["ticks", "bubbles", "chips", "holes"].includes(name)} onChange={update} />;
}

export function TextField({ name, value, update }: {
  name: "label" | "material" | "reading"; value?: string; update: (v: string) => void;
}) {
  const t = useT("shape");
  return <label className={styles.field}>{t(`apparatus.${name}`)}
    <input type="text" maxLength={160} value={value ?? ""} onChange={e => update(e.target.value)} />
  </label>;
}

type LinkKind = ApparatusConnection["kind"];

export function PartFields({ p, update, options, attach }: {
  p: ApparatusPart; update: (patch: Partial<ApparatusPart>) => void;
  options: SelectOption[]; attach: (kind: LinkKind, target: string) => void;
}) {
  const t = useT("shape");
  const [target, setTarget] = useState("");
  const dest = options.find(o => o.value === target)?.value ?? options[0]?.value;
  const defaults: Partial<ApparatusPart> = instruments[p.kind];
  const right = p.kind === "uTube" || (p.kind === "cell" && p.divider);
  const offset = p.labelOffset ?? { x: 0, y: p.height / 2 + 17 };
  const reverse = p.kind === "source" ? "reversePolarity" : p.kind === "condenser" ? "reverseWater" : "reverse";
  return <>
    <div className={styles.pair}>
      {(["x", "y", "width", "height", "angle"] as const).map(name =>
        <NumberField key={name} name={name} value={p[name] ?? 0} update={v => update({ [name]: v })} />)}
    </div>
    <TextField name="label" value={p.label} update={label => update({ label })} />
    {p.label && <div className={styles.pair}>
      <NumberField name="labelX" value={offset.x} update={x => update({ labelOffset: { ...offset, x } })} />
      <NumberField name="labelY" value={offset.y} update={y => update({ labelOffset: { ...offset, y } })} />
    </div>}
    {(["material", "reading"] as const).map(name => name in defaults &&
      <TextField key={name} name={name} value={p[name]} update={v => update({ [name]: v })} />)}
    {(["divider", "reverse", "voltmeter", "conical", "spout", "marked", "capped", "sediment",
       "meniscus", "open", "drop", "deposit"] as const).map(name => {
      if (!(name in defaults)) return null;
      const label = t(`apparatus.${name === "reverse" ? reverse : name}`);
      return <div className={styles.row} key={name}>{label}
        <Switch label={label} checked={!!p[name]} onCheckedChange={v => update({ [name]: v })} />
      </div>;
    })}
    <div className={styles.pair}>
      {(Object.keys(apparatusLimits) as (keyof typeof apparatusLimits)[]).map(name => name in defaults &&
        (name !== "rightLevel" || right) && <NumberField key={name} name={name} value={p[name] ?? 0}
          update={v => update({ [name]: v })} />)}
    </div>
    {"level" in defaults && <>
      <div className={styles.field}>{t("apparatus.pattern")}
        <Select variant="field" aria-label={t("apparatus.pattern")} value={p.pattern ?? "hatch"}
          options={(["hatch", "dots", "plain"] as const).map(value => ({ value, label: t(`apparatus.${value}`) }))}
          onChange={value => update({ pattern: value as ApparatusPart["pattern"] })} />
      </div>
      {(["color", "rightColor"] as const).map(name => (name === "color" || right) &&
        <details key={name}><summary>{t(`apparatus.${name}`)}</summary>
          <ColorPalette value={p[name] ?? null} allowTransparent transparentLabel={t("apparatus.clear")}
            onChange={v => update({ [name]: v ?? undefined })} />
        </details>)}
    </>}
    {dest && <div className={styles.field}>{t("apparatus.connect")}
      <Select variant="field" aria-label={t("apparatus.target")} value={dest} options={options} onChange={setTarget} />
      <div className={styles.actions}>
        {(["wire", "tube", "clamp"] as const).map(kind => <Button size="sm" key={kind}
          onClick={() => attach(kind, dest)}>{t(`apparatus.${kind === "clamp" ? "grip" : kind}`)}</Button>)}
      </div>
    </div>}
  </>;
}

export function LinkFields({ link, spec, options, update }: {
  link: ApparatusConnection; spec: ApparatusSpec; options: SelectOption[]; update: (patch: Partial<ApparatusConnection>) => void;
}) {
  const t = useT("shape");
  const via = link.via ?? [];
  function bend(index: number, patch: Partial<ApparatusPoint>) {
    update({ via: via.map((v, i) => i === index ? { ...v, ...patch } : v) });
  }
  return <>
    <TextField name="label" value={link.label} update={label => update({ label })} />
    <span>{t("apparatus.origin")}</span>
    {(["from", "to"] as const).map(name => {
      const at = link[name];
      const set = (patch: Partial<typeof at>) => update({ [name]: { ...at, ...patch } });
      return <div key={name} className={styles.field}>{t(`apparatus.${name}`)}
        <Select variant="field" aria-label={t(`apparatus.${name}`)} value={at.part}
          options={options.filter(o => o.value !== link[name === "from" ? "to" : "from"].part)}
          onChange={part => set({ part })} />
        <div className={styles.pair}>
          <NumberField name="x" percent value={100 * at.u} update={v => set({ u: v / 100 })} />
          <NumberField name="y" percent value={100 * at.v} update={v => set({ v: v / 100 })} />
        </div>
      </div>;
    })}
    {via.map((v, i) => <div key={i} className={styles.field}>
      <div className={styles.row}>{t("apparatus.bend")} {i + 1}
        <Button size="sm" tone="danger" onClick={() => update({ via: via.length > 1 ? via.filter((_, j) => i !== j) : undefined })}>
          {t("apparatus.remove")}
        </Button>
      </div>
      <div className={styles.pair}>
        <NumberField name="x" value={v.x} update={x => bend(i, { x })} />
        <NumberField name="y" value={v.y} update={y => bend(i, { y })} />
      </div>
    </div>)}
    <Button size="sm" disabled={via.length >= 32}
      onClick={() => update({ via: [...via, { x: spec.width / 2, y: spec.height / 2 }] })}>{t("apparatus.via")}</Button>
  </>;
}
