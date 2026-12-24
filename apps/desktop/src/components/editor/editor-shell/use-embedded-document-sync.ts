"use client";

import { type SigmaDocument } from "@/features/document";
import { areWholeDocumentsEquivalent } from "@/lib/whole-document-equivalence";
import { ensureEditableBody } from "@/lib/document-tree";
import { useCallback,useEffect,useRef } from "react";
import { documentHistoryKey } from "./document-history-key";
import type { EmbeddedEditorHost } from "./document-lifecycle-types";

interface EmbeddedDocumentPorts {
  embeddedHost?: EmbeddedEditorHost;
  document: SigmaDocument;
  initialDocument: SigmaDocument;
  currentDocument: () => SigmaDocument;
  acceptDocument: (document: SigmaDocument) => void;
}
const historyKeys = new WeakMap<SigmaDocument, string>();
function cachedHistoryKey(document: SigmaDocument) {
  let key = historyKeys.get(document);
  if (key === undefined) {
    key = documentHistoryKey(document);
    historyKeys.set(document, key);
  }
  return key;
}

export function useEmbeddedDocumentSync({ embeddedHost, document, initialDocument, currentDocument, acceptDocument }: EmbeddedDocumentPorts) {
  const lastEmbeddedInputRef = useRef(embeddedHost?.document);
  const lastEmittedEmbeddedDocumentRef = useRef(document);
  // ホストのonSaveがawait後に古いスナップショットをonChange経由で送り返す(エコー)
  // ことがある。それを外部更新と誤認してresetEditorDocumentを呼ぶと、再度dirty化
  // →自動保存→再エコー…と自走するループになる(スピナーが止まらない/入力が
  // フリッカーする不具合の原因)。ここではエディタ自身がembeddedHost.onChangeへ
  // 渡した文書を直近MAX_EMBEDDED_ECHO_KEYS件だけ覚えておき、同じdocId内で同じ内容
  // (documentHistoryKeyが等しいもの)が戻ってきたらエコーとして無視する。キーは
  // 戻ってきた文書が渡した文書そのものでないときにだけ作る。手書きの1画ごとに大きな
  // 文書全体を文字列にすると、続けて書く手が待たされる。docIdが変わる本物の
  // ドキュメント切替はこの記録に関わらず常に受け入れる。
  const MAX_EMBEDDED_ECHO_KEYS = 50;
  const emittedDocumentsRef = useRef<SigmaDocument[]>(embeddedHost ? [initialDocument] : []);
  const rememberEmittedDocument = useCallback((emitted: SigmaDocument) => {
    const seen = emittedDocumentsRef.current;
    if (seen.includes(emitted)) {
      return;
    }
    seen.push(emitted);
    if (seen.length > MAX_EMBEDDED_ECHO_KEYS) {
      seen.shift();
    }
  }, []);
  const isEcho = useCallback((input: SigmaDocument) => {
    const seen = emittedDocumentsRef.current;
    if (seen.includes(input)) {
      return true;
    }
    const key = cachedHistoryKey(input);
    return seen.some((emitted) => cachedHistoryKey(emitted) === key);
  }, []);

  useEffect(() => {
    const nextInput = embeddedHost?.document;
    if (!nextInput || nextInput === lastEmbeddedInputRef.current) {
      return;
    }
    lastEmbeddedInputRef.current = nextInput;

    // ホストが本文の空な文書を送り続けても往復しないよう、比較は「直したあと」で行う
    // (`ensureEditableBody` は冪等・id 固定なので、直した結果は毎回同じ値になる)。
    const nextDocument = ensureEditableBody(nextInput).document;
    if (
      nextDocument === currentDocument()
      || areWholeDocumentsEquivalent(nextDocument, currentDocument())
    ) {
      return;
    }

    const isGenuineDocumentSwitch = nextInput.docId !== currentDocument().docId;
    if (!isGenuineDocumentSwitch && isEcho(nextInput)) {
      return;
    }

    lastEmittedEmbeddedDocumentRef.current = nextInput;
    acceptDocument(nextDocument);
  }, [embeddedHost?.document, currentDocument, acceptDocument, isEcho]);

  useEffect(() => {
    if (!embeddedHost || document === lastEmittedEmbeddedDocumentRef.current) {
      return;
    }
    lastEmittedEmbeddedDocumentRef.current = document;
    rememberEmittedDocument(document);
    embeddedHost.onChange(document);
  }, [document, embeddedHost, rememberEmittedDocument]);

 }
