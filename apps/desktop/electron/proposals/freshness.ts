import { isDeepStrictEqual } from "node:util";
import {
  isAdditiveInsertOnlyDraft,
  resolveAiEditSessionOperationOrder,
  type AiEditSessionDraft,
} from "@/lib/ai/sigma-doc-edit-schema";
import {
  collectAlreadyAppliedInsertions,
  collectMissingMergeUnitIds,
  collectNonMergeableTargets,
  findBlockContainer,
  usableProposalMergeBasis,
  type ProposalMergeBasis,
} from "@/lib/ai/proposal-merge-basis";
import { collectBlocksById } from "@/lib/document-tree";
import {
  ProposalMergeReplayError,
  replayProposalDraftMerging,
  type ProposalMergeReplayResult,
} from "@/lib/ai/proposal-replay";
import { computeDocumentBlockHashes } from "@/lib/sigma-doc-block-hash";
import { type EditableBlock } from "@/lib/document-tree";
import { normalizeOverlaySnapshot, type SigmaDocument } from "@/features/document";
import {
  type LocalMcpEditProposalTouchedBlock,
  type ProposalFreshnessConflict,
  type LocalMcpEditProposalRequestSelection,
  type LocalMcpEditProposal,
} from "./contracts";

export function canForceApplyProposalConflict(conflict: ProposalFreshnessConflict | null): boolean {
  return conflict?.reason === "content-stale";
}

// aiAutoApplyVerifiedProposals 設定がONのとき、新規/既存の pending 提案を自動承認してよいかの
// 純粋な判定。main.ts の watch コールバックから呼ばれる (ファイルIO・保存は main.ts 側の責務)。
// テスト容易性のため、設定読み込み・現在revisionの取得ロジックからここを切り離してある。
export function shouldAutoApplyProposal(params: {
  settingEnabled: boolean;
  proposal: Pick<LocalMcpEditProposal, "provider" | "status" | "verification" | "baseRevision" | "conflict" | "autoApplyDeferredAtRevision">;
  currentRevision: number;
}): boolean {
  return (
    params.settingEnabled &&
    params.proposal.provider !== "external" &&
    params.proposal.status === "pending" &&
    params.proposal.verification?.validationOk === true &&
    params.proposal.baseRevision === params.currentRevision &&
    !params.proposal.conflict &&
    // 合成が必要で自動承認を見送った提案は、文書が変わるまで再試行しない (毎回の合成を避ける)。
    params.proposal.autoApplyDeferredAtRevision !== params.currentRevision
  );
}

export function collectRequiredInsertAnchorBlockIds(draft: AiEditSessionDraft): string[] {
  const createdIds = new Set<string>();
  const ids = new Set<string>();
  for (const orderEntry of resolveAiEditSessionOperationOrder(draft)) {
    if (orderEntry.kind !== "operation") {
      continue;
    }
    const operation = draft.operations[orderEntry.index];
    if (operation.operation === undefined || operation.operation === "replace") {
      collectEditableBlockTreeIds(operation.replacementBlock).forEach((id) => createdIds.add(id));
      continue;
    }
    if (
      operation.operation !== "insertAfter"
      && operation.operation !== "insertTableShape"
      && operation.operation !== "insertOverlayShape"
    ) {
      continue;
    }
    if (!createdIds.has(operation.targetId)) {
      ids.add(operation.targetId);
    }
    if (operation.operation === "insertTableShape") {
      if (operation.tableShape.anchor?.type === "block") {
        if (!createdIds.has(operation.tableShape.anchor.blockId)) {
          ids.add(operation.tableShape.anchor.blockId);
        }
      } else if (operation.tableShape.anchor?.type === "shape") {
        if (!createdIds.has(operation.tableShape.anchor.shapeId)) {
          ids.add(operation.tableShape.anchor.shapeId);
        }
      }
    } else if (operation.operation === "insertOverlayShape") {
      if (operation.overlayShape.anchor?.type === "block") {
        if (!createdIds.has(operation.overlayShape.anchor.blockId)) {
          ids.add(operation.overlayShape.anchor.blockId);
        }
      } else if (operation.overlayShape.anchor?.type === "shape") {
        if (!createdIds.has(operation.overlayShape.anchor.shapeId)) {
          ids.add(operation.overlayShape.anchor.shapeId);
        }
      }
    }
    if (operation.operation === "insertAfter") {
      // The inserted block's nested blocks (a problem's paragraphs...) are created too.
      collectEditableBlockTreeIds(operation.insertedBlock).forEach((id) => createdIds.add(id));
    } else if (operation.operation === "insertTableShape") {
      createdIds.add(operation.tableShape.id);
    } else {
      createdIds.add(operation.overlayShape.id);
    }
  }
  return [...ids];
}

