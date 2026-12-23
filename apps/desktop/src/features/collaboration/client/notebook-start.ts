import type { SigmaDocument } from "@/features/document";
import { isNotebookVersion } from "@/features/document/model/version";
import { acceptInkCommit, nextStartInkCommit, type InkCommitAccepted } from "../model/ink-commit";
import { readLatestNotebook, type InkChunksPage } from "./ink-sync";

export function serverVersions(contract: unknown): string[] {
  if (!contract || typeof contract !== "object" || !("sigmaDocVersions" in contract)) return [];
  const versions = contract.sigmaDocVersions;
  return Array.isArray(versions) && versions.every(v => typeof v === "string") ? versions : [];
}

/** A missing, malformed or older contract never authorizes a new notebook share. */
export function notebookSharingEnabled(contract: unknown, version: unknown): boolean {
  return isNotebookVersion(version) && serverVersions(contract).includes(version);
}

/** A request for one shared material: `chunks` reads what the server has taken of its handwriting, and `ink/commit` adds to it. */
export type NotebookRequest = <T>(route: "chunks" | "ink/commit", body: unknown) => Promise<T>;

/**
 * Sends the handwriting of a notebook whose sharing has begun with its body. It reads first what the server has taken, so that it
 * goes on after an answer was lost or the app has ended, and resolves once nothing is left to send.
 */
export async function sendStartingInk(target: SigmaDocument, sharedDocumentId: string, epoch: number, request: NotebookRequest): Promise<void> {
  let accepted = await readLatestNotebook(sharedDocumentId, epoch, body => request<InkChunksPage>("chunks", body));
  try {
    for (;;) {
      const made = nextStartInkCommit(accepted, target);
      if (!made) break;
      try {
        accepted = acceptInkCommit(accepted, made, await request<InkCommitAccepted>("ink/commit", made.request));
      } catch (error) {
        made.body.destroy();
        for (const unit of made.units.values()) unit.destroy();
        throw error;
      }
    }
  } finally {
    accepted.body.destroy();
    for (const unit of accepted.units.values()) unit.destroy();
  }
}
