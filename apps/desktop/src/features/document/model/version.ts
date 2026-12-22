import type { SigmaBlock } from "./blocks";
import type { SigmaDocVersion, SigmaDocument } from "./document";
import type { PageOverlay } from "./page-layout";

/** The newest SigmaDoc version this app reads. A later one needs a newer app. */
export const NEWEST_SIGMA_DOC_VERSION: SigmaDocVersion = "2.1";

const KNOWN_VERSIONS: readonly string[] = ["2.0", "2.1"];

/** `2.2` のように、この版の後に出た版。壊れた教材ではなく、新しい版の Sigma Studio が要る。 */
export function isNewerSigmaDocVersion(version: unknown): boolean {
  if (typeof version !== "string" || KNOWN_VERSIONS.includes(version)) return false;
  const match = /^(\d+)\.(\d+)$/.exec(version);
  if (!match) return false;
  const [major, minor] = [Number(match[1]), Number(match[2])];
  return major > 2 || (major === 2 && minor > 1);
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

function usesSections(content: readonly SigmaBlock[] | undefined): { sections: boolean; lines: boolean } {
  let sections = false, lines = false;
  for (const block of content ?? []) {
    if (block.type !== "pageSection") continue;
    sections = true;
    if (block.background === "lines") lines = true;
  }
  return { sections, lines };
}

/**
 * 保存する版 (docs/sigma-doc-schema.md「版の決め方」)。2.0 しか読めない版が開くと、拒否するか黙って意味を落とす
 * 内容があるときだけ 2.1。表に無い教材は入力の版を保ち、2.1 から 2.0 へは自動で戻さない。
 * 新しい内容を足すときは、ここに 1 行足す。すべての保存の入口がこの関数を通る。
 */
export function requiredSigmaDocVersion(
  document: Pick<SigmaDocument, "version" | "pageLayout"> & Partial<Pick<SigmaDocument, "content" | "ink">>,
): SigmaDocVersion {
  if (document.version === "2.1") return "2.1";
  const layout = document.pageLayout;
  const { sections, lines } = usesSections(document.content);
  const usesNewerFeatures = sections
    || lines
    || document.ink !== undefined
    || hasInkLayer(layout?.overlay)
    || layout?.background === "lines"
    || followsText(layout?.overlay) || followsText(layout?.header?.overlay) || followsText(layout?.footer?.overlay)
    || hasFixedLine(document.content);
  return usesNewerFeatures ? "2.1" : "2.0";
}