function collectEditableBlockTreeIds(block: EditableBlock): string[] {
  const ids = [block.id];
  if (block.type === "problem") {
    for (const child of [...block.lead, ...block.prompt, ...block.solution, ...block.hints]) {
      ids.push(...collectEditableBlockTreeIds(child));
    }
  } else if (block.type === "layoutSection") {
    for (const child of block.children) {
      ids.push(...collectEditableBlockTreeIds(child));
    }
  } else if (block.type === "boxBlock") {
    for (const child of block.blocks) {
      ids.push(...collectEditableBlockTreeIds(child));
    }
  } else if (block.type === "list") {
    for (const item of block.items) {
      ids.push(...collectEditableBlockTreeIds(item));
    }
  } else if (block.type === "listItem") {
    for (const nested of block.nested ?? []) {
      ids.push(...collectEditableBlockTreeIds(nested));
    }
  }
  return ids;
}

export function collectOccupiedInsertIds(
  draft: AiEditSessionDraft,
  currentHashes: Record<string, string>,
): string[] {
  const deletedIds = new Set<string>();
  const occupiedIds = new Set<string>();
  for (const orderEntry of resolveAiEditSessionOperationOrder(draft)) {
    if (orderEntry.kind === "mutation") {
      const mutation = draft.mutationOperations?.[orderEntry.index];
      if (mutation?.operation === "deleteBlocks") {
        mutation.blockIds.forEach((id) => deletedIds.add(id));
      } else if (mutation?.operation === "deleteOverlayShapes") {
        mutation.shapeIds.forEach((id) => deletedIds.add(id));
      } else if (mutation?.operation === "replaceOverlayShape") {
        // The replacement keeps the replaced shape's id; the members it adds must still be free.
        mutation.shapes.slice(1).forEach((shape) => {
          if (currentHashes[shape.id] !== undefined && !deletedIds.has(shape.id)) {
            occupiedIds.add(shape.id);
          }
        });
      }
      continue;
    }
    const operation = draft.operations[orderEntry.index];
    const insertedId = operation.operation === "insertAfter"
      ? operation.insertedBlock.id
      : operation.operation === "insertTableShape"
        ? operation.tableShape.id
        : operation.operation === "insertOverlayShape"
          ? operation.overlayShape.id
          : null;
    if (insertedId && currentHashes[insertedId] !== undefined && !deletedIds.has(insertedId)) {
      occupiedIds.add(insertedId);
    }
  }
  return [...occupiedIds];
}

/**
 * draft (AiEditSessionDraft) の操作列から「IDで触りうる対象」を列挙する: replace/insertAfter/
 * insertTableShape/insertOverlayShape の targetId (置換対象、または挿入アンカー = 既存ブロック)、
 * insertAfter/insertTableShape/insertOverlayShape が新規に作る insertedBlock/tableShape/
 * overlayShape の id (baseDocument 時点にはまだ存在しない新規ID)、そして deleteBlocks/
 * moveBlocks/updateOverlayShape/alignOverlayShapes/deleteOverlayShapes/wrapBlocksInColumns/
 * updateLayoutSection の対象ID + moveBlocks の移動先アンカー targetId。文書全体の段組み
 * (setDocumentColumns) はIDを持たない。呼び出し順で重複しうるため呼び出し元が dedupe する
 * 前提の生リスト。
 */
