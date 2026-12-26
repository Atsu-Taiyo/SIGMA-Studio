import { useCallback, useState, type RefObject } from "react";
import type { ChemicalStructureSpec, OverlayShape } from "@/features/document";
import { createId } from "@/lib/id";
import { areStructurallyEqual } from "@/lib/structural-equality";
import { isShapeEditPolicyLockedInTree, isShapeLockedInTree } from "../overlay-canvas/grouping";
import { withStructure } from "./insertion";
import { StructureEditor } from "./StructureEditor";

interface Ports {
  documentId?: string;
  writable: boolean;
  shapes: OverlayShape[];
  shapesRef: RefObject<OverlayShape[]>;
  locked: ReadonlySet<string>;
  setShapes: (next: OverlayShape[]) => void;
  explicitlySavedShapeStatesRef: RefObject<WeakSet<OverlayShape[]>>;
  flushOverlayChange: () => void;
  commitOverlayChangeNow: (options: { historyGroup: string }) => void;
}

export function useStructureEditor({ documentId, writable, shapes, shapesRef, locked, setShapes,
  explicitlySavedShapeStatesRef, flushOverlayChange, commitOverlayChangeNow }: Ports) {
  const [draft, setDraft] = useState<{ documentId?: string; id: string; initial: ChemicalStructureSpec; written: ChemicalStructureSpec; group: string } | null>(null);
  if (draft && draft.documentId !== documentId) setDraft(null);

  const editable = useCallback((all: OverlayShape[], id: string) => {
    const shape = all.find(s => s.id === id);
    if (shape?.type === "chemicalStructureShape" && writable && !isShapeLockedInTree(all, shape)
      && !isShapeEditPolicyLockedInTree(all, shape, locked)) return shape;
  }, [locked, writable]);

  const editChemistry = useCallback((id: string) => {
    const shape = editable(shapesRef.current, id);
    if (!shape) return;
    flushOverlayChange();
    setDraft({ documentId, id, initial: shape.props.spec, written: shape.props.spec, group: createId("chemistry") });
  }, [documentId, editable, flushOverlayChange, shapesRef]);

  // A peer can move the figure while this dialog is open. Keep their placement,
  // but never overwrite a newer structure or recreate a deleted figure.
  function write(spec: ChemicalStructureSpec) {
    if (!draft || draft.documentId !== documentId) return;
    const current = editable(shapesRef.current, draft.id);
    if (!current || !areStructurallyEqual(current.props.spec, draft.written)) return;
    const next = shapesRef.current.map(s => s === current ? withStructure(current, spec) : s);
    shapesRef.current = next;
    explicitlySavedShapeStatesRef.current.add(next);
    setShapes(next);
    setDraft({ ...draft, written: spec });
    commitOverlayChangeNow({ historyGroup: draft.group });
  }

  const editor = draft && draft.documentId === documentId && (
    <StructureEditor initial={draft.initial} onClose={() => setDraft(null)} onChange={write}
      stale={!areStructurallyEqual(editable(shapes, draft.id)?.props.spec, draft.written)} />
  );
  return { editChemistry, editor };
}
