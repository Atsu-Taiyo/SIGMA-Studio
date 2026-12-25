"use client";
import { normalizeOverlaySnapshot, type OverlayShape, type OverlaySnapshot, type PageOverlay } from "@/features/document";
import { useCallback, useEffect, useRef, type RefObject } from "react";
import { flushSync } from "react-dom";
import type { MeasuredBlock } from "../overlay-canvas/anchor";
import { connectUnanchoredShapesToBody, isUnconnected, type BodyPageBand } from "../overlay-canvas/connect-unanchored-shapes";
import { areOverlayAnchorsEqual, withAncestorGroupIds } from "../overlay-canvas/reanchor-model";
import { isTextFlowMeasurementReady } from "../text-flow/measurement-revision";

/**
 * 開いた直後は計測が続けて変わる。最後の変化からこれだけ静かなら、紙面を組み終えたとみなす。計測した行の位置で
 * 繋いでよいかは、時間では決めない (`linesAreSettled`)。
 */
const OPEN_SETTLE_MS = 300;
/** 本文の描き込みを待つ上限 (回数 × `OPEN_SETTLE_MS`)。越えたら今回は繋がない。 */
const MAX_SETTLE_ATTEMPTS = 20;
/** 本文を変える入力。改行や削除のキーは、エディタが `keydown` で処理し、`beforeinput` が来ない。 */
const EDITING_EVENTS = ["keydown", "beforeinput", "paste", "cut", "drop"] as const;

interface ConnectUnanchoredOnOpenInputs {
  docId: string;
  /**
   * 繋ぐ教材か。ホワイトボード (図形は絶対座標)、PowerPoint / PDF の取り込みのように紙面の座標そのものが
   * 正本の教材 (`metadata.source.layoutMode: "fixedOverlay"`)、書き込まない読み取り面では false。
   */
  enabled: boolean;
  /** 紙面の一部を描いていない間 (設定 > 表示 の絞り込み)。本文の高さが本来と違うので、外れるまで待つ。 */
  paused: boolean;
  flowRef: RefObject<HTMLDivElement | null>;
  /** 図形が繋げるブロック (入れ子を含む) の実測。本文の幾何が動くたびに新しい配列になる。 */
  blocks: MeasuredBlock[];
  /** `blocks` の行が、いま描かれている位置にあるか。だめなら測り直され、新しい `blocks` が来る。 */
  linesAreSettled: () => boolean;
  /** 残っている測り直しをその場で済ませて、いま描かれている位置の `blocks` を返す。まだ決まらなければ null。 */
  settleLines: () => MeasuredBlock[] | null;
  band: BodyPageBand;
  overlayRef: RefObject<PageOverlay>;
  onReanchorOverlayRef: RefObject<(overlay: PageOverlay, base: OverlaySnapshot) => void>;
  /** 書き換えない図形 (機能が守る `preservedShapeIds` と AI が編集中の `lockedShapeIds`)。 */
  untouchableShapeIdsRef: RefObject<ReadonlySet<string>>;
}

/**
 * 教材を開いたとき、本文と繋がっていない図形 (錨が無い・ページに固定) を、その図形がある高さの本文へ 1 回だけ
 * 繋ぐ。すでに繋がっている図形は変えない。どこへ繋ぐかは `connectUnanchoredShapesToBody`。
 *
 * 落ち着く前に本文を直し始めたら、直す前に、いま描かれている高さで繋ぐ。直した後の高さで繋ぐと、図形は横にあった
 * 文字に付いていかず、元の場所に残る。
 *
 * 開いている間に後から入った図形には使わない: 貼り付けなど、その場で選んだ繋ぎ方を操作の途中で書き換えない。
 * 錨の無い図形は、これまでどおり計測のたびの補修 (`attachUnanchoredShapesToMeasuredBlocks`) が繋ぐ。
 *
 * 返す関数は、この 1 回がまだ済んでいないか (紙面が落ち着くのを待っている間)。その間は計測のたびの補修を
 * 止める: 落ち着く前の高さで繋ぐと、ページ割りが動いた後の別の本文 (次のページの段組など) へ付く (item 378)。
 * 落ち着くのを待ちきれずにやめたときは済んだとみなし、補修に任せる。
 */