export function collectTouchedBlockIds(draft: AiEditSessionDraft): string[] {
  const ids: string[] = [];
  const push = (id: string | undefined | null): void => {
    if (typeof id === "string" && id.length > 0) {
      ids.push(id);
    }
  };

  for (const operation of draft.operations) {
    push(operation.targetId);
    if (operation.operation === "insertAfter") {
      push(operation.insertedBlock.id);
    } else if (operation.operation === "insertTableShape") {
      push(operation.tableShape.id);
    } else if (operation.operation === "insertOverlayShape") {
      push(operation.overlayShape.id);
    }
  }

  for (const operation of draft.mutationOperations ?? []) {
    if (operation.operation === "deleteBlocks") {
      operation.blockIds.forEach(push);
    } else if (operation.operation === "moveBlocks") {
      operation.blockIds.forEach(push);
      push(operation.targetId);
    } else if (operation.operation === "updateOverlayShape") {
      push(operation.shapeId);
    } else if (operation.operation === "replaceOverlayShape") {
      operation.shapes.forEach((shape) => push(shape.id));
    } else if (operation.operation === "alignOverlayShapes" || operation.operation === "deleteOverlayShapes") {
      operation.shapeIds.forEach(push);
    } else if (operation.operation === "wrapBlocksInColumns") {
      operation.blockIds.forEach(push);
    } else if (operation.operation === "updateLayoutSection") {
      push(operation.sectionId);
    }
  }

  return Array.from(new Set(ids));
}

/**
 * 提案を現在のSigmaDocへreplayするとき、内容の上書き・削除が起きる既存IDだけを返す。
 *
 * insertAfter / insertTableShape / insertOverlayShape は既存内容を上書きしない追加操作なので、
 * 挿入アンカーの文章や依頼時の選択範囲が変わっただけでは競合にしない。アンカー削除や新規IDの
 * 重複は replay 自体が正確に検出する。moveBlocks / wrapBlocksInColumns も内容を保持するため、
 * 内容ハッシュの変化は競合理由にしない。
 *
 * base を持たない旧レコードの「合成できない対象」と同じ定義 (`collectNonMergeableTargets`)。紙面は
 * 保留中にこれと同じ対象をロックする。
 */
export function collectConflictSensitiveBlockIds(draft: AiEditSessionDraft): string[] {
  const targets = collectNonMergeableTargets([{ draft }]);
  return [...new Set([...targets.blockIds, ...targets.shapeIds])].filter((id) => id.length > 0);
}

/**
 * collectTouchedBlockIds が返したID群を baseDocument に対してハッシュ化し、
 * LocalMcpEditProposal.touchedBlocks の形にする。baseDocument にまだ存在しないID
 * (insertAfter等が新規に作るブロック/図形) は baseHash: null として記録する。
 */
export function computeTouchedBlocks(
  draft: AiEditSessionDraft,
  baseDocument: SigmaDocument,
): LocalMcpEditProposalTouchedBlock[] {
  const ids = collectTouchedBlockIds(draft);
  if (ids.length === 0) {
    return [];
  }
  const hashes = computeDocumentBlockHashes(baseDocument);
  return ids.map((id) => ({ id, baseHash: hashes[id] ?? null }));
}

/**
 * touchedBlocks のうち、currentDocument 上のハッシュが baseHash と食い違っているIDを返す。
 * 空配列 = touchedBlocks が指す対象はすべて baseDocument 時点から変わっていない (安全に
 * replay してよい)。requestSelection を持たないレガシー提案のフォールバック判定として、
 * findProposalFreshnessConflictIds と reconcileStaleExpectedRevision (MCP write path) が使う。
 */
