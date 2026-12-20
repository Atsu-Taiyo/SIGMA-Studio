import type { ChemicalStructureSpec } from "./model/chemical-structure";

type Fields = Record<string, unknown>;
const record = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const positive = (value: unknown): boolean => typeof value === "number" && Number.isFinite(value) && value > 0;
const point = (part: Fields) => Number.isFinite(part.x) && Number.isFinite(part.y);
const charge = (value: unknown) => Number.isSafeInteger(value) && value !== 0;
const condition = (value: unknown) => value === undefined || typeof value === "string";
const sides = ["top", "right", "bottom", "left"];

function validNode(node: Fields): boolean {
  if (!point(node) || typeof node.label !== "string" ||
      (node.manualLabelOrder !== undefined && node.manualLabelOrder !== true) ||
      (node.attachment !== undefined && node.attachment !== "first" && node.attachment !== "last") ||
      (node.charge !== undefined && !charge(node.charge))) return false;
  const dots = node.electrons;
  return dots === undefined || (record(dots) && sides.every(side => {
    const count = dots[side];
    return count === undefined || count === 0 || count === 1 || count === 2;
  }));
}

/** Validate the known fields in place so newer optional fields survive a read/save cycle. */
export function isChemicalStructureSpec(value: unknown): value is ChemicalStructureSpec {
  if (!record(value) || value.version !== 1 || !positive(value.width) || !positive(value.height) ||
      !Array.isArray(value.nodes) || !value.nodes.length || !Array.isArray(value.bonds)) return false;

  const keys = new Set<string>();
  function parts(list: unknown, valid: (part: Fields) => boolean): boolean {
    return Array.isArray(list) && list.every(part => {
      if (!record(part) || typeof part.key !== "string" || !part.key.trim() || keys.has(part.key)) return false;
      keys.add(part.key);
      return valid(part);
    });
  }
  if (!parts(value.nodes, validNode)) return false;
  const nodes = new Set(keys);
  const pairs = new Set<string>();
  if (!parts(value.bonds, bond => {
    const { from, to, order, inset } = bond;
    if (typeof from !== "string" || typeof to !== "string" || from === to || !nodes.has(from) || !nodes.has(to) ||
        (order !== 1 && order !== 2 && order !== 3) ||
        (bond.style !== undefined && (order !== 1 || (bond.style !== "wedge" && bond.style !== "hashed" && bond.style !== "bold"))) ||
        (inset !== undefined && (order !== 2 || (inset !== "left" && inset !== "right")))) return false;
    // Multiple strokes belong to one bond, including when the ends are reversed.
    const pair = JSON.stringify(from < to ? [from, to] : [to, from]);
    if (pairs.has(pair)) return false;
    pairs.add(pair);
    return true;
  })) return false;
  return (value.brackets === undefined || parts(value.brackets, bracket =>
    point(bracket) && positive(bracket.width) && positive(bracket.height) &&
    ((bracket.kind === "ion" && charge(bracket.charge)) ||
      (bracket.kind === "polymer" && bracket.repeat === "n")))) &&
    (value.arrows === undefined || parts(value.arrows, arrow =>
      point(arrow) && Number.isFinite(arrow.endX) && arrow.x !== arrow.endX &&
      (arrow.kind === "forward" || arrow.kind === "equilibrium") &&
      condition(arrow.above) && condition(arrow.below))) &&
    (value.pluses === undefined || parts(value.pluses, point));
}
