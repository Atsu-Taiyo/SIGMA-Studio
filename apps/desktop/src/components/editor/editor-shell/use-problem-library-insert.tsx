"use client";

import { scrollToShownElement } from "@/components/editor/page-canvas/visible-block-pieces";
import { useCallback, useMemo, useState, type ReactNode, type RefObject } from "react";
import type { DocumentBlockClock, SigmaDocument } from "@/features/document";
import type { Translate } from "@/lib/i18n";
import {
  canInsertProblemsInto,
  describeProblemInsertTarget,
  insertPreparedProblem,
  prepareProblemInsertion,
  type ProblemInsertPosition,
} from "@/lib/problem-library-insert";
import type { ProblemImportDestination } from "../ProblemImportTargetDialog";
import type { ProblemInsertResult } from "../ProblemLibraryDialog";
import { ProblemLibraryFigureProbe } from "../ProblemLibraryFigureProbe";
import { hasUnconnectedFigures } from "../problem-library-figure-anchors";

interface ProblemLibraryInsertOptions {
  /** The dialog is open. The destination is only described while someone can use it. */
  active: boolean;
  document: SigmaDocument;
  /** The open material's name as the shell shows it (tab title). */
  title: string;
  selectedId: string | null;
  writable: boolean;
  /** The shell's single mutation entry. False when it refused the change. */
  commitDocumentChange(change: (current: SigmaDocument) => SigmaDocument): boolean;
  selectedIdRef: RefObject<string | null>;
  setSelectedId(id: string | null): void;
  setSelectedInlineMath(value: null): void;
  setStatusMessage(message: string): void;
  clock: DocumentBlockClock;
  /** Wording for the list of the material's blocks, in the language on screen. */
  tRender: Translate<"editor">;
  /** Wording for status messages raised from events. */
  tEditor: Translate<"editor">;
}

/**
 * Adds a library problem to the open material instead of opening it as a new one.
 *
 * The shell keeps owning the document: this only describes where a problem could go and turns the
 * chosen place into one `commitDocumentChange`, so undo, AI locks, sharing and saving behave as for
 * any other edit. A problem whose figures still sit at page coordinates is laid out off screen first
 * (`ProblemLibraryFigureProbe`), because those coordinates mean nothing on another material's pages.
 */
export function useProblemLibraryInsert({
  active, document, title, selectedId, writable, commitDocumentChange,
  selectedIdRef, setSelectedId, setSelectedInlineMath, setStatusMessage, clock, tRender, tEditor,
}: ProblemLibraryInsertOptions): {
  destination: ProblemImportDestination | undefined;
  insert(source: SigmaDocument, position: ProblemInsertPosition, options: { includeSolution: boolean }): Promise<ProblemInsertResult>;
  probe: ReactNode;
} {
  const [probing, setProbing] = useState<{ document: SigmaDocument; settle(document: SigmaDocument | null): void } | null>(null);

  const destination = useMemo<ProblemImportDestination | undefined>(() => {
    if (!active || !writable || !canInsertProblemsInto(document)) return undefined;
    return { title, ...describeProblemInsertTarget(document, selectedId, tRender) };
  }, [active, document, selectedId, tRender, title, writable]);

  const insert = useCallback(async (
    source: SigmaDocument,
    position: ProblemInsertPosition,
    options: { includeSolution: boolean },
  ): Promise<ProblemInsertResult> => {
    let anchored = source;
    if (hasUnconnectedFigures(source)) {
      const measured = await new Promise<SigmaDocument | null>((resolve) => {
        setProbing({ document: source, settle: resolve });
      });
      setProbing(null);
      if (!measured) return "figures";
      anchored = measured;
    }
    const prepared = prepareProblemInsertion(anchored, options);
    let insertedBlockIds: string[] = [];
    const committed = commitDocumentChange((current) => {
      const result = insertPreparedProblem(current, prepared, position, clock);
      insertedBlockIds = result.insertedBlockIds;
      return result.document;
    });
    const firstId = insertedBlockIds[0];
    if (!committed || !firstId) return "failed";

    selectedIdRef.current = firstId;
    setSelectedId(firstId);
    setSelectedInlineMath(null);
    setStatusMessage(tEditor("problemLibrary.inserted"));
    // The result is the report: once the page has laid the problem out, bring it into view.
    window.setTimeout(() => {
      const inserted = window.document.getElementById(firstId);
      if (inserted) scrollToShownElement(inserted);
    }, 150);
    return "inserted";
  }, [clock, commitDocumentChange, selectedIdRef, setSelectedId, setSelectedInlineMath, setStatusMessage, tEditor]);

  const probe = probing
    ? <ProblemLibraryFigureProbe document={probing.document} onDone={probing.settle} onFailed={() => probing.settle(null)} />
    : null;
  return { destination, insert, probe };
}
