import type { SigmaDocument } from "@/features/document";
import type { TextFlowSelectionBookmark } from "@/features/text-editing";
import { collectBlocksById, walkDocumentBlocks, type EditableBlock } from "@/lib/document-tree";
import { areStructurallyEqual } from "@/lib/structural-equality";

/** 履歴の 1 手が、教材と一緒に覚えている選択。 */
export interface EditorHistorySelection {
  selectedId: string | null;
  textSelection: TextFlowSelectionBookmark | null;
}

interface HistoryCaretInput {
  /** 巻き戻す前の、今見えている教材。 */
  before: SigmaDocument;
  restored: SigmaDocument;
  recorded: EditorHistorySelection;
  current: EditorHistorySelection;
  /** 本文・文字の箱・入力欄のどれかに焦点があり、打っている途中か。 */
  typing: boolean;
  isCaretShown: (selection: TextFlowSelectionBookmark) => boolean;
  isAnyBlockShown: (blockIds: ReadonlySet<string>) => boolean;
}

/**
 * 元に戻す・やり直すの後の選択と、カーソルの行き先 (`caret`。null なら、カーソルも紙面も動かさない)。
 *
 * 1 手が覚えているのは、変えた場所ではなく「そのとき本文に置いていたカーソル」。図形・手書き・教材名を変えた手にも、
 * ずっと前に 1 枚目へ置いたカーソルが入っている (やり直す手に入るのは、元に戻すを押したときのカーソル)。いつもそこへ
 * 配ると、4 枚目の図形を戻しただけで紙面が 1 枚目へ飛ぶ。
 *
 * - 手がカーソルの居る所を変えたなら、そこへ配って見せる。離れた所も一緒に変えていて (すべて置換など)、そちらが
 *   もう見えているなら配らない。
 * - 関係の無い手なら、今の選択のままにする。そのカーソルが見えていて、ほかで打っていなければ、続きを打てるよう
 *   焦点だけ戻す。
 */
export function resolveHistoryCaret({
  before, restored, recorded, current, typing, isCaretShown, isAnyBlockShown,
}: HistoryCaretInput): { caret: TextFlowSelectionBookmark | null; selection: EditorHistorySelection } {
  const step = compareBodies(before, restored);
  const survives = (selection: TextFlowSelectionBookmark | null) =>
    !selection || !(step.removes(selection.anchor.blockId) || step.removes(selection.head.blockId));
  const touches = (selection: TextFlowSelectionBookmark | null) =>
    selection !== null && (step.touches(selection.anchor.blockId) || step.touches(selection.head.blockId));

  const held = survives(current.textSelection) ? current.textSelection : recorded.textSelection;
  const changedCaret = [recorded.textSelection, held].find(touches) ?? null;
  let caret: TextFlowSelectionBookmark | null = null;
  if (changedCaret) {
    if (isCaretShown(changedCaret) || !isAnyBlockShown(step.changedAwayFrom(changedCaret))) caret = changedCaret;
  } else if (held && !typing && isCaretShown(held)) {
    caret = held;
  }

  const takesRecordedBlock = (caret !== null && caret === recorded.textSelection)
    || (changedCaret === null && recorded.selectedId !== null && step.touches(recorded.selectedId))
    || (current.selectedId !== null && step.removes(current.selectedId));
  return {
    caret,
    selection: {
      selectedId: takesRecordedBlock ? recorded.selectedId : current.selectedId,
      textSelection: caret ?? held,
    },
  };
}

interface PlacedBlock {
  block: EditableBlock;
  /** 入れている箱・段組・問題・リスト。 */
  container: string | undefined;
  previous: string | undefined;
  next: string | undefined;
}

type Body = ReadonlyMap<string, PlacedBlock>;

/** 2 つの教材の本文を比べる。図形・紙の設定・教材名は見ない。 */
function compareBodies(before: SigmaDocument, after: SigmaDocument) {
  const old = readBody(before);
  const next = readBody(after);
  const rewritten = (id: string) => {
    const from = old.get(id);
    const to = next.get(id);
    if (!from || !to) return from !== to;
    return from.block !== to.block && !areStructurallyEqual(ownFields(from.block, old), ownFields(to.block, next));
  };
  const changed = (id: string) => rewritten(id)
    || old.get(id)?.previous !== next.get(id)?.previous
    || old.get(id)?.next !== next.get(id)?.next;
  const insideRewritten = (id: string): boolean => {
    const container = next.get(id)?.container;
    return container !== undefined && (rewritten(container) || insideRewritten(container));
  };
  return {
    removes: (id: string) => old.has(id) && !next.has(id),
    /** ブロックの中身・書式・並び・入れ物のどれかが変わるか。どちらの教材にも無い id は変わらない。 */
    touches: (id: string) => changed(id) || insideRewritten(id),
    /** `selection` とその隣を除いて、変わるブロック。今見えている教材に居るものだけ。 */
    changedAwayFrom: ({ anchor, head }: TextFlowSelectionBookmark): ReadonlySet<string> => {
      const near = new Set([anchor.blockId, head.blockId].flatMap((id) => (
        [id, old.get(id)?.previous, old.get(id)?.next, next.get(id)?.previous, next.get(id)?.next]
      )));
      return new Set([...old.keys()].filter((id) => !near.has(id) && changed(id)));
    },
  };
}

/** 本文のブロックを上から下の並びで引く。ヘッダー・フッターの文字も入る (本文の `content` には無い)。 */
function readBody(document: SigmaDocument): Body {
  const { header, footer } = document.pageLayout ?? {};
  const running = [header, footer].flatMap((region) => (
    region ? [region.blocks, ...(region.pageContents ?? []).map((page) => page.blocks)] : []
  ));
  const blocks = [...walkDocumentBlocks(document), ...running.flatMap((part) => [...collectBlocksById(part).values()])];
  const containers = new Map(blocks.flatMap((block) => (
    Object.values(block).filter(Array.isArray).flat().map((item) => [idOf(item), block.id] as const)
  )));
  return new Map(blocks.map((block, index) => [block.id, {
    block,
    container: containers.get(block.id),
    previous: blocks[index - 1]?.id,
    next: blocks[index + 1]?.id,
  }]));
}

/** 中に入れているブロックを除いた、ブロック自身の中身と設定。 */
function ownFields(block: EditableBlock, body: Body): Record<string, unknown> {
  return Object.fromEntries(Object.entries(block).filter(([, value]) => (
    !(Array.isArray(value) && value.every((item) => body.has(idOf(item) ?? "")))
  )));
}

function idOf(item: unknown): string | undefined {
  return typeof item === "object" && item !== null && "id" in item && typeof item.id === "string" ? item.id : undefined;
}
