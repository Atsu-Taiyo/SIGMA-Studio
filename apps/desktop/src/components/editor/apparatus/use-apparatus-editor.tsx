import { lazy, Suspense, useEffect, useState } from "react";
import type { ApparatusSpec, OverlayApparatusShape, SigmaDocument } from "@/features/document";
import { OPEN_APPARATUS_EVENT, editedApparatus } from "./editor";

const ApparatusDialog = lazy(() => import("./ApparatusDialog"));

interface Ports {
  enabled: boolean;
  writable: boolean;
  fileId: string | null;
  document: SigmaDocument;
  ownsInput?: () => boolean;
  insert: (spec: ApparatusSpec) => void;
  commit: (change: (doc: SigmaDocument) => SigmaDocument) => boolean;
}

export function useApparatusEditor({ enabled, writable, fileId, document, ownsInput, insert, commit }: Ports) {
  const [request, setRequest] = useState<{ key: string; original?: OverlayApparatusShape } | null>(null);
  const key = JSON.stringify([fileId, document.docId]);
  useEffect(() => {
    if (!enabled || !writable) return;
    function open(event: Event) {
      if (ownsInput && !ownsInput()) return;
      const id = (event as CustomEvent<string>).detail;
      const original = document.pageLayout?.overlay?.overlaySnapshot?.shapes.find(s => s.id === id);
      if (original?.type === "apparatusShape" && !original.locked) setRequest({ key, original });
    }
    window.addEventListener(OPEN_APPARATUS_EVENT, open);
    return () => window.removeEventListener(OPEN_APPARATUS_EVENT, open);
  }, [enabled, writable, document, key, ownsInput]);
  const close = () => setRequest(null);
  if (request && (request.key !== key || !enabled || !writable)) close();
  return {
    open: enabled && writable ? () => setRequest({ key }) : undefined,
    dialog: enabled && writable && request?.key === key && (
      <Suspense fallback={null}>
        <ApparatusDialog initial={request.original?.props.spec} onClose={close} onApply={spec => {
          if (!writable || (ownsInput && !ownsInput())) return false;
          const { original } = request;
          if (original) {
            if (!commit(doc => editedApparatus(doc, original, spec))) return false;
          } else insert(spec);
          close();
          return true;
        }} />
      </Suspense>
    ),
  };
}
