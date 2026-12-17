import type { SigmaDocument } from "@/features/document";
import { collectBoxBlocksById } from "@/features/text-editing";
import { isSvgImageAsset } from "@/lib/svg-to-sigma";
import { collectBlocksById } from "@/lib/document-tree";
import { textActions } from "@/components/editor/editor-shell/selection-toolbar/text-actions";
import { boxActions } from "@/components/editor/box-actions";
import { buildShapeActionMenu, quickShapeActions } from "@/components/editor/overlay-canvas/shape-action-menu";
import { canPlaceSelection, isShapeLockedInTree } from "@/components/editor/overlay-canvas/grouping";

/** 手元の教材を編集できる状態で開いたときの操作一覧。ファイルは変更しない。 */
export function selectionActions(document: SigmaDocument, ids: string[]) {
  if (ids.length === 1 && collectBoxBlocksById(document.content).has(ids[0])) {
    return { full: boxActions.map(id => ({ kind: "item", id, disabled: false })), quick: [] };
  }
  if (ids.length === 1) {
    for (const block of collectBlocksById(document.content).values()) {
      if (block.type !== "paragraph" && block.type !== "heading" && block.type !== "listItem") continue;
      if (block.id === ids[0] || block.children.some(node => node.type === "mathInline" && node.id === ids[0])) {
        return textActions("body");
      }
    }
  }
  const snapshot = document.pageLayout?.overlay?.overlaySnapshot;
  if (!snapshot || !ids.length) return null;
  const requested = new Set(ids);
  const shapes = snapshot.shapes.filter(shape => requested.has(shape.id));
  if (shapes.length !== ids.length) return null;
  const only = shapes.length === 1 ? shapes[0] : null;
  const full = buildShapeActionMenu({
    shapes, writable: true, policyLocked: false,
    locked: shapes.every(shape => isShapeLockedInTree(snapshot.shapes, shape)),
    svgConvertible: only?.type === "image" && isSvgImageAsset(snapshot.assets[only.props.assetId]),
    canPlace: canPlaceSelection(snapshot.shapes, shapes, new Set()),
    canSaveAsMaterial: true, canExportPdf: true,
  });
  return { full, quick: quickShapeActions(full), text: only?.type === "text" ? textActions("shape") : undefined };
}