export function findConflictingBlockIds(
  touchedBlocks: LocalMcpEditProposalTouchedBlock[],
  currentHashes: Record<string, string>,
): string[] {
  return touchedBlocks
    .filter((touched) => (currentHashes[touched.id] ?? null) !== touched.baseHash)
    .map((touched) => touched.id);
}

/**
 * requestSelection (依頼時の選択範囲スナップショット) のうち、現在の内容が依頼時から変わっている
 * IDを返す。draft/touchedBlocksを持たない旧提案のフォールバック用。
 */
export function findRequestSelectionConflictIds(
  requestSelection: LocalMcpEditProposalRequestSelection,
  currentHashes: Record<string, string>,
): string[] {
  return requestSelection.blockIds
    .filter((id) => (currentHashes[id] ?? null) !== (requestSelection.hashes[id] ?? null));
}

/**
 * 承認/自動rebase共通の鮮度(衝突)判定。
 *
 * draftとtouchedBlocksを持つ提案は「実際に上書き・削除・更新する対象」だけを比較する。
 * 追加操作のアンカーや依頼時の選択範囲が変わっただけでは競合にせず、最新SigmaDocへのreplayを
 * 試す。旧提案でこの精密判定ができない場合だけ requestSelection、さらに touchedBlocks の順に
 * フォールバックする。空配列 = 衝突なし (そのままreplay/自動追従してよい)。
 */
export function findProposalFreshnessConflictIds(
  proposal: Pick<LocalMcpEditProposal, "requestSelection" | "touchedBlocks" | "baseRevision" | "invalidReason" | "mergeBasis"> & {
    draft?: AiEditSessionDraft;
  },
  currentHashes: Record<string, string>,
  currentRevision: number,
  currentDocument?: SigmaDocument,
): string[] {
  return findProposalFreshnessConflict(
    proposal,
    currentHashes,
    currentRevision,
    currentDocument,
  )?.blockIds ?? [];
}

