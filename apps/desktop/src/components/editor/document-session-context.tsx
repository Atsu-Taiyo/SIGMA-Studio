"use client";
import { createContext, useContext, useSyncExternalStore } from "react";
import type { DocumentSession } from "@/features/document-session/contracts";

export const DocumentSessionContext = createContext<DocumentSession | undefined>(undefined);
export const useDocumentSession = (): DocumentSession | undefined => useContext(DocumentSessionContext);
/**
 * Where an `<img>` takes an image of the document from. One just added to a shared material has its address
 * there before it can be read from it, and is shown from this window until then.
 */
export function useAssetSource<Source extends string | undefined>(source: Source): Source | string {
  const session = useDocumentSession();
  useSyncExternalStore(
    (listener) => session?.subscribeAssets?.(listener) ?? (() => {}),
    () => session?.assetSourceVersion?.() ?? 0,
    () => 0,
  );
  return source === undefined ? source : session?.resolveAssetSource?.(source) ?? source;
}

/** Editing authority is separate from session presence (for example after logout). */
export const DocumentWritableContext = createContext(true);
export const useDocumentWritable = (): boolean => useContext(DocumentWritableContext);

/**
 * How the document host answers a write from an editing surface (MISS R26).
 *
 * An editing surface shows its own input before the document takes it. The host may refuse the
 * write (read-only, an AI lock) or hand it to an authority that decides what the document becomes
 * (a shared session, which can drop or rewrite parts of it). `unsettled` counts those answers. It
 * is advanced synchronously, inside the surface's own `onChange` call, so the surface that wrote
 * can tell that its view may no longer be the document and must be compared with the next render
 * (`TextFlowEditor`). A write the host adopted exactly as written does not advance it.
 *
 * It also tells which version of the document holds the newest write, and which one is on the screen.
 * Typed text is drawn after more urgent changes, so a render can be older than what a surface has
 * already written. Taking that render's text would throw away the input that came after it.
 *
 * The default is a host that adopts every write (previews, tests, embedded editors).
 */
export class DocumentWriteReport {
  private count = 0;
  private failures = 0;
  private written = 0;
  private drawn = 0;
  get unsettled(): number {
    return this.count;
  }
  /** Counts the writes that a shared session could not take: nothing of them is in the document (MISS R39). */
  get failed(): number {
    return this.failures;
  }
  markUnsettled(): void {
    this.count += 1;
  }
  markFailed(): void {
    this.failures += 1;
  }
  /** The version of the document that the newest write made. */
  get writtenVersion(): number {
    return this.written;
  }
  /** The version of the document in the last committed render. */
  get drawnVersion(): number {
    return this.drawn;
  }
  markWritten(version: number): void {
    this.written = version;
  }
  markDrawn(version: number): void {
    this.drawn = version;
  }
}
export const DocumentWriteReportContext = createContext<DocumentWriteReport>(new DocumentWriteReport());
export const useDocumentWriteReport = (): DocumentWriteReport => useContext(DocumentWriteReportContext);
