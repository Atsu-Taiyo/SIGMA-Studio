/** A missing, malformed or older contract never authorizes a new notebook share. */
export function notebookSharingEnabled(contract: unknown): boolean {
  if (!contract || typeof contract !== "object" || !("sigmaDocVersions" in contract)) return false;
  return Array.isArray(contract.sigmaDocVersions) && contract.sigmaDocVersions.includes("2.1");
}
