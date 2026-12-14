import type { SigmaDocument } from "@/features/document";

/** An empty destination for concurrent inserts belongs to the shared state only.
 * Do not drop extension data, or write this output projection back to the editor. */
export function omitEmptyOutputOverlays(document: SigmaDocument): SigmaDocument {
  const layout = document.pageLayout;
  if (!layout) return document;
  let output = layout;
  for (const region of ["body", "header", "footer"] as const) {
    const parent = region === "body" ? layout : layout[region];
    const snapshot = parent?.overlay?.overlaySnapshot;
    if (!snapshot || snapshot.shapes.length || snapshot.extensions || Object.keys(snapshot.assets).length) continue;
    output = region === "body"
      ? { ...output, overlay: undefined }
      : { ...output, [region]: { ...parent, overlay: undefined } };
  }
  return output === layout ? document : { ...document, pageLayout: output };
}