export function findProposalFreshnessConflict(
  proposal: Pick<LocalMcpEditProposal, "requestSelection" | "touchedBlocks" | "baseRevision" | "invalidReason" | "mergeBasis"> & {
    draft?: AiEditSessionDraft;
  },
  currentHashes: Record<string, string>,
  currentRevision: number,
  currentDocument?: SigmaDocument,
): ProposalFreshnessConflict | null {
  if (proposal.invalidReason) {
    return { blockIds: [], reason: "replay-failed" };
  }
  // base (mergeBasis) を持つ提案は、上書き対象が変わっていても三者マージで人間の編集を残して
  // 追従できる。内容ハッシュ (content-stale)・アンカー消失・asset ID衝突のうち、合成replayが
  // 解決できるものは競合にせず、解決できないもの (対象の消失・ID占有・合成後もAI側も検証不能)
  // だけを返す。旧レコードは下の従来判定のまま。
  const mergeBasis = usableProposalMergeBasis(proposal.mergeBasis);
  if (mergeBasis && proposal.draft) {
    const mergeable = { draft: proposal.draft, mergeBasis, touchedBlocks: proposal.touchedBlocks };
    if (!currentDocument) {
      return findNonMergeableContentStale(mergeable, currentHashes)
        ?? findMissingMergeUnits(mergeable, currentHashes);
    }
    const replay = replayMergeableProposal(mergeable, currentDocument, currentHashes);
    return replay.ok ? null : replay.conflict;
  }
  // 部分段組みだけの提案は本文内容を変更しない。選択箇所の文章が変わっていても、現在の
  // 開始〜終了範囲を包めれば安全なので、内容ハッシュでは競合にしない。アンカー削除・移動などの
  // 構造不整合は replayProposalDraft の範囲解決で検出する。
  if (proposal.draft && isLocalColumnLayoutOnlyDraft(proposal.draft)) {
    return null;
  }
  const assetCollisionIds = proposal.draft && currentDocument
    ? findNonIdenticalOverlayAssetCollisionIds(proposal.draft, currentDocument)
    : [];
  if (assetCollisionIds.length > 0) {
    return { blockIds: assetCollisionIds, reason: "asset-collision" };
  }
  const missingInsertAnchorIds = proposal.draft
    ? collectRequiredInsertAnchorBlockIds(proposal.draft)
      .filter((id) => currentHashes[id] === undefined)
    : [];
  const occupiedInsertIds = proposal.draft
    ? collectOccupiedInsertIds(proposal.draft, currentHashes)
    : [];
  if (occupiedInsertIds.length > 0) {
    return { blockIds: occupiedInsertIds, reason: "replay-failed" };
  }
  if (proposal.draft && isAdditiveInsertOnlyDraft(proposal.draft, currentDocument)) {
    return missingInsertAnchorIds.length > 0
      ? { blockIds: missingInsertAnchorIds, reason: "anchor-missing" }
      : null;
  }
  if (proposal.draft && proposal.touchedBlocks) {
    const sensitiveIds = new Set(collectConflictSensitiveBlockIds(proposal.draft));
    if (sensitiveIds.size === 0) {
      return missingInsertAnchorIds.length > 0
        ? { blockIds: missingInsertAnchorIds, reason: "anchor-missing" }
        : null;
    }
    const sensitiveTouchedBlocks = proposal.touchedBlocks.filter((touched) => sensitiveIds.has(touched.id));
    if (sensitiveTouchedBlocks.length === sensitiveIds.size) {
      if (missingInsertAnchorIds.length > 0) {
        return { blockIds: missingInsertAnchorIds, reason: "anchor-missing" };
      }
      const contentConflictIds = findConflictingBlockIds(sensitiveTouchedBlocks, currentHashes);
      return contentConflictIds.length > 0
        ? { blockIds: contentConflictIds, reason: "content-stale" }
        : null;
    }
    // 破損した旧レコードなどで上書き対象のbaseHashが欠けている場合は、安全側の旧判定へ戻す。
  }
  if (proposal.requestSelection) {
    if (proposal.draft) {
      const sensitiveDraftIds = new Set(collectConflictSensitiveBlockIds(proposal.draft));
      const restrictedSelection: LocalMcpEditProposalRequestSelection = {
        blockIds: proposal.requestSelection.blockIds.filter((id) => sensitiveDraftIds.has(id)),
        hashes: proposal.requestSelection.hashes,
        capturedRevision: proposal.requestSelection.capturedRevision,
      };
      if (restrictedSelection.blockIds.length === 0) {
        return missingInsertAnchorIds.length > 0
          ? { blockIds: missingInsertAnchorIds, reason: "anchor-missing" }
          : null;
      }
      if (missingInsertAnchorIds.length > 0) {
        return { blockIds: missingInsertAnchorIds, reason: "anchor-missing" };
      }
      const contentConflictIds = findRequestSelectionConflictIds(restrictedSelection, currentHashes);
      return contentConflictIds.length > 0
        ? { blockIds: contentConflictIds, reason: "content-stale" }
        : null;
    }
    const contentConflictIds = findRequestSelectionConflictIds(proposal.requestSelection, currentHashes);
    return contentConflictIds.length > 0
      ? { blockIds: contentConflictIds, reason: "content-stale" }
      : null;
  }
  if (proposal.baseRevision !== currentRevision && proposal.touchedBlocks?.length) {
    const contentConflictIds = findConflictingBlockIds(proposal.touchedBlocks, currentHashes);
    return contentConflictIds.length > 0
      ? { blockIds: contentConflictIds, reason: "content-stale" }
      : null;
  }
  return null;
}

export type MergeableProposalReplay =
  | { ok: true; result: ProposalMergeReplayResult }
  | { ok: false; conflict: ProposalFreshnessConflict };

/** A proposal that carries a merge basis, with what the freshness rules read from it. */
export interface MergeableProposal {
  draft: AiEditSessionDraft;
  mergeBasis: ProposalMergeBasis;
  touchedBlocks?: LocalMcpEditProposalTouchedBlock[];
}

