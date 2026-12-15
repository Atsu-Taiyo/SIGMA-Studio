import type { SigmaDocument } from "@/features/document";

// Read support ships first. Remove this restriction only after the sharing
// service accepts the schema on both synchronization and proposal approval.
export const CHEMISTRY_UNSUPPORTED = "CHEMICAL_STRUCTURE_SHARING_UNSUPPORTED";

export function hasUnsupportedFigures(document: SigmaDocument): boolean {
  const layout = document.pageLayout;
  return [layout?.overlay, layout?.header?.overlay, layout?.footer?.overlay].some(overlay =>
    overlay?.overlaySnapshot?.shapes.some(shape => shape.type === "chemicalStructureShape"));
}

export function assertShareableFigures(document: SigmaDocument): void {
  if (hasUnsupportedFigures(document)) throw new Error(CHEMISTRY_UNSUPPORTED);
}

export function isUnsupportedFigureError(error: unknown): boolean {
  return error instanceof Error && error.message.includes(CHEMISTRY_UNSUPPORTED);
}
