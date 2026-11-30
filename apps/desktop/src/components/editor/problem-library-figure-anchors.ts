import { normalizeOverlaySnapshot, normalizePageLayout, type OverlayShape, type SigmaDocument } from "@/features/document";
import { collectMaterialBlockIds } from "@/lib/materials";
import type { MeasuredBlock } from "./overlay-canvas/anchor";
import { connectUnanchoredShapesToBody, type BodyPageBand } from "./overlay-canvas/connect-unanchored-shapes";
import { isPickableAnchorBlock } from "./page-canvas/undrawn-blocks";

/**
 * 問題ライブラリの図形を、本文へ繋いだ形にする。
 *
 * ライブラリの教材は図形を元の紙面の座標 (ページに固定) で持つ。新しい教材として開けば、開いたときの
 * 補修 (`use-connect-unanchored-on-open.ts`) が本文へ繋ぐが、既存の教材へ差し込むと紙面が変わるので、
 * その座標は意味を成さない。差し込む前に、元の紙面の実測 (`ProblemLibraryFigureProbe`) で同じ補修を掛ける。
 */

const isUnconnected = (shape: OverlayShape) => shape.anchor === undefined || shape.anchor.type === "page";

/** 本文へ繋がっていない図形があるか。無ければ計測は要らない。 */
export function hasUnconnectedFigures(document: SigmaDocument): boolean {
  const snapshot = document.pageLayout?.overlay?.overlaySnapshot;
  return snapshot !== undefined && normalizeOverlaySnapshot(snapshot).shapes.some(isUnconnected);
}

/**
 * 実測したブロックへ図形を繋ぐ。図形は動かさない (錨のずれはいまの位置から測る)。
 *
 * 開いたときの補修がページの飾りとして残す図形 (ロックした図形・余白だけにある図形など) も、差し込み先には
 * 持ち込めるページが無いので、いちばん近い上の本文へ繋ぐ。
 */
export function connectLibraryFigures(
  document: SigmaDocument,
  measured: readonly MeasuredBlock[],
  band: BodyPageBand,
): SigmaDocument {
  const snapshotInput = document.pageLayout?.overlay?.overlaySnapshot;
  if (!snapshotInput) return document;
  const snapshot = normalizeOverlaySnapshot(snapshotInput);
  // 錨に書けるのは教材にある id だけ (編集面だけの仮のブロックへ繋ぐと、差し込み先で宙に浮く)。
  const documentIds = new Set(collectMaterialBlockIds(document.content));
  const blocks = measured
    .filter((block) => isPickableAnchorBlock(block) && !block.derived && documentIds.has(block.id))
    .sort((a, b) => a.top - b.top);
  if (blocks.length === 0) return document;

  const connected = connectUnanchoredShapesToBody(snapshot.shapes, blocks, band);
  const byId = new Map(connected.map((shape) => [shape.id, shape]));
  const topLevelOf = (shape: OverlayShape): OverlayShape => {
    let current = shape;
    for (let depth = 0; depth < 32 && current.parentId; depth += 1) {
      const parent = byId.get(current.parentId);
      if (!parent) break;
      current = parent;
    }
    return current;
  };
  const shapes = connected.map((shape): OverlayShape => {
    if (!isUnconnected(shape)) return shape;
    const y = topLevelOf(shape).y;
    const block = [...blocks].reverse().find((candidate) => candidate.top <= y) ?? blocks[0];
    return {
      ...shape,
      anchor: {
        type: "block",
        blockId: block.id,
        dy: shape.y - block.top,
        ...(block.left === undefined ? {} : { dx: shape.x - block.left }),
      },
    } as OverlayShape;
  });
  if (shapes.every((shape, index) => shape === snapshot.shapes[index])) return document;

  const pageLayout = normalizePageLayout(document.pageLayout);
  return {
    ...document,
    pageLayout: { ...pageLayout, overlay: { ...pageLayout.overlay, overlaySnapshot: { ...snapshot, shapes } } },
  };
}