/**
 * Overwritten targets the merging replay cannot merge (`collectNonMergeableTargets`, the same rule the
 * editor locks while the proposal is pending): a human change to one is a content conflict, compared
 * with the base hashes, instead of being overwritten by the replay.
 */
function findNonMergeableContentStale(
  proposal: MergeableProposal,
  currentHashes: Record<string, string>,
  currentDocument?: SigmaDocument,
): ProposalFreshnessConflict | null {
  const shapes = currentDocument ? normalizeOverlaySnapshot(currentDocument.pageLayout?.overlay?.overlaySnapshot).shapes : [];
  const targets = collectNonMergeableTargets([proposal], [], shapes);
  const ids = new Set([...targets.blockIds, ...targets.shapeIds]);
  const conflictIds = ids.size > 0
    ? findConflictingBlockIds((proposal.touchedBlocks ?? []).filter((touched) => ids.has(touched.id)), currentHashes)
    : [];
  return conflictIds.length > 0 ? { blockIds: conflictIds, reason: "content-stale" } : null;
}

/**
 * Looks ids up in the document tree the way the AI tools resolve targets (`findBlock` walks into
 * quotes, which the block hashes skip) and among the overlay shapes. Existence must not be read
 * from the hashes: a paragraph inside a quote has no hash but is there.
 */
function indexDocumentIds(document: SigmaDocument): (id: string) => unknown {
  const blocks = collectBlocksById(document.content);
  const shapes = new Map(normalizeOverlaySnapshot(document.pageLayout?.overlay?.overlaySnapshot).shapes
    .map((shape) => [shape.id, shape]));
  return (id) => blocks.get(id) ?? shapes.get(id);
}

/**
 * Merged units the human deleted (`collectMissingMergeUnitIds`, the rule WebMCP's draft replay reads
 * too). A unit the draft itself deletes is not missing: both sides want it gone.
 */
function findMissingMergeUnits(
  proposal: Pick<MergeableProposal, "draft" | "mergeBasis">,
  currentHashes: Record<string, string>,
  currentDocument?: SigmaDocument,
): ProposalFreshnessConflict | null {
  const lookup = currentDocument ? indexDocumentIds(currentDocument) : (id: string) => currentHashes[id];
  const missingIds = collectMissingMergeUnitIds(proposal.draft, proposal.mergeBasis, (id) => lookup(id) !== undefined);
  return missingIds.length > 0 ? { blockIds: missingIds, reason: "anchor-missing" } : null;
}

/**
 * A short signature of the current contents of everything a merge-capable proposal depends on
 * (its merged units, every id the draft touches, and `extraIds` such as a conflict's targets).
 * While it is unchanged, re-evaluating the proposal after a save would reach the same answer, so a
 * recorded conflict or a deferred automatic approval is kept as it is without replaying.
 */
export function computeMergeAttentionSignature(
  proposal: Pick<MergeableProposal, "draft"> & { mergeBasis?: ProposalMergeBasis },
  extraIds: readonly string[],
  currentHashes: Record<string, string>,
  currentDocument?: SigmaDocument,
): string {
  const ids = [...new Set([
    ...Object.keys(proposal.mergeBasis?.entities ?? {}),
    ...collectTouchedBlockIds(proposal.draft),
    ...extraIds,
  ])].sort();
  // Blocks the hashes skip (inside quotes) are fingerprinted from the document itself.
  const lookup = currentDocument ? indexDocumentIds(currentDocument) : () => undefined;
  return hashString(ids.map((id) => {
    const value = currentHashes[id] ?? lookup(id);
    return `${id}=${value === undefined ? "-" : typeof value === "string" ? value : hashString(JSON.stringify(value))}`;
  }).join("\n"));
}

