import { useRef, useState } from "react";
import { WorkspaceConfirmDialog } from "@/components/workspace/WorkspaceConfirmDialog";
import { isInk } from "@/features/drawing";
import type { OverlayShape } from "@/features/document";
import { createOverlayClipboardPayload } from "@/lib/editor-clipboard";
import { useT } from "@/lib/i18n/react";
import type { MaterialContent, MaterialItem } from "@/types/material";
import { MaterialLibraryDialogs } from "../editor-shell/material-library-dialogs";
import type { MaterialLibraryController } from "../editor-shell/use-material-library-controller";
import { FLUSH_OVERLAY_CHANGES_EVENT } from "../page-overlay-types";

/** What is chosen, as a material keeps it: writing which hung on the text or on the page hangs on nothing there. */
export function figuresForMaterial(chosen: readonly OverlayShape[]): OverlayShape[] {
  const own = new Set(chosen.map(s => s.id));
  return chosen.map(s => {
    if (!isInk(s)) return s;
    const { brush, width, samples, roll, pin } = s.props.ink, hangs = pin?.type === "figure" && own.has(pin.shapeId);
    return { ...s, props: { ...s.props, ink: { brush, width, ...(samples && { samples }), ...(roll && { roll }), ...(hangs && { pin }) } } };
  });
}

/**
 * The shelf of materials, and the apparatus for experiments on it: the dialogs of the editor of the material with the same
 * things in them. Figures go where the paper is seen (`put`), a material with text into the body there (`putText`).
 */
export function NotebookMaterials({ library, board, keep, put, putText, saved }: {
  library: MaterialLibraryController;
  /** A board has no body, so that only figures can be put there. */
  board: boolean;
  /** Puts what is chosen on the shelf. Left out while there is nothing which it can take. */
  keep?: () => void;
  put(payload: ReturnType<typeof createOverlayClipboardPayload>): void;
  putText(content: MaterialContent): void;
  saved(): void;
}) {
  const t = useT("editor");
  const [leaving, setLeaving] = useState<MaterialItem>();
  /** Something of the material which is open has been changed since it was opened, or since it could not be kept. */
  const changed = useRef(false);
  const insertMaterialFromDialog = (material: MaterialItem) => {
    library.setMaterialActionMenu(null);
    library.setMaterialLibraryOpen(false);
    const { blocks, overlaySnapshot } = material.content;
    if (blocks.length) putText(material.content);
    else put(createOverlayClipboardPayload(overlaySnapshot.shapes, overlaySnapshot.assets));
  };
  return <>
    <MaterialLibraryDialogs touch saveSelection={!!keep} controller={{
      ...library,
      insertMaterialFromDialog,
      visibleMaterials: board ? library.visibleMaterials.filter(item => !item.content.blocks.length) : library.visibleMaterials,
      openMaterialAddDialog: () => keep?.(),
      async confirmMaterialAddDialog() {
        const done = await library.confirmMaterialAddDialog();
        if (done) saved();
        return done;
      },
      startEditingMaterial(material) { changed.current = false; library.startEditingMaterial(material); },
      updateMaterialEditingContent(content) { changed.current = true; library.updateMaterialEditingContent(content); },
      setMaterialEditingDraft(draft) { changed.current = true; library.setMaterialEditingDraft(draft); },
      // What was changed is kept without being asked for, as everywhere in a note. When it cannot be kept, the dialog says why
      // and stays; the next press of the × leaves it as it was.
      closeMaterialEditing() {
        if (library.materialsLoading) return;
        window.dispatchEvent(new Event(FLUSH_OVERLAY_CHANGES_EVENT));
        const item = library.materialEditingItem, draft = library.materialEditingDraft;
        if (!item || !changed.current) return library.closeMaterialEditing();
        changed.current = false;
        void library.renameMaterial(item, { ...draft, name: draft.name.trim() || item.name });
      },
      async deleteMaterial(material) { library.setMaterialActionMenu(null); setLeaving(material); },
    }}/>
    {leaving && <WorkspaceConfirmDialog title={t("material.deleteTitle")} itemLabel={leaving.name} warning={t("material.deleteWarning")}
      saving={false} onClose={() => setLeaving(undefined)}
      onConfirm={() => { setLeaving(undefined); void library.deleteMaterial(leaving); }}/>}
  </>;
}
