import type { ProbeNode, ProbeTree } from "@/features/rendering/core";
import type { TextFlowStaticBlockNode } from "../text-flow/TextFlowStaticBlock";
import type { FlowMeasurement, MeasuredBlockEntry } from "./incremental-layout";
import type { RenderUnit } from "./types";

// Keep the shell (including its collapsing margins), but release the MathLive
// descendants after the normal PageCanvas pass has read their line boxes.
export interface MeasuredText {
  height: string;
  top: number;
  nodes: ProbeNode[];
  entries: MeasuredBlockEntry[];
}

export const measuredText = new WeakMap<Element, MeasuredText>();

/** The text which an empty shell stands for. A small picture of its page still shows it. */
export interface ShellText {
  blocks: readonly TextFlowStaticBlockNode[];
  mathFractionSizing: "uniform" | "texDefault";
  headingNumbers?: Readonly<Record<string, string>>;
}
export const shellText = new WeakMap<Element, ShellText>();
export type TextMeasurements = Map<RenderUnit, Map<string, MeasuredText>>;

export function captureTextMeasurements(
  flow: HTMLElement, units: RenderUnit[], tree: ProbeTree, measurement: FlowMeasurement, zoom: number,
  previous: TextMeasurements | null,
): TextMeasurements {
  const next: TextMeasurements = new Map();
  let captured = false;
  const byId = new Map(units.map(unit => [unit.id, unit]));
  const nodes = new Map<string, ProbeNode>();
  for (const unit of tree.units) {
    for (const node of unit.nodes) nodes.set(node.id, node);
    for (const column of unit.columns ?? []) for (const node of column.nodes) nodes.set(node.id, node);
  }
  const origin = flow.getBoundingClientRect().top;
  for (const unit of units) {
    const saved = previous?.get(unit);
    if (saved) next.set(unit, saved);
  }
  for (const shell of flow.querySelectorAll<HTMLElement>("[data-measure-text]")) {
    const parent = shell.closest<HTMLElement>("[data-flow-unit-id]");
    const unit = byId.get(parent?.dataset.flowUnitId ?? "");
    if (!unit || !parent) continue;
    const rect = shell.getBoundingClientRect();
    const top = (rect.top - origin) / zoom;
    const dy = Number(parent.dataset.flowDy ?? 0);
    const blocks = Array.from(shell.querySelectorAll<HTMLElement>(".ProseMirror > [data-sigma-doc-id]"));
    const entries: MeasuredBlockEntry[] = [];
    for (const el of shell.querySelectorAll<HTMLElement>("[data-sigma-doc-id]")) {
      const block = measurement.rects.get(el.dataset.sigmaDocId!);
      if (block) entries.push({ block, isFlowUnit: el.parentElement?.classList.contains("ProseMirror") === true });
    }
    const shellNodes = blocks.map(el => nodes.get(el.dataset.sigmaDocId!));
    if (!shellNodes.every((node): node is ProbeNode => !!node)) continue;
    captured = true;
    if (!next.has(unit) || next.get(unit) === previous?.get(unit)) next.set(unit, new Map(next.get(unit)));
    next.get(unit)!.set(shell.dataset.measureText!, {
      height: `${rect.height / zoom}px`, top: top - dy, nodes: shellNodes,
      entries: entries.map(entry => shiftEntry(entry, -top)),
    });
  }
  return captured || !previous ? next : previous;
}

export function shiftEntry(entry: MeasuredBlockEntry, dy: number): MeasuredBlockEntry {
  const { block } = entry;
  return { ...entry, block: { ...block, top: block.top + dy,
    lines: block.lines?.map(line => ({ ...line, top: line.top + dy })),
  } };
}

export function shiftProbe(node: ProbeNode, dy: number): ProbeNode {
  if (dy === 0) return node;
  const shift = <T extends { top: number; bottom: number }>(rect: T) =>
    ({ ...rect, top: rect.top + dy, bottom: rect.bottom + dy });
  return { ...node, rect: shift(node.rect), ink: node.ink.map(shift), chrome: node.chrome.map(shift),
    innerBreaks: node.innerBreaks?.map(b => ({ top: b.top + dy, contentEnd: b.contentEnd + dy })),
  };
}

// A scaled DOMRect divided by the zoom can be slightly smaller than its
// CSS box. Feeding that value back as a shell height or a formula width
// rounds down again at layout and the loss accumulates through the book.
// Read at the same 1:1 scale as PDF. Only the paint transform changes,
// synchronously, and it is restored even when the pass has to wait for fonts.
export function atPaperScale<T>(flow: HTMLElement | null, measure: () => T): T {
  const stack = flow?.closest<HTMLElement>(".page-stack");
  if (!stack) return measure();
  const previous = stack.style.transform;
  try {
    stack.style.transform = "scale(1)";
    return measure();
  } finally {
    stack.style.transform = previous;
  }
}
