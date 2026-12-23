import { isInk } from "@/features/drawing";
import type { OverlayShape } from "@/features/document";
import { createOverlayClipboardPayload } from "@/lib/editor-clipboard";
import type { MaterialContent, MaterialItem } from "@/types/material";
import { MaterialLibraryDialogs } from "../editor-shell/material-library-dialogs";
import type { MaterialLibraryController } from "../editor-shell/use-material-library-controller";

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
  const insertMaterialFromDialog = (material: MaterialItem) => {
    library.setMaterialActionMenu(null);
    library.setMaterialLibraryOpen(false);
    const { blocks, overlaySnapshot } = material.content;
    if (blocks.length) putText(material.content);
    else put(createOverlayClipboardPayload(overlaySnapshot.shapes, overlaySnapshot.assets));
  };
  return <MaterialLibraryDialogs touch saveSelection={!!keep} controller={{
    ...library,
    insertMaterialFromDialog,
    visibleMaterials: board ? library.visibleMaterials.filter(item => !item.content.blocks.length) : library.visibleMaterials,
    openMaterialAddDialog: () => keep?.(),
    async confirmMaterialAddDialog() {
      const done = await library.confirmMaterialAddDialog();
      if (done) saved();
      return done;
    },
  }}/>;
}
