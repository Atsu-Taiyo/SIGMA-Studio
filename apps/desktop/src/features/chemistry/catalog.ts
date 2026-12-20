import type { ChemicalStructureSpec } from "@/features/document";
import { chemicalNames } from "@/lib/i18n/dictionaries/chemical-names";
import { orientGroups } from "./group-orientation";
import { haworth } from "./haworth";
import { chain, diagram, hydride, polymer, ring, sugar } from "./structures";

export interface ChemicalTemplate {
  id: keyof typeof chemicalNames;
  /** PubChem compound identifier. Polymers use a single repeat unit instead. */
  cid: number | null;
  formula: string;
  charge: number;
  spec: ChemicalStructureSpec;
}

function entry(id: ChemicalTemplate["id"], cid: number | null, formula: string, spec: ChemicalStructureSpec, charge = 0): ChemicalTemplate {
  return { id, cid, formula, charge, spec: orientGroups(spec) };
}

const carbonyl = (groups: string[], at: number) => chain(groups, [], [[at, "O", 2]]);
const ion = (symbol: string, charge: number) => diagram(84, 60, [[symbol, 30, 32, { charge }]]);

// Formula and charge are reference values, never inferred from the drawing.
// See docs/chemical-templates.md for sources and the notation used here.
export const chemicalTemplates = [
  entry("methane", 297, "CH4", hydride("C", 4)),
  entry("ethane", 6324, "C2H6", chain(["CH3", "CH3"])),
  entry("propane", 6334, "C3H8", chain(["CH3", "CH2", "CH3"])),
  entry("butane", 7843, "C4H10", chain(["CH3", "CH2", "CH2", "CH3"])),
  entry("isobutane", 6360, "C4H10", chain(["CH3", "CH", "CH3"], [], [[1, "CH3"]])),
  entry("pentane", 8003, "C5H12", chain(["CH3", "CH2", "CH2", "CH2", "CH3"])),
  entry("hexane", 8058, "C6H14", chain(["CH3", "CH2", "CH2", "CH2", "CH2", "CH3"])),
  entry("cyclohexane", 8078, "C6H12", ring(undefined, undefined, 2, true)),
  entry("glucoseChair", 64689, "C6H12O6", diagram(480, 290,
    [["CH", 332, 176], ["CH", 245, 151], ["CH", 148, 194], ["CH", 80, 91], ["CH", 162, 114], ["O", 267, 70],
      ["OH", 410, 139], ["OH", 284, 227], ["OH", 57, 175], ["OH", 26, 144], ["CH2OH", 136, 32]],
    [[0,1],[1,2],[2,3],[3,4],[4,5],[5,0],[0,6],[1,7],[2,8],[3,9],[4,10]])),
  entry("chair", 8078, "C6H12", diagram(340, 160,
    [["CH2", 20, 30], ["CH2", 95, 100], ["CH2", 205, 80], ["CH2", 285, 130], ["CH2", 230, 36], ["CH2", 115, 56]],
    [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 0]])),
  entry("ethene", 6325, "C2H4", chain(["CH2", "CH2"], [2])),
  entry("propene", 8252, "C3H6", chain(["CH2", "CH", "CH3"], [2])),
  entry("butene", 7844, "C4H8", chain(["CH2", "CH", "CH2", "CH3"], [2])),
  entry("ethyne", 6326, "C2H2", chain(["H", "C", "C", "H"], [1, 3, 1])),
  entry("propyne", 6335, "C3H4", chain(["CH3", "C", "C", "H"], [1, 3, 1])),
  entry("methanol", 887, "CH4O", chain(["CH3", "OH"])),
  entry("ethanol", 702, "C2H6O", chain(["CH3", "CH2", "OH"])),
  entry("ethanolExpanded", 702, "C2H6O", chain(["H", "C", "C", "O", "H"], [], [[1, "H"], [1, "H", 1, true], [2, "H"], [2, "H", 1, true]])),
  entry("propanol", 1031, "C3H8O", chain(["CH3", "CH2", "CH2", "OH"])),
  entry("isopropanol", 3776, "C3H8O", chain(["CH3", "CH", "CH3"], [], [[1, "OH"]])),
  entry("butanol", 263, "C4H10O", chain(["CH3", "CH2", "CH2", "CH2", "OH"])),
  entry("glycol", 174, "C2H6O2", chain(["CH2", "CH2"], [], [[0, "OH"], [1, "OH"]])),
  entry("glycerol", 753, "C3H8O3", chain(["CH2", "CH", "CH2"], [], [[0, "OH"], [1, "OH"], [2, "OH"]])),
  entry("dimethylEther", 8254, "C2H6O", chain(["CH3", "O", "CH3"])),
  entry("diethylEther", 3283, "C4H10O", chain(["CH3", "CH2", "O", "CH2", "CH3"])),
  entry("formaldehyde", 712, "CH2O", carbonyl(["H", "C", "H"], 1)),
  entry("acetaldehyde", 177, "C2H4O", carbonyl(["CH3", "C", "H"], 1)),
  entry("propanal", 527, "C3H6O", carbonyl(["CH3", "CH2", "C", "H"], 2)),
  entry("acetone", 180, "C3H6O", carbonyl(["CH3", "C", "CH3"], 1)),
  entry("butanone", 6569, "C4H8O", carbonyl(["CH3", "C", "CH2", "CH3"], 1)),
  entry("formicAcid", 284, "CH2O2", carbonyl(["H", "C", "OH"], 1)),
  entry("aceticAcid", 176, "C2H4O2", carbonyl(["CH3", "C", "OH"], 1)),
  entry("propionicAcid", 1032, "C3H6O2", carbonyl(["CH3", "CH2", "C", "OH"], 2)),
  entry("butyricAcid", 264, "C4H8O2", carbonyl(["CH3", "CH2", "CH2", "C", "OH"], 3)),
  entry("oxalicAcid", 971, "C2H2O4", chain(["C", "C", "OH"], [], [[0, "O", 2], [0, "OH", 1, true], [1, "O", 2]])),
  entry("lacticAcid", 612, "C3H6O3", chain(["CH3", "CH", "COOH"], [], [[1, "OH"]])),
  entry("methylFormate", 7865, "C2H4O2", carbonyl(["H", "C", "O", "CH3"], 1)),
  entry("ethylFormate", 8025, "C3H6O2", carbonyl(["H", "C", "O", "CH2", "CH3"], 1)),
  entry("methylAcetate", 6584, "C3H6O2", carbonyl(["CH3", "C", "O", "CH3"], 1)),
  entry("ethylAcetate", 8857, "C4H8O2", carbonyl(["CH3", "C", "O", "CH2", "CH3"], 1)),
  entry("vinylAcetate", 7904, "C4H6O2", chain(["CH3", "C", "O", "CH", "CH2"], [1, 1, 1, 2], [[1, "O", 2]])),
  entry("benzene", 241, "C6H6", ring()),
  entry("phenol", 996, "C6H6O", ring("OH")),
  entry("toluene", 1140, "C7H8", ring("CH3")),
  entry("aniline", 6115, "C6H7N", ring("NH2")),
  entry("benzoicAcid", 243, "C7H6O2", ring("COOH")),
  entry("salicylicAcid", 338, "C7H6O3", ring("COOH", "OH")),
  entry("aspirin", 2244, "C9H8O4", ring("COOH", "acetoxy")),
  entry("benzaldehyde", 240, "C7H6O", ring("CHO")),
  entry("chlorobenzene", 7964, "C6H5Cl", ring("Cl")),
  entry("orthoXylene", 7237, "C8H10", ring("CH3", "CH3")),
  entry("metaXylene", 7929, "C8H10", ring("CH3", "CH3", 3)),
  entry("paraXylene", 7809, "C8H10", ring("CH3", "CH3", 4)),
  entry("glycine", 750, "C2H5NO2", chain(["CH2", "COOH"], [], [[0, "NH2"]])),
  entry("alanine", 5950, "C3H7NO2", chain(["CH3", "CH", "COOH"], [], [[1, "NH2"]])),
  entry("serine", 5951, "C3H7NO3", chain(["CH2", "CH", "COOH"], [], [[0, "OH"], [1, "NH2"]])),
  entry("glucose", 5793, "C6H12O6", sugar("RLRR")),
  entry("alphaGlucose", 79025, "C6H12O6", haworth("alphaGlucose")),
  entry("betaGlucose", 64689, "C6H12O6", haworth("betaGlucose")),
  entry("fructose", 439709, "C6H12O6", haworth("fructose")),
  entry("sucrose", 5988, "C12H22O11", haworth("sucrose")),
  entry("maltose", 6255, "C12H22O11", haworth("maltose")),
  entry("cellulose", null, "C6H10O5", haworth("cellulose")),
  entry("galactose", 6036, "C6H12O6", sugar("RLLR")),
  entry("polyethylene", null, "C2H4", polymer()),
  entry("polypropylene", null, "C3H6", polymer("CH3")),
  entry("pvc", null, "C2H3Cl", polymer("Cl")),
  entry("hydrogen", 783, "H2", chain(["H", "H"])),
  entry("oxygen", 977, "O2", chain(["O", "O"], [2])),
  entry("nitrogen", 947, "N2", chain(["N", "N"], [3])),
  entry("chlorine", 24526, "Cl2", chain(["Cl", "Cl"])),
  entry("hydrogenChloride", 313, "HCl", chain(["H", "Cl"])),
  entry("water", 962, "H2O", chain(["H", "O", "H"])),
  entry("ammonia", 222, "NH3", hydride("N", 3)),
  entry("carbonDioxide", 280, "CO2", chain(["O", "C", "O"], [2, 2])),
  entry("peroxide", 784, "H2O2", chain(["H", "O", "O", "H"])),
  entry("hydrogenSulfide", 402, "H2S", chain(["H", "S", "H"])),
  entry("cyanide", 768, "HCN", chain(["H", "C", "N"], [1, 3])),
  entry("ammonium", 223, "NH4", hydride("N", 4, false, 1), 1),
  entry("hydroxide", 961, "OH", hydride("O", 1, false, -1), -1),
  entry("chloride", 312, "Cl", ion("Cl", -1), -1),
  entry("sodium", 923, "Na", ion("Na", 1), 1),
  entry("potassium", 813, "K", ion("K", 1), 1),
  entry("magnesium", 888, "Mg", ion("Mg", 2), 2),
  entry("calcium", 271, "Ca", ion("Ca", 2), 2),
  entry("waterDots", 962, "H2O", hydride("O", 2, true)),
  entry("hydroxideDots", 961, "OH", hydride("O", 1, true, -1), -1),
  entry("ammoniaDots", 222, "NH3", hydride("N", 3, true)),
  entry("methaneDots", 297, "CH4", hydride("C", 4, true)),
  entry("ammoniumDots", 223, "NH4", hydride("N", 4, true, 1), 1),
];

export function templateName(item: ChemicalTemplate, locale: "ja" | "en") {
  return chemicalNames[item.id][locale === "ja" ? 0 : 1];
}

function normalize(text: string) {
  return text.normalize("NFKC").toLowerCase().replace(/[−‐]/gu, "-").replace(/\s/gu, "")
    .replace(/[\u3041-\u3096]/gu, c => String.fromCharCode(c.charCodeAt(0) + 96));
}

const index = chemicalTemplates.map(item => ({
  item, keys: [...chemicalNames[item.id], item.formula].map(normalize),
}));

/** Exact names first so phenol and salicylic acid cannot lose to longer derivatives. */
export function searchChemicalTemplates(input: string, { exactOnly = false } = {}) {
  const query = normalize(input);
  if (!query) return chemicalTemplates;
  const exact: ChemicalTemplate[] = [];
  const partial: ChemicalTemplate[] = [];
  for (const { item, keys } of index) {
    if (keys.includes(query)) exact.push(item);
    else if (!exactOnly && keys.some(key => key.includes(query))) partial.push(item);
  }
  return [...exact, ...partial];
}
