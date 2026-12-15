import { CIRCLED_NUMBER_MAX, circledNumberValue, type ListNode } from "@/features/document";
import { readBraceGroup } from "./scanner";

type Numbering = Pick<ListNode, "start" | "markerStyle">;

/** enumitem の `label=(\alph*)` などを、行頭の `(a)` 入力と同じマーカー形式へ。 */
const PAREN_COUNTER_MARKER_STYLES: Record<string, NonNullable<ListNode["markerStyle"]>> = {
  alph: "parenLowerAlpha",
  Alph: "parenUpperAlpha",
  roman: "parenLowerRoman",
  Roman: "parenUpperRoman",
};

/** 丸数字の番号: `①`、`\textcircled{3}`、`\maru{3}` (本文の丸数字と同じ 2 つの命令)。㊿ より大きい番号は丸数字にしない。 */
const CIRCLED_COMMAND_LABEL = /^\\(?:textcircled|maru)\s*\{\s*([1-9]\d*)\s*\}$/;

export function readNumericItemLabel(label: string | undefined): Numbering | null {
  const text = label?.trim();
  const circled = text ? circledNumberValue(text) ?? Number(text.match(CIRCLED_COMMAND_LABEL)?.[1]) : Number.NaN;
  if (Number.isSafeInteger(circled) && circled > 0 && circled <= CIRCLED_NUMBER_MAX) {
    return { start: circled, markerStyle: "circled" };
  }
  const paren = text?.match(/^\(([1-9]\d*)\)$/);
  const decimal = text?.match(/^([1-9]\d*)\.$/);
  const number = Number(paren?.[1] ?? decimal?.[1]);
  return Number.isSafeInteger(number) && number > 0
    ? { start: number, markerStyle: paren ? "paren" : "decimal" }
    : null;
}

/** Read enumitem keys without splitting commas or closing brackets inside brace groups. */
export function readListOptions(option: string | undefined): Numbering {
  if (!option) return {};
  const parts: string[] = [];
  let start = 0;
  for (let index = 0; index < option.length; index += 1) {
    if (option[index] === "{") {
      const group = readBraceGroup(option, index);
      if (group) index = group.endIndex - 1;
    } else if (option[index] === ",") {
      parts.push(option.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(option.slice(start));
  const result: Numbering = {};
  for (const part of parts) {
    const match = part.trim().match(/^(label|start)\s*=\s*([\s\S]*)$/);
    if (!match) continue;
    const raw = match[2].trim();
    const group = readBraceGroup(raw, 0);
    const value = group?.endIndex === raw.length ? group.value.trim() : raw;
    if (match[1] === "start" && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value))) result.start = Number(value);
    if (match[1] === "label" && /^\(\\arabic\*\)$/.test(value)) result.markerStyle = "paren";
    if (match[1] === "label" && /^\\arabic\*\.$/.test(value)) result.markerStyle = "decimal";
    if (match[1] === "label" && /^\\(?:textcircled|maru)\s*\{\s*\\arabic\*\s*\}$/.test(value)) result.markerStyle = "circled";
    const parenCounter = match[1] === "label" ? value.match(/^\(\\(alph|Alph|roman|Roman)\*\)$/)?.[1] : undefined;
    if (parenCounter) result.markerStyle = PAREN_COUNTER_MARKER_STYLES[parenCounter];
  }
  return result;
}
