import type { OverlayChemicalStructureShape } from "@/features/document";

export const methanol: OverlayChemicalStructureShape = {
  id: "source_chemistry", type: "chemicalStructureShape", x: 20, y: 30,
  props: { w: 120, h: 60, spec: {
    version: 1, width: 120, height: 60,
    nodes: [{ key: "a", x: 25, y: 30, label: "H3C", attachment: "last" }, { key: "b", x: 90, y: 30, label: "OH" }],
    bonds: [{ key: "ab", from: "a", to: "b", order: 1 }],
  } },
};

/** Shared by editor, viewer, saved PDF and LuaLaTeX checks. SVG arrows have no text. */
export const CHEMISTRY_CASES = [
  ["H2O", "H2O"],
  ["SO4^2-", "SO42−"],
  ["Fe^3+", "Fe3+"],
  ["[Cu(NH3)4]^2+", "[Cu(NH3)4]2+"],
  ["^{14}_{6}C", "614C"],
  ["CuSO4.5H2O", "CuSO4⋅5H2O"],
  ["2H2 + O2 -> 2H2O", "2H2+O22H2O"],
  ["N2 + 3H2 <=> 2NH3", "N2+3H22NH3"],
  ["2H2O2 ->[MnO2][加熱] 2H2O + O2 ^", "2H2O2加熱MnO22H2O+O2↑"],
  ["Ag+(aq) + Cl-(aq) -> AgCl(s) v", "Ag+(aq)+Cl−(aq)AgCl(s)↓"],
  ["2H2(g) + O2(g) -> 2H2O(l)", "2H2(g)+O2(g)2H2O(l)"],
  ["CaCO3 ->[\\Delta] CaO + CO2 ^", "CaCO3ΔCaO+CO2↑"],
  ["Fe^3+ + e- -> Fe^2+", "Fe3++e−Fe2+"],
].map(([body, text]) => ({ tex: "\\ce{" + body + "}", text, arrows: body.includes("<=>") ? 2 : Number(body.includes("->")) }));

export const CHEMISTRY = CHEMISTRY_CASES.map(({ tex }) => tex);

/** Discard the invisible struts mhchem uses to line up subscripts and charges. */
export function visibleFormulaText(element: Element): string {
  const copy = element.cloneNode(true) as Element;
  copy.querySelectorAll("span").forEach(span => {
    if (span.style.opacity === "0" || span.style.color === "transparent") span.remove();
  });
  return (copy.textContent ?? "").replace(/[\s\u200b]/g, "");
}

export const apparatusReactions = [
  { tex: "\\ce{Cu^2+ + 2e- -> Cu}", text: "Cu2++2e−Cu" },
  { tex: "\\ce{Zn -> Zn^2+ + 2e-}", text: "ZnZn2++2e−" },
  { tex: "\\ce{H2SO4 (aq)}", text: "H2SO4(aq)" },
  { tex: "\\ce{2H2 + O2 -> 2H2O}", text: "2H2+O22H2O" },
];
