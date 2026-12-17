import { createTranslator, getAppLocale, type AppLocale } from "@/lib/i18n";
import type { MaterialItem } from "@/types/material";
import { Drawing } from "./drawing";
import { parts } from "./parts";
import { drawSetup, setups } from "./setups";

const updated = "2026-12-17T00:00:00.000Z";
type Setup = keyof typeof setups;
export type ApparatusName = Setup | keyof typeof parts;
const names = Object.keys({ ...setups, ...parts }) as ApparatusName[];
const isSetup = (key: ApparatusName): key is Setup => Object.hasOwn(setups, key);
const prefix = "official_apparatus_";

export function isApparatusMaterial(item: MaterialItem) {
  return item.source === "official" && item.id.startsWith(prefix);
}

const cache = new Map<AppLocale, MaterialItem[]>();

/** Material templates only. No custom data is attached to inserted shapes. */
export function apparatusMaterials(locale = getAppLocale()): readonly MaterialItem[] {
  const cached = cache.get(locale);
  if (cached) return cached;
  const t = createTranslator(locale, "shape");
  const alt = createTranslator(locale === "ja" ? "en" : "ja", "shape");
  const label = (id: ApparatusName) => t(`apparatus.${id}`);
  const materials = names.map((id): MaterialItem => {
    const name = label(id);
    const d = new Drawing(t("apparatus.liquid"));
    d.group(name, 0, 0, () => {
      if (isSetup(id)) drawSetup(id, d, label);
      else parts[id](d);
    });
    return {
      version: 1, source: "official", name, id: prefix + id,
      tags: [t("apparatus.title"), t(isSetup(id) ? "apparatus.preset" : "apparatus.part")],
      usage: { aliases: [id, alt(`apparatus.${id}`)] },
      transformPolicy: { scale: true },
      content: { blocks: [], overlaySnapshot: d.snapshot() },
      createdAt: updated, updatedAt: updated,
    };
  });
  cache.set(locale, materials);
  return materials;
}

export function findApparatus(name: string) {
  const normalize = (s: string) => s.trim().normalize("NFKC").toLowerCase();
  const key = normalize(name);
  return apparatusMaterials().find(item =>
    [item.name, ...(item.usage?.aliases ?? [])].some(alias => normalize(alias) === key));
}
