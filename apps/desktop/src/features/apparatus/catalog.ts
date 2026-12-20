import { createTranslator, getAppLocale, type AppLocale } from "@/lib/i18n";
import type { MaterialItem } from "@/types/material";
import { Drawing } from "./drawing";
import { particles } from "./particles";
import { parts } from "./parts";
import { drawSetup, setups } from "./setups";

const updated = "2026-12-20T00:00:00.000Z";
type Setup = keyof typeof setups;
export type ApparatusName = Setup | keyof typeof particles | keyof typeof parts;
const names = Object.keys({ ...setups, ...parts, ...particles }) as ApparatusName[];
const isSetup = (key: ApparatusName): key is Setup => Object.hasOwn(setups, key);
const isParticle = (key: ApparatusName): key is keyof typeof particles => Object.hasOwn(particles, key);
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
      if (isSetup(id)) drawSetup(id, d, label, key => t(`apparatusCaption.${key}`));
      else if (isParticle(id)) particles[id](d);
      else parts[id](d);
    });
    return {
      version: 1, source: "official", name, id: prefix + id,
      tags: [t("apparatus.title"), t(isSetup(id) ? "apparatus.preset" : isParticle(id) ? "apparatus.particle" : "apparatus.part")],
      usage: { aliases: [id, alt(`apparatus.${id}`)], useCases: [t, alt].flatMap(tr => tr(`apparatusSearch.${id}`).split("|")) },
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
  const items = apparatusMaterials();
  const exact = items.find(item =>
    [item.name, ...(item.usage?.aliases ?? [])].some(alias => normalize(alias) === key));
  if (exact) return exact;
  const matches = items.filter(item => item.usage?.useCases?.some(term => normalize(term) === key));
  return matches.length === 1 ? matches[0] : undefined;
}
