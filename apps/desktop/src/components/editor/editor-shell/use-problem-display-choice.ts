"use client";

import { useEffect, useState } from "react";

import type { SigmaDocument } from "@/features/document";
import {
  FULL_PROBLEM_DISPLAY,
  isProblemDisplayFiltered,
  toggleProblemDisplayPart,
  type ProblemDisplay,
  type ProblemDisplayPart,
} from "@/features/rendering/core";
import { useStableCallback } from "@/lib/react/use-stable-callback";

import { keepDisplay, openedDisplay, withAnswerSpaces } from "../notebook/problem-view";

export interface ProblemDisplayChoice {
  display: ProblemDisplay;
  toggle: (part: ProblemDisplayPart) => void;
  /** すべて表示に戻す。`once` なら、iPad のノートでも次に開いたときの表示は変えない。 */
  showAll: (options?: { once?: boolean }) => void;
}

/**
 * 設定 > 表示。「問題だけ」「解答だけ」など、紙面に出す領域の絞り込み。教材には書かず、画面を見ている間だけの状態。
 * 教材 (タブ) ごとに持ち、絞っていない教材は載せない。
 * 絞っている間も編集面はそのまま: 隠した領域を描かないだけで、見えている領域はふだんどおり編集できる。
 *
 * iPad のノート (`note`) は、解く前に答えが見えないよう、模範解答のある教材を「問題だけ」で開く。解答欄は残し、
 * 選んだ表示は端末が教材ごとに覚える (`notebook/problem-view.ts`)。
 */
export function useProblemDisplayChoice(fileId: string, note: SigmaDocument | undefined): ProblemDisplayChoice {
  const [opened] = useState(() => note && { docId: note.docId, display: openedDisplay(note) });
  const [byFile, setByFile] = useState<ReadonlyMap<string, ProblemDisplay>>(
    () => new Map(opened && isProblemDisplayFiltered(opened.display) ? [[fileId, opened.display]] : []),
  );
  const display: ProblemDisplay = byFile.get(fileId) ?? FULL_PROBLEM_DISPLAY;
  // 初めて開いたときの表示も覚える。あとから自分で書き足した解答は、次に開いても隠れない。
  useEffect(() => {
    if (opened) keepDisplay(opened.docId, opened.display);
  }, [opened]);

  const show = (next: ProblemDisplay, once = false) => {
    if (next === display) return;
    setByFile((current) => {
      const updated = new Map(current);
      if (isProblemDisplayFiltered(next)) updated.set(fileId, next);
      else updated.delete(fileId);
      return updated;
    });
    if (note && !once) keepDisplay(note.docId, next);
  };
  const toggle = useStableCallback((part: ProblemDisplayPart) => {
    const next = toggleProblemDisplayPart(display, part);
    show(note && next !== display ? withAnswerSpaces(next, note, display.answerSpaces) : next);
  });
  const showAll = useStableCallback((options?: { once?: boolean }) => show(FULL_PROBLEM_DISPLAY, options?.once));
  return { display, toggle, showAll };
}
