import type { SigmaDocVersion, SigmaDocument } from "./document";
import type { PageOverlay } from "./page-layout";

/** The newest SigmaDoc version this app reads. A later one needs a newer app. */
export const NEWEST_SIGMA_DOC_VERSION: SigmaDocVersion = "2.1";

function hasInk(overlay: PageOverlay | undefined): boolean {
  return overlay?.overlaySnapshot?.shapes.some((shape) => shape.type === "line" && shape.props.ink !== undefined) ?? false;
}

/**
 * The version a document is saved as. A document stays 2.0 until it uses something only 2.1 has
 * (independent page sections, ink, ruled paper: a 2.0 reader refuses each of them), and is never lowered
 * again, so a shared document's version only moves forward.
 */
export function requiredSigmaDocVersion(document: Pick<SigmaDocument, "version" | "pageLayout">): SigmaDocVersion {
  if (document.version === "2.1") return "2.1";
  const layout = document.pageLayout;
  const usesNewerFeatures = Boolean(layout?.sections?.length)
    || layout?.background === "lines"
    || hasInk(layout?.overlay) || hasInk(layout?.header?.overlay) || hasInk(layout?.footer?.overlay);
  return usesNewerFeatures ? "2.1" : "2.0";
}

/** A version written by a later app ("2.2", "3.0"), which this app must not try to read or rewrite. */
export function isNewerSigmaDocVersion(value: unknown): value is string {
  const match = typeof value === "string" ? /^(\d{1,4})\.(\d{1,4})$/u.exec(value) : null;
  if (!match) return false;
  const [newestMajor, newestMinor] = NEWEST_SIGMA_DOC_VERSION.split(".").map(Number);
  const major = Number(match[1]), minor = Number(match[2]);
  return major > newestMajor || (major === newestMajor && minor > newestMinor);
}
