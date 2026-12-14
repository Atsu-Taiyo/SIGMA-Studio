"use client";

import { useCallback, useEffect, useState } from "react";
import type { DocumentReference } from "@/features/document";
import { getDesktopBridge } from "@/lib/desktop-bridge";
import {
  DOCUMENT_REFERENCE_CANDIDATES_EVENT, referenceAt, referenceTargetId, sharedDocumentNodeId, sharedDocumentReference,
  type DocumentReferenceCandidate, type ReferenceCandidatesRequest,
} from "@/lib/document-reference";
import { ipcFailureReason } from "@/lib/ipc-failure-reason";
import type { SharedCatalogBridge } from "@/lib/runtime/shared-catalog";
import type { DocumentMetadata } from "@/lib/storage";
import { OFFLINE_REASON } from "./duplicate-failure-message";

/** Why a reference could not be opened. None of them names the target: the reader may not be allowed to know it. */
export type ReferenceFailure = "signInRequired" | "noAccess" | "offline" | "documentMissing" | "materialMissing" | "failed";

interface DocumentReferencePorts {
  canvas: HTMLElement | null;
  documents: readonly DocumentMetadata[];
  activeFileId: string;
  materials: readonly { id: string; name: string }[];
  /** False when the document could not be read. */
  openDocument(target: { fileId: string }): Promise<boolean>;
  openMaterial(name: string): void;
  refreshDocuments(): Promise<void>;
}

/** A shared document is named by its catalog number, so that the reference opens on every member's device. */
export function listReferenceCandidates(documents: readonly DocumentMetadata[], activeFileId: string, materials: readonly { id: string; name: string }[]): DocumentReferenceCandidate[] {
  return [
    ...documents.filter(({ fileId }) => fileId !== activeFileId).map(({ fileId, title, sharing }) => ({
      label: title,
      reference: sharing ? sharedDocumentReference(sharing.target.catalogNodeId) : { kind: "document" as const, id: fileId },
    })),
    ...materials.map(({ id, name }) => ({ label: name, reference: { kind: "material" as const, id } })),
  ];
}

async function readSharedFailure(error: unknown, catalog: SharedCatalogBridge): Promise<ReferenceFailure> {
  const reason = ipcFailureReason(error);
  if (/^AUTH_(?:REQUIRED|EXPIRED)$/.test(reason)) return "signInRequired";
  if (reason === "TARGET_UNAVAILABLE") return "noAccess";
  if (!OFFLINE_REASON.test(reason)) return "failed";
  // The catalog also counts as offline while the server refuses an expired sign-in.
  const status = await catalog.status().catch(() => null);
  return /^(?:AUTH_(?:REQUIRED|EXPIRED)|HTTP_401)$/.test(status?.error ?? "") ? "signInRequired" : "offline";
}

/** The references in the text: what `@` offers, and what a click on one opens. */
export function useDocumentReferences({ canvas, documents, activeFileId, materials, openDocument, openMaterial, refreshDocuments }: DocumentReferencePorts) {
  const [failure, setFailure] = useState<ReferenceFailure | null>(null);

  const openSharedDocument = useCallback(async (catalogNodeId: string): Promise<ReferenceFailure | null> => {
    const catalog = getDesktopBridge()?.sharedCatalog;
    if (!catalog?.openLink) return "failed";
    // One this device already lists opens without the server, from what it has saved.
    const listed = documents.find(({ sharing }) => sharing?.target.catalogNodeId === catalogNodeId)?.fileId;
    if (listed && await openDocument({ fileId: listed }).catch(() => false)) return null;
    try {
      const { fileId } = await catalog.openLink({ kind: "document", catalogNodeId: catalogNodeId as never });
      if (!fileId) return "failed";
      await refreshDocuments();
      return await openDocument({ fileId }) ? null : "failed";
    } catch (error) {
      return readSharedFailure(error, catalog);
    }
  }, [documents, openDocument, refreshDocuments]);

  const open = useCallback(async (reference: DocumentReference): Promise<ReferenceFailure | null> => {
    const id = referenceTargetId(reference.id);
    if (reference.kind === "material") {
      const material = materials.find((item) => item.id === id);
      if (!material) return "materialMissing";
      openMaterial(material.name);
      return null;
    }
    const catalogNodeId = sharedDocumentNodeId(reference);
    if (catalogNodeId) return openSharedDocument(catalogNodeId);
    return await openDocument({ fileId: id }).catch(() => false) ? null : "documentMissing";
  }, [materials, openDocument, openMaterial, openSharedDocument]);

  useEffect(() => {
    if (!canvas) return;
    const handleCandidates = (event: Event) => {
      if (!(event instanceof CustomEvent) || !(event.target instanceof Node) || !canvas.contains(event.target)) return;
      (event.detail as ReferenceCandidatesRequest).candidates = listReferenceCandidates(documents, activeFileId, materials);
    };
    const handleOpen = (event: Event) => {
      if (event instanceof KeyboardEvent && event.key !== "Enter" && event.key !== " ") return;
      if (!(event.target instanceof Element) || !canvas.contains(event.target)) return;
      const element = event.target.closest("[data-document-reference-id]");
      const reference = element && referenceAt(element);
      if (!reference) return;
      event.preventDefault();
      event.stopPropagation();
      void open(reference).then(setFailure);
    };
    canvas.addEventListener(DOCUMENT_REFERENCE_CANDIDATES_EVENT, handleCandidates);
    canvas.addEventListener("click", handleOpen, true);
    canvas.addEventListener("keydown", handleOpen, true);
    return () => {
      canvas.removeEventListener(DOCUMENT_REFERENCE_CANDIDATES_EVENT, handleCandidates);
      canvas.removeEventListener("click", handleOpen, true);
      canvas.removeEventListener("keydown", handleOpen, true);
    };
  }, [canvas, documents, activeFileId, materials, open]);

  return { referenceFailure: failure, dismissReferenceFailure: useCallback(() => setFailure(null), []) };
}
