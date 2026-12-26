import { isNotebookVersion } from "@/features/document/model/version";

export function serverVersions(contract: unknown): string[] {
  if (!contract || typeof contract !== "object" || !("sigmaDocVersions" in contract)) return [];
  const versions = contract.sigmaDocVersions;
  return Array.isArray(versions) && versions.every(v => typeof v === "string") ? versions : [];
}

/** A missing, malformed or older contract never authorizes a new notebook share. */
export function notebookSharingEnabled(contract: unknown, version: unknown): boolean {
  return isNotebookVersion(version) && serverVersions(contract).includes(version);
}