/** cyrb53: a fast 53-bit string hash (not cryptographic; collisions only cost a re-evaluation). */
function hashString(value: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/**
 * The checks a save can afford without replaying (MISS: post-save runs on every autosave): a
 * non-merged target the human changed (content-stale), a merged unit or an insertion anchor the
 * human deleted that cannot be re-anchored (anchor-missing), and an inserted id that is now taken
 * (replay-failed). A proposal that passes them may still fail the full merge at approval, which then
 * reports its own conflict.
 */
export function findMergeableProposalStructuralConflict(
  proposal: MergeableProposal,
  currentHashes: Record<string, string>,
  currentDocument: SigmaDocument,
): ProposalFreshnessConflict | null {
  const contentStale = findNonMergeableContentStale(proposal, currentHashes, currentDocument);
  if (contentStale) {
    return contentStale;
  }
  const missingUnits = findMissingMergeUnits(proposal, currentHashes, currentDocument);
  if (missingUnits) {
    return missingUnits;
  }
  const lookup = indexDocumentIds(currentDocument);
  const insertAfterTargets = new Set(proposal.draft.operations.flatMap((operation) => (
    operation.operation === "insertAfter" ? [operation.targetId] : []
  )));
  const missingAnchors = collectRequiredInsertAnchorBlockIds(proposal.draft).filter((id) => {
    if (id === WHITEBOARD_CANVAS_TARGET_ID || lookup(id) !== undefined) {
      return false;
    }
    const anchor = proposal.mergeBasis.anchors?.[id];
    return !(insertAfterTargets.has(id) && anchor?.precedingIds.some((precedingId) => (
      lookup(precedingId) !== undefined && findBlockContainer(currentDocument, precedingId) === anchor.container
    )));
  });
  if (missingAnchors.length > 0) {
    return { blockIds: missingAnchors, reason: "anchor-missing" };
  }
  const occupiedIds = collectMergeableOccupiedInsertIds(proposal, currentHashes, currentDocument);
  return occupiedIds.length > 0 ? { blockIds: occupiedIds, reason: "replay-failed" } : null;
}

/**
 * Inserted ids already taken in `currentDocument`, except the insertions the merging replay treats as
 * done (`collectAlreadyAppliedInsertions`: the same kind of entity under the AI's new id is that very
 * insertion, which reached the document before).
 */
function collectMergeableOccupiedInsertIds(
  proposal: Pick<MergeableProposal, "draft" | "mergeBasis">,
  currentHashes: Record<string, string>,
  currentDocument: SigmaDocument,
): string[] {
  const applied = new Set(collectAlreadyAppliedInsertions(currentDocument, proposal.draft, proposal.mergeBasis).map((insertion) => insertion.id));
  return collectOccupiedInsertIds(proposal.draft, currentHashes).filter((id) => !applied.has(id));
}

/** The whiteboard insertion target: never a block or shape id, validated by the replay itself. */
const WHITEBOARD_CANVAS_TARGET_ID = "CANVAS";

/**
 * base (mergeBasis) を持つ提案を現在の文書へ合成replayする。解決できない場合は、その理由を
 * 従来と同じ競合の種類で返す: 合成の対象外の操作 (図形の整列・部分段組みの設定) が上書きする
 * 対象を人間が変えていれば content-stale (`allowContentStale` で無視して合成できる)、対象・
 * アンカーの消失は anchor-missing、挿入IDの占有や合成後の検証失敗 (AI側の採用でも解決できない
 * もの) は replay-failed。
 */
export function replayMergeableProposal(
  proposal: MergeableProposal,
  currentDocument: SigmaDocument,
  currentHashes: Record<string, string> = computeDocumentBlockHashes(currentDocument),
  options: { allowContentStale?: boolean } = {},
): MergeableProposalReplay {
  const contentStale = options.allowContentStale ? null : findNonMergeableContentStale(proposal, currentHashes, currentDocument);
  if (contentStale) {
    return { ok: false, conflict: contentStale };
  }
  try {
    return { ok: true, result: replayProposalDraftMerging(currentDocument, proposal.draft, proposal.mergeBasis) };
  } catch (error) {
    if (error instanceof ProposalMergeReplayError) {
      return { ok: false, conflict: { blockIds: error.ids, reason: error.reason } };
    }
    const missing = classifyProposalReplayFailure(proposal, currentDocument);
    if (missing.reason === "anchor-missing") {
      return { ok: false, conflict: missing };
    }
    const occupiedIds = collectMergeableOccupiedInsertIds(proposal, currentHashes, currentDocument);
    return {
      ok: false,
      conflict: occupiedIds.length > 0 ? { blockIds: occupiedIds, reason: "replay-failed" } : missing,
    };
  }
}

export function classifyProposalReplayFailure(
  proposal: Pick<LocalMcpEditProposal, "draft">,
  document: SigmaDocument,
): ProposalFreshnessConflict {
  const currentHashes = computeDocumentBlockHashes(document);
  const missingIds = collectRequiredReplayTargetIds(proposal.draft)
    .filter((id) => currentHashes[id] === undefined);
  return missingIds.length > 0
    ? { blockIds: missingIds, reason: "anchor-missing" }
    : { blockIds: [], reason: "replay-failed" };
}

function collectRequiredReplayTargetIds(draft: AiEditSessionDraft): string[] {
  const ids: string[] = draft.operations.map((operation) => operation.targetId);
  for (const operation of draft.mutationOperations ?? []) {
    if (operation.operation === "deleteBlocks" || operation.operation === "wrapBlocksInColumns") {
      ids.push(...operation.blockIds);
    } else if (operation.operation === "moveBlocks") {
      ids.push(...operation.blockIds, operation.targetId);
    } else if (operation.operation === "updateOverlayShape" || operation.operation === "replaceOverlayShape") {
      ids.push(operation.shapeId);
    } else if (operation.operation === "alignOverlayShapes" || operation.operation === "deleteOverlayShapes") {
      ids.push(...operation.shapeIds);
    } else if (operation.operation === "updateLayoutSection") {
      ids.push(operation.sectionId);
    }
  }
  return Array.from(new Set(ids));
}

function findNonIdenticalOverlayAssetCollisionIds(
  draft: AiEditSessionDraft,
  currentDocument: SigmaDocument,
): string[] {
  const assets = {
    ...normalizeOverlaySnapshot(currentDocument.pageLayout?.overlay?.overlaySnapshot).assets,
  };
  const collisions: string[] = [];
  const addedAssets = [
    ...draft.operations.flatMap((operation) => (operation.operation === "insertOverlayShape" ? [operation.assets ?? {}] : [])),
    ...(draft.mutationOperations ?? []).flatMap((operation) => (operation.operation === "replaceOverlayShape" ? [operation.assets ?? {}] : [])),
  ];
  for (const operationAssets of addedAssets) {
    for (const [assetId, asset] of Object.entries(operationAssets)) {
      const existingAsset = assets[assetId];
      if (existingAsset && !isDeepStrictEqual(existingAsset, asset)) {
        collisions.push(assetId);
        continue;
      }
      assets[assetId] = asset;
    }
  }
  return Array.from(new Set(collisions));
}

export function collectLocalColumnRangeAnchorIds(draft: AiEditSessionDraft): string[] {
  const ids = new Set<string>();
  for (const operation of draft.mutationOperations ?? []) {
    if (operation.operation !== "wrapBlocksInColumns") {
      continue;
    }
    const startBlockId = operation.blockIds[0];
    const endBlockId = operation.blockIds.at(-1);
    if (startBlockId) {
      ids.add(startBlockId);
    }
    if (endBlockId) {
      ids.add(endBlockId);
    }
  }
  return [...ids];
}

function isLocalColumnLayoutOnlyDraft(draft: AiEditSessionDraft): boolean {
  const mutationOperations = draft.mutationOperations ?? [];
  return draft.operations.length === 0
    && mutationOperations.length > 0
    && mutationOperations.every((operation) => operation.operation === "wrapBlocksInColumns");
}
