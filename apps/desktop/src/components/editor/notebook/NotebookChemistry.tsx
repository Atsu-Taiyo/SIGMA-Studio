import { useMemo, useState } from "react";
import type { ChemicalStructureSpec, OverlayShape, SigmaDocument } from "@/features/document";
import { createId } from "@/lib/id";
import { inkShapes, withInkShapes } from "@/lib/notebook-ink";
import { areStructurallyEqual } from "@/lib/structural-equality";
import ChemicalStructureDialog from "../chemistry/ChemicalStructureDialog";
import { chemicalPayload, withStructure } from "../chemistry/insertion";
import { StructureEditor } from "../chemistry/StructureEditor";
import { seed } from "../chemistry/structure-tools";
import { isShapeLockedInTree } from "../overlay-canvas/grouping";

type Change = (change: (doc: SigmaDocument) => SigmaDocument, options?: { historyGroup?: string }) => boolean;
type Payload = ReturnType<typeof chemicalPayload>;

/**
 * The structural formulas of the note, with the two dialogs of the editor of the material: the templates, of which one
 * is put on the paper, and the drawing. There is nothing to apply here. Each step of the drawing is written into the
 * note at once, a new one with its first bond, and all steps from opening to closing are one step of undo.
 */
export default function NotebookChemistry({ doc, shapeId, commit, lay, put, close }: {
  doc: SigmaDocument;
  /** The structure which is edited. Without it one is looked for, or drawn anew. */
  shapeId?: string;
  commit: Change;
  /** The figures where the editor of the material puts what is inserted now. */
  lay(payload: Payload): { shapes: OverlayShape[] } | undefined;
  put(payload: Payload): void;
  /** `id`: what was drawn. */
  close(id?: string): void;
}) {
  const [drawing, setDrawing] = useState(false);
  const group = useMemo(() => createId("chemistry"), []), [fresh] = useState(() => createId("overlay_shape"));
  const id = shapeId ?? fresh;
  const structureIn = (d: SigmaDocument) => {
    const all = inkShapes(d), shape = all.find(s => s.id === id);
    return shape?.type === "chemicalStructureShape" && !isShapeLockedInTree(all, shape) ? shape : undefined;
  };
  const now = structureIn(doc)?.props.spec;
  const [initial] = useState(now ?? seed);
  /** What this dialog wrote last. Anything else comes from elsewhere, and is not written over. */
  const [written, setWritten] = useState(now);
  if (!shapeId && !drawing) return <ChemicalStructureDialog touch onClose={close} onDraw={() => setDrawing(true)} onInsert={spec => { close(); put(chemicalPayload(spec)); }}/>;

  function write(spec: ChemicalStructureSpec) {
    // Nothing is left of a new one which was undone to its beginning.
    const next = !shapeId && areStructurallyEqual(spec, seed) ? undefined : spec;
    const done = commit(d => {
      const shape = structureIn(d), all = inkShapes(d);
      if (!areStructurallyEqual(shape?.props.spec, written)) return d;
      if (shapeId) return next ? withInkShapes(d, all.map(s => s === shape ? withStructure(shape, next) : s)) : d;
      // A new one is as large as its structure, in the middle of what is seen, as on being inserted.
      const [made] = next ? lay(chemicalPayload(next))?.shapes ?? [] : [];
      return withInkShapes(d, [...all.filter(s => s !== shape), ...(made ? [{ ...made, id }] : [])]);
    }, { historyGroup: group });
    if (done) setWritten(next);
  }
  return <StructureEditor touch initial={initial} stale={!areStructurallyEqual(now, written)} onChange={write} onClose={() => close(now && id)}/>;
}
