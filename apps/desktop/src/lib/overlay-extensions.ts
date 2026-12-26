import type { OverlayExtensions, SigmaDocument } from "@/features/document";
import { withBodyShapes } from "@/lib/notebook-ink";

/*
 * What a note keeps beside its figures and its text, under a name of its own: the extension data of the figure layer
 * (`OverlaySnapshot.extensions`, docs/sigma-doc-schema.md). Every reader of SigmaDoc 2.0 keeps it as it is and saves it
 * back, also one which does not know the name. Each name has one map of rows. In a shared note every row is an entry of its
 * own, so two devices which each add one keep both, as long as the map is there: made by both at the same moment, only one
 * of the two maps stays. No row has an `id`, which the shared model would take for a thing of its own.
 */

type Rows = Readonly<Record<string, unknown>>;
const NONE: Rows = {};

/** The rows under `name`: the same object as long as nothing in them changes. */
export function extensionOf(doc: SigmaDocument, name: string): Rows {
  const rows = doc.pageLayout?.overlay?.overlaySnapshot?.extensions?.[name];
  return rows && typeof rows === "object" && !Array.isArray(rows) ? rows as Rows : NONE;
}

/** The note with these rows under `name`, or without the name when there are none. Its figures, strokes and version stay. */
export function withExtension(doc: SigmaDocument, name: string, rows: Rows): SigmaDocument {
  const layered = withBodyShapes(doc, doc.pageLayout?.overlay?.overlaySnapshot?.shapes ?? []);
  const layout = layered.pageLayout!, { extensions: before, ...snapshot } = layout.overlay!.overlaySnapshot!;
  const extensions: OverlayExtensions = { ...before };
  if (Object.keys(rows).length) extensions[name] = rows as OverlayExtensions[string]; else delete extensions[name];
  return { ...layered, pageLayout: { ...layout, overlay: { ...layout.overlay,
    overlaySnapshot: Object.keys(extensions).length ? { ...snapshot, extensions } : snapshot } } };
}
