import type { SigmaDocVersion, SigmaDocument } from "./document";
import { isPageTemplate, type PageOverlay } from "./page-layout";

/** The newest SigmaDoc version this app reads. A later one needs a newer app. */
export const NEWEST_SIGMA_DOC_VERSION: SigmaDocVersion = "2.2";

export const KNOWN_VERSIONS = ["2.0", "2.1", "2.2"] as const satisfies readonly SigmaDocVersion[];

export function isSigmaDocVersion(version: unknown): version is SigmaDocVersion {
  return KNOWN_VERSIONS.some(known => known === version);
}

/** 区間と独立した筆跡のまとまりを扱える版。未知の版には書き込まない。 */
export function isNotebookVersion(version: unknown): version is Exclude<SigmaDocVersion, "2.0"> {
  return isSigmaDocVersion(version) && version !== "2.0";
}

export function isVersionUpgrade(from: SigmaDocVersion, to: SigmaDocVersion): boolean {
  return KNOWN_VERSIONS.indexOf(to) > KNOWN_VERSIONS.indexOf(from);
}

/** `2.3` のように、この版の後に出た版。壊れた教材ではなく、新しい版の Sigma Studio が要る。 */
export function isNewerSigmaDocVersion(version: unknown): boolean {
  if (typeof version !== "string" || isSigmaDocVersion(version)) return false;
  const match = /^(\d+)\.(\d+)$/.exec(version);
  if (!match) return false;
  const [major, minor] = [Number(match[1]), Number(match[2])];
  const [latestMajor, latestMinor] = NEWEST_SIGMA_DOC_VERSION.split(".").map(Number);
  return major > latestMajor || (major === latestMajor && minor > latestMinor);
}

function followsText(overlay: PageOverlay | undefined): boolean {
  return overlay?.overlaySnapshot?.shapes.some((shape) => shape.anchor?.type === "block" && shape.anchor.follow === "text") ?? false;
}

function hasInkLayer(overlay: PageOverlay | undefined): boolean {
  return overlay?.overlaySnapshot?.shapes.some((shape) => shape.type === "inkLayer") ?? false;
}

/** 段落の固定行 (`ParagraphNode.fixedLine`)。問題・箱・段組の中の段落も見る。 */
function hasFixedLine(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some(hasFixedLine);
  const record = value as Record<string, unknown>;
  if (record.type === "paragraph") return record.fixedLine !== undefined;
  if (record.type === "text" || record.type === "mathInline") return false;
  return Object.values(record).some((child) => child !== null && typeof child === "object" && hasFixedLine(child));
}

/**
 * 保存する版 (docs/sigma-doc-schema.md「版の決め方」)。用紙テンプレートには 2.2、区間・筆跡などには
 * 2.1 以上が必要。機能を使わなくなっても、ファイルの版を自動で下げない。
 * 新しい内容を足すときは、ここに 1 行足す。すべての保存の入口がこの関数を通る。
 */
export function requiredSigmaDocVersion(
  document: Pick<SigmaDocument, "version" | "pageLayout"> & Partial<Pick<SigmaDocument, "content" | "ink">>,
): SigmaDocVersion {
  const layout = document.pageLayout;
  if (document.version === "2.2" || isPageTemplate(layout?.background)) return "2.2";
  let hasSections = false;
  for (const block of document.content ?? []) {
    if (block.type !== "pageSection") continue;
    if (isPageTemplate(block.background)) return "2.2";
    hasSections = true;
  }
  const usesNewerFeatures = document.version === "2.1" || hasSections
    || document.ink !== undefined
    || hasInkLayer(layout?.overlay)
    || layout?.background === "lines"
    || followsText(layout?.overlay) || followsText(layout?.header?.overlay) || followsText(layout?.footer?.overlay)
    || hasFixedLine(document.content);
  return usesNewerFeatures ? "2.1" : "2.0";
}
