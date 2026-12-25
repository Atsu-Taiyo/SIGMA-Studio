import { useLayoutEffect, useMemo, useRef, useState } from "react";

import type { SigmaDocument } from "@/features/document";
import { useLasting } from "@/lib/use-lasting";

import type { EditorExtensionContextValue } from "../editor-extension-context";
import { tEditor } from "./editor-translations";
import {
  createDocumentReplacementGate,
  type DocumentReplacementGate,
  type DocumentReplacementHold,
  type DocumentReplacementReason,
} from "./document-replacement-gate";

export interface DocumentReplacementGateHostPorts {
  isComposing(): boolean;
  flushPendingEdits(): void;
  announceRefusedInput(reason: DocumentReplacementReason): void;
  announceAbandoned(reason: DocumentReplacementReason): void;
}

/**
 * EditorShell が持つ、文書の差し替えの入口 (`document-replacement-gate.ts`)。入口は 1 つだけ作り、
 * 断っている理由を描画用の state にも写す (変更口は state ではなく `gate.lockReason()` を同期で読む)。
 */
export function useDocumentReplacementGate(ports: DocumentReplacementGateHostPorts): {
  gate: DocumentReplacementGate<SigmaDocument>;
  lockReason: DocumentReplacementReason | null;
} {
  const portsRef = useRef(ports);
  useLayoutEffect(() => {
    portsRef.current = ports;
  });
  const [lockReason, setLockReason] = useState<DocumentReplacementReason | null>(null);
  // 渡す関数は、入口が後で (変換の確定待ち・差し替えの途中に) 呼んだときに ref を読む。描画中には読まない。
  // eslint-disable-next-line react-hooks/refs
  const [gate] = useState(() => createDocumentReplacementGate<SigmaDocument>({
    isComposing: () => portsRef.current.isComposing(),
    flushPendingEdits: () => portsRef.current.flushPendingEdits(),
    onLockChange: setLockReason,
    announceRefusedInput: (reason) => portsRef.current.announceRefusedInput(reason),
    announceAbandoned: (reason) => portsRef.current.announceAbandoned(reason),
  }));
  return { gate, lockReason };
}

/** 共有教材の記録の切り替えを、短い停止として扱う上限。過ぎたら、終わるまで閲覧だけの教材として見せる。 */
export const SESSION_REPLACEMENT_LIMIT_MS = 3000;

/**
 * 共有教材の記録を切り替える間 (`DocumentSession.replacing`)、入口のロックを握る。握っている間は true。
 * 預かった線は放したその場で教材へ書かれて描かれるので、放すのは React の描画が終わってからにする。
 */
export function useSessionReplacementHold(gate: DocumentReplacementGate<SigmaDocument>, replacing: boolean): boolean {
  const lasting = useLasting(replacing, SESSION_REPLACEMENT_LIMIT_MS);
  const held = replacing && !lasting;
  const holdRef = useRef<DocumentReplacementHold | null>(null);
  useLayoutEffect(() => {
    if (held) {
      holdRef.current ??= gate.hold("outsideChange");
      return;
    }
    const hold = holdRef.current;
    holdRef.current = null;
    if (hold) queueMicrotask(() => {
      hold.landed();
      hold.finish();
    });
  }, [gate, held]);
  return held;
}

/** AI 以外の差し替えで断った入力の案内 (AI の承認・取り消しの文は AI の機能が持つ)。 */
export function documentReplacementInputRefusedText(reason: Exclude<DocumentReplacementReason, "aiEdit">): string {
  switch (reason) {
    case "open": return tEditor("replacement.openInputRefused");
    case "outsideChange": return tEditor("replacement.outsideChangeInputRefused");
    case "deletedMaterial": return tEditor("replacement.deletedMaterialInputRefused");
  }
}

/** AI 以外の差し替えを、変換が上限を超えて続いたのでやめたときの案内。 */
export function documentReplacementAbandonedText(reason: Exclude<DocumentReplacementReason, "aiEdit">): string {
  switch (reason) {
    case "open": return tEditor("replacement.openAbandoned");
    case "outsideChange": return tEditor("replacement.outsideChangeAbandoned");
    case "deletedMaterial": return tEditor("replacement.deletedMaterialAbandoned");
  }
}

/** AI 以外の差し替えの間に、取り消しや図形のコマンドを断ったときの案内。 */
export function documentReplacementInProgressText(reason: Exclude<DocumentReplacementReason, "aiEdit">): string {
  switch (reason) {
    case "open": return tEditor("replacement.openInProgress");
    case "outsideChange": return tEditor("replacement.outsideChangeInProgress");
    case "deletedMaterial": return tEditor("replacement.deletedMaterialInProgress");
  }
}

const DOCUMENT_REPLACEMENT_GUARD_PRESENTATION = {
  highlightedBlockClassName: "",
  readOnlyBlockClassName: "document-replacement-locked-block",
  characterClassName: "",
  atomClassName: "",
};

/**
 * 差し替えの間、本文のすべてのブロックで入力を断る。ブロックは編集できるまま (`refusesInputInPlace`) にして
 * 編集面で断り、案内を出し、入口に断ったことを数えさせる (R35 (4)、R36)。
 */
export function documentReplacementLockExtensions(
  blockedMessage: string,
  onRefused: () => void,
): EditorExtensionContextValue {
  const policy: EditorExtensionContextValue = {
    textFlowEditPolicy: {
      guards: [],
      lockAll: {
        guardId: "document-replacement-in-progress",
        blockedMessage,
        presentation: DOCUMENT_REPLACEMENT_GUARD_PRESENTATION,
        highlight: false,
        refusesInputInPlace: true,
        onRefused,
      },
    },
  };
  return { ...policy, auxiliarySurfaceExtensions: policy };
}

/** 断っている間だけロックの拡張を返す。理由が同じ間は同じオブジェクト (本文ユニットの props なので)。 */
export function useDocumentReplacementLockExtensions(
  lockReason: DocumentReplacementReason | null,
  messageFor: (reason: DocumentReplacementReason) => string,
  onRefused: () => void,
): EditorExtensionContextValue | undefined {
  const message = lockReason ? messageFor(lockReason) : null;
  return useMemo(
    () => message === null ? undefined : documentReplacementLockExtensions(message, onRefused),
    [message, onRefused],
  );
}