export function useConnectUnanchoredOnOpen({
  docId,
  enabled,
  paused,
  flowRef,
  blocks,
  linesAreSettled,
  settleLines,
  band,
  overlayRef,
  onReanchorOverlayRef,
  untouchableShapeIdsRef,
}: ConnectUnanchoredOnOpenInputs): () => boolean {
  type OpeningShape = Pick<OverlayShape, "id" | "type" | "x" | "y" | "rotation" | "parentId" | "anchor">;
  const passRef = useRef<{ docId: string; done: boolean; gaveUp?: boolean; openingShapes?: ReadonlyMap<string, OpeningShape> }>({ docId, done: false });
  const { pageStridePx, contentTopPx, contentHeightPx } = band;

  useEffect(() => {
    if (passRef.current.docId !== docId) {
      passRef.current = { docId, done: false };
    }
    const pass = passRef.current;
    if (pass.done) {
      return;
    }
    if (!enabled) {
      pass.done = true;
      return;
    }
    // 表示の絞り込みや計測待ちの間に追加された図形は、開いた教材の補修対象ではない。
    // 待ち始める前の位置と錨も保持し、その後に人が動かした図形を補修で上書きしない。
    const openingShapes = pass.openingShapes ??= new Map<string, OpeningShape>(
      normalizeOverlaySnapshot(overlayRef.current?.overlaySnapshot).shapes.map((shape) => [shape.id, {
        id: shape.id, type: shape.type, x: shape.x, y: shape.y, rotation: shape.rotation, parentId: shape.parentId,
        anchor: structuredClone(shape.anchor),
      }]),
    );
    if (paused || blocks.length === 0) {
      return;
    }

    let timer: number | null = null;
    let attempts = 0;
    // 本文の幾何が動くたびにこの effect が貼り直され、待ちも初めからになる (最後の変化から静けさを数える)。
    const attempt = () => {
      timer = null;
      if (pass.done) {
        return;
      }
      const flow = flowRef.current;
      if (flow === null || !isTextFlowMeasurementReady(flow)) {
        attempts += 1;
        if (attempts < MAX_SETTLE_ATTEMPTS) {
          timer = window.setTimeout(attempt, OPEN_SETTLE_MS);
        } else {
          pass.gaveUp = true;
        }
        return;
      }
      if (!linesAreSettled()) {
        return;
      }
      connect(blocks);
    };
    const connect = (measured: MeasuredBlock[]) => {
      pass.done = true;
      const overlay = overlayRef.current;
      const snapshot = overlay?.overlaySnapshot;
      if (!overlay || !snapshot) {
        return;
      }
      const normalized = normalizeOverlaySnapshot(snapshot);
      const untouchable = new Set(untouchableShapeIdsRef.current);
      const currentIds = new Set(normalized.shapes.map((shape) => shape.id));
      for (const id of openingShapes.keys()) {
        if (!currentIds.has(id)) untouchable.add(id);
      }
      for (const shape of normalized.shapes) {
        const original = openingShapes.get(shape.id);
        if (!original || original.x !== shape.x || original.y !== shape.y ||
          original.rotation !== shape.rotation || original.parentId !== shape.parentId ||
          original.anchor?.type !== shape.anchor?.type || !areOverlayAnchorsEqual(original.anchor, shape.anchor)) {
          untouchable.add(shape.id);
        }
      }
      // 部品だけを守ると親と兄弟だけが別の錨へ移り、図が裂ける。移動元と移動先の祖先を両方守る。
      const protectedGroups = withAncestorGroupIds(normalized.shapes,
        withAncestorGroupIds([...openingShapes.values()], untouchable));
      const shapes = connectUnanchoredShapesToBody(
        normalized.shapes,
        measured,
        { pageStridePx, contentTopPx, contentHeightPx },
        { untouchableShapeIds: protectedGroups },
      );
      if (shapes === normalized.shapes) {
        return;
      }
      const nextOverlay: PageOverlay = {
        ...overlay,
        overlaySnapshot: { ...normalized, shapes },
        updatedAt: new Date().toISOString(),
      };
      overlayRef.current = nextOverlay;
      // 本文の変更ではない派生の書き換えなので、undo の段を増やさない (削除後の付け替えと同じ口)。
      onReanchorOverlayRef.current?.(nextOverlay, normalized);
    };
    timer = window.setTimeout(attempt, OPEN_SETTLE_MS);

    const flow = flowRef.current;
    // 描き終えてから入力を渡す: 図形の横の文字は、直す前の本文から控える (`useFiguresFollowText`)。
    const connectBeforeEdit = () => {
      if (!flow || pass.done || pass.gaveUp || !isTextFlowMeasurementReady(flow) ||
        !overlayRef.current?.overlaySnapshot?.shapes.some(isUnconnected)) {
        return;
      }
      const measured = settleLines();
      if (measured) {
        flushSync(() => connect(measured));
      }
    };
    EDITING_EVENTS.forEach((type) => flow?.addEventListener(type, connectBeforeEdit, true));
    return () => {
      if (timer !== null) {
        window.clearTimeout(timer);
      }
      EDITING_EVENTS.forEach((type) => flow?.removeEventListener(type, connectBeforeEdit, true));
    };
  }, [blocks, contentHeightPx, contentTopPx, docId, enabled, flowRef, linesAreSettled, onReanchorOverlayRef, overlayRef, pageStridePx, paused, settleLines, untouchableShapeIdsRef]);

  return useCallback(() => {
    const pass = passRef.current;
    return enabled && (pass.docId !== docId || (!pass.done && !pass.gaveUp));
  }, [docId, enabled]);
}
