import { z } from "zod";
import { collectIds } from "@/features/collaboration/model/shared-document";
import { isObject, type ObjectValue, type Value } from "@/features/collaboration/model/value";
import type { SigmaDocument } from "@/features/document";
import type { ProposalMergeReport } from "@/lib/ai/proposal-merge-basis";

// A merge path can contain arbitrary document keys. Public diagnostics are identifiers
// and known field names only, never raw paths, text, or either of the competing values.
const FieldSchema = z.enum([
  "frame.paddingPx.left", "frame.paddingPx.right", "frame.paddingPx.top", "frame.paddingPx.bottom",
  "frame", "frame.paddingPx", "frame.borderWidthPx", "frame.borderStyle", "fontSizePt", "alignment", "other",
]);
const TARGET_ID = /^[A-Za-z0-9_-]{1,120}$/u;
export const ConflictSchema = z.object({ targetId: z.string().regex(TARGET_ID).optional(), field: FieldSchema });
export type FieldConflict = z.infer<typeof ConflictSchema>;

/**
 * The existing replay has already compared base/current/proposed. Its overlap paths
 * include concurrent insertions in an inline run (both kept) as well as divergent
 * scalar writes (one dropped). Match them against the actual merged fields, not a
 * parser for arbitrary ids. Only visit edited units, and only on a reported overlap.
 * Removing a whole optional frame/padding setting restores defaults, not explicit 0.
 */
export function fieldConflicts(document: SigmaDocument, report: ProposalMergeReport): FieldConflict[] {
  if (!report.overlaps.length && !report.editBeatsDelete.length) return [];
  const paths = new Set([...report.overlaps, ...report.editBeatsDelete]);
  const units = collectIds(document as unknown as ObjectValue);
  const result: FieldConflict[] = [];
  function visit(value: Value, path: string, targetId: string) {
    if (paths.has(path)) {
      const field = FieldSchema.options.find((name) => path.endsWith("." + name)) ?? "other";
      if (value === null || typeof value !== "object" || field === "frame" || field === "frame.paddingPx") {
        result.push({ ...(TARGET_ID.test(targetId) ? { targetId } : {}), field });
      }
    }
    if (Array.isArray(value)) {
      value.forEach((child, index) => {
        const id = isObject(child) && typeof child.id === "string" ? child.id : undefined;
        visit(child, id ? `${path}[#${id}]` : `${path}[${index}]`, id ?? targetId);
      });
    } else if (isObject(value)) {
      for (const [key, child] of Object.entries(value)) visit(child, `${path}.${key}`, targetId);
    }
  }
  for (const id of report.humanEditedUnits) {
    const unit = units.get(id);
    if (unit) visit(unit, "#" + id, id);
  }
  return result;
}
