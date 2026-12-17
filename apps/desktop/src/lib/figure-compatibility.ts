import { isBaseOverlaySnapshot, type OverlayShape, type SigmaDocument } from "@/features/document";
import type { SigmaDocumentRecoveryIssue } from "@/lib/sigma-doc-schema";

// Exhaustive against the model, independent of shape props and of insertion/preview flags.
// The shared schema must still reject these shapes. Only local readers offer a partial view.
const knownTypes = {
  group: true, geo: true, arc: true, arrow: true, line: true, text: true, image: true, callout: true,
  graph2dShape: true, graph3dShape: true, chemicalStructureShape: true, apparatusShape: true, tableShape: true, chartShape: true,
} satisfies Record<OverlayShape["type"], true>;

function unknownType(type: unknown): boolean {
  return typeof type === "string" && type.trim() !== "" && !Object.hasOwn(knownTypes, type);
}

export function classifyFigureIssues(issues: SigmaDocumentRecoveryIssue[]) {
  const recoveryIssues = issues.filter(issue => issue.kind !== "overlayShape" || !unknownType(issue.type));
  return recoveryIssues.length === issues.length ? { recoveryIssues }
    : { recoveryIssues, readOnlyReason: "unsupported-figures" as const };
}

// Check the *stored* document before replacing it, even if the caller never loaded it.
// No full schema parse on the autosave path.
export function hasUnknownFigures(value: unknown): boolean {
  const layout = (value as SigmaDocument | null)?.pageLayout;
  return [layout?.overlay, layout?.header?.overlay, layout?.footer?.overlay].some(overlay => {
    const snapshot = overlay?.overlaySnapshot;
    return isBaseOverlaySnapshot(snapshot) && snapshot.shapes.some(shape => unknownType(shape?.type));
  });
}

export function parseStoredJson(text: string): unknown {
  try { return JSON.parse(text); }
  catch { return null; }
}

// The imported original stays opaque. Only the new library identity and filename change.
// It must pass recovery again on every open, including after upgrading the application.
export function importedFigureSource(source: string, view: SigmaDocument): string {
  const original = JSON.parse(source);
  if (!hasUnknownFigures(original)) throw new Error("Expected an unsupported figure");
  return JSON.stringify({
    ...original, docId: view.docId, updatedAt: view.updatedAt,
    metadata: { ...original.metadata, title: view.metadata.title },
  });
}
