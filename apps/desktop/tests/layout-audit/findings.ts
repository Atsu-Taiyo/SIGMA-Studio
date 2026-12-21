import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { REPO_ROOT } from "./design-rules";

export type Severity = "high" | "medium" | "low";
export type Detector = "screen" | "box";

/** How far a measurement is from the rule, in numbers, so a reader can judge a false alarm. */
export interface Measure {
  property: string;
  /** What was measured. */
  value: number;
  /** The allowed values or the expected one. */
  expected: number[] | number;
  /** Distance from the nearest allowed value. */
  deviation: number;
  unit: "px" | "ratio" | "count";
}

export interface Rect { x: number; y: number; width: number; height: number }

export interface Occurrence {
  /** Screen name, or the box case name. */
  where: string;
  title: string;
  /** Picture of the screen (relative to the report). */
  screenshot?: string;
  /** Where to draw the mark on the picture (CSS px of the picture). */
  rect?: Rect;
  text?: string;
  measure: Measure;
}

export interface Finding {
  id: string;
  detector: Detector;
  rule: string;
  severity: Severity;
  /** What is wrong, in one sentence. */
  summary: string;
  /** What makes two findings the same bug (selector shape, minimal case shape). */
  signature: string;
  source: string;
  occurrences: Occurrence[];
  /** Box findings: the smallest material that still shows it. */
  minimal?: { material: string; model: string; seed?: number; shrinks?: number };
  /** Set by the report when the id was already listed in the known file. */
  known?: boolean;
}

/** Same rule + same signature = same id, run after run. The id never includes positions or run names. */
export function findingId(detector: Detector, rule: string, signature: string): string {
  return `${detector === "screen" ? "S" : "B"}-${rule}-${createHash("sha256").update(`${detector}\n${rule}\n${signature}`).digest("hex").slice(0, 10)}`;
}

/** Merges findings with the same id; keeps every occurrence (one per screen or case) and the worst measure first. */
export function mergeFindings(findings: Finding[]): Finding[] {
  const byId = new Map<string, Finding>();
  for (const finding of findings) {
    const seen = byId.get(finding.id);
    if (!seen) {
      byId.set(finding.id, { ...finding, occurrences: [...finding.occurrences] });
      continue;
    }
    for (const occurrence of finding.occurrences) {
      if (!seen.occurrences.some((other) => other.where === occurrence.where && other.measure.property === occurrence.measure.property && other.measure.value === occurrence.measure.value)) {
        seen.occurrences.push(occurrence);
      }
    }
    seen.minimal ??= finding.minimal;
  }
  const rank: Record<Severity, number> = { high: 0, medium: 1, low: 2 };
  return [...byId.values()]
    .map((finding) => ({ ...finding, occurrences: finding.occurrences.sort((a, b) => b.measure.deviation - a.measure.deviation) }))
    .sort((a, b) => rank[a.severity] - rank[b.severity] || b.occurrences.length - a.occurrences.length || a.id.localeCompare(b.id));
}

/** `<repo>/tmp/layout-audit/<run>`. `tmp/` is ignored by git. */
export function runDir(run = process.env.SIGMA_LAYOUT_AUDIT_RUN ?? "default"): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(run) || run.includes("..")) throw new Error(`bad run name: ${run}`);
  return path.join(REPO_ROOT, "tmp/layout-audit", run);
}

export function writePart(dir: string, name: string, findings: Finding[], extra: Record<string, unknown> = {}): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, `${name}.findings.json`), `${JSON.stringify({ ...extra, findings }, null, 2)}\n`);
}

export function readPart(dir: string, name: string): { findings: Finding[] } & Record<string, unknown> {
  const file = path.join(dir, `${name}.findings.json`);
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { findings: [] };
}

export function nearest(value: number, allowed: readonly number[]): number {
  return allowed.reduce((best, item) => Math.min(best, Math.abs(value - item)), Number.POSITIVE_INFINITY);
}

export const round = (value: number, digits = 2) => Math.round(value * 10 ** digits) / 10 ** digits;
