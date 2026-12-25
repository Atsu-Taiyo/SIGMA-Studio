"use client";

import { SEARCH_QUERY_EVENT } from "@/components/editor/editor-shell/constants";
import type { DocumentChange } from "@/components/editor/editor-shell/types";
import { scrollToShownElement } from "@/components/editor/page-canvas/visible-block-pieces";
import { shouldDispatchSearchQuery } from "@/components/editor/search-query-dispatch";
import { setLatestSearchQuery } from "@/components/tiptap/search-highlight-extension";
import { inlineNodesToPlainText,type InlineNode,type SigmaBlock,type SigmaDocument } from "@/features/document";
import { countTextMatches,findFirstBlockWithText,replaceInDocument } from "@/features/text-editing";
import { findBlock,updateBlockInDocument,type EditableBlock } from "@/lib/document-tree";
import { useEffect,useMemo,useRef,useState } from "react";
import { tEditor } from "./editor-translations";

export function useDocumentSearchState() {
  const [searchQuery, setSearchQuery] = useState("");
  /** 直近に検索ハイライトへ通知した検索語 (未通知なら null)。 */
  const lastDispatchedSearchQueryRef = useRef<string | null>(null);
  const [replaceText, setReplaceText] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [replaceOpen, setReplaceOpen] = useState(false);
  useEffect(() => {
    // これから生まれるエディタが初期 state に使う「現在の検索語」はシェルが宣言する
    // (マウント時の空文字も含めて必ず通るので、前のシェルの検索語を引きずらない)。
    setLatestSearchQuery(searchQuery);

    // 通知は検索語が変わった時だけ。文書は deps に入れない — ハイライトは各エディタの
    // プラグイン state に入った検索語と doc から毎回導出されるので、打鍵のたびに通知し直すと
    // 本文ユニット数だけ ProseMirror の transaction が増えるだけで表示は変わらない。
    if (!shouldDispatchSearchQuery(lastDispatchedSearchQueryRef.current, searchQuery)) {
      return;
    }

    // Debounced so per-keystroke highlight updates don't re-render the document.
    const timeoutId = window.setTimeout(() => {
      lastDispatchedSearchQueryRef.current = searchQuery;
      window.dispatchEvent(new CustomEvent(SEARCH_QUERY_EVENT, { detail: { query: searchQuery } }));
    }, searchQuery ? 150 : 0);
    return () => window.clearTimeout(timeoutId);
  }, [searchQuery]);

  return { searchOpen, setSearchOpen, replaceOpen, setReplaceOpen, searchQuery, setSearchQuery, replaceText, setReplaceText };
}

/**
 * 見つけた文字が描かれている行へ送る。印の付かない所 (数式など) はブロックの始まりへ送る。
 * 印は打鍵から少し遅れて付くので、すぐに次へ進むと前の検索語の印が残っている。先に今の検索語を知らせる。
 */
function scrollToMatch(blockId: string, query: string): void {
  window.dispatchEvent(new CustomEvent(SEARCH_QUERY_EVENT, { detail: { query } }));
  const block = window.document.getElementById(blockId);
  const target = block?.querySelector<HTMLElement>(".search-match-highlight") ?? block;
  if (target) scrollToShownElement(target);
}

/** ブロックが自分で持つ文字。中に持つブロックは、それぞれの id で探される。 */
function ownText(block: EditableBlock | null): InlineNode[] {
  switch (block?.type) {
    case "section": return [{ type: "text", text: block.title }];
    case "boxBlock": return block.title ?? [];
    case "heading": case "paragraph": case "listItem": return block.children;
    default: return [];
  }
}

/** ブロックが自分で持つ文字の、`from` 文字目から後ろの最初の 1 つを換える (数式は 1 文字と数え、中は換えない)。`end` は換えた後の文字の終わり。 */
function replaceOne(block: EditableBlock | null, query: string, by: string, from: number): { block: EditableBlock; at: number; end: number } | null {
  const children = ownText(block), textOf = (child: InlineNode) => child.type === "text" ? child.text : "\n";
  const at = children.map(textOf).join("").indexOf(query, from), to = at + query.length;
  if (!block || at < 0) return null;
  let end = 0;
  const next = children.map((child) => {
    const start = end, text = textOf(child);
    end += text.length;
    if (child.type !== "text" || end <= at || start >= to) return child;
    // 書式の切れ目をまたぐ所は、始まりの文字の書式で換える。
    return { ...child, text: text.slice(0, Math.max(0, at - start)) + (start <= at ? by : "") + text.slice(to - start) };
  });
  const own = block.type === "section" ? { title: inlineNodesToPlainText(next) } : block.type === "boxBlock" ? { title: next } : { children: next };
  return { block: { ...block, ...own } as EditableBlock, at, end: at + by.length };
}

interface SearchCommandPorts {
  document: SigmaDocument;
  selectedId: string | null;
  searchQuery: string;
  replaceText: string;
  /**
   * 紙面に描かれていないブロック (畳んだ表示)。探さず数えない。置換はそのまま文書の変更口へ渡し、
   * 見えないブロックを書き換える変更は変更口が断る (断った理由は変更口が出す)。
   */
  hiddenBlockIds?: ReadonlySet<string>;
  /**
   * 表示の絞り込み (設定 > 表示) で紙面に描かれていないブロック。探さず数えず、置換もしない
   * (変更口はこれを断らないので、置換の側で避ける。見えないまま書き換えない)。
   */
  skippedBlockIds?: ReadonlySet<string>;
  setSelectedId: (id: string) => void;
  setStatusMessage: (message: string) => void;
  /** 文書を変えたら true。断ったら false (理由は変更口が出しているので、ここでは何も言わない)。 */
  commitDocumentChange: (change: DocumentChange) => boolean | void;
}
export function useDocumentSearchCommands({ document, selectedId, searchQuery, replaceText, hiddenBlockIds: collapsedBlockIds, skippedBlockIds, setSelectedId, setStatusMessage, commitDocumentChange }: SearchCommandPorts) {
  const hiddenBlockIds = useMemo(
    () => !skippedBlockIds || skippedBlockIds.size === 0
      ? collapsedBlockIds
      : !collapsedBlockIds || collapsedBlockIds.size === 0
        ? skippedBlockIds
        : new Set([...collapsedBlockIds, ...skippedBlockIds]),
    [collapsedBlockIds, skippedBlockIds],
  );
  const findNext = () => {
    const match = findFirstBlockWithText(document.content, searchQuery, selectedId, "next", hiddenBlockIds);
    if (!match) {
      setStatusMessage(tEditor("status.noSearchResults"));
      return;
    }

    setSelectedId(match.id);
    scrollToMatch(match.id, searchQuery);
    setStatusMessage(tEditor("status.searchResultSelected"));
  };

  const findPrevious = () => {
    const match = findFirstBlockWithText(document.content, searchQuery, selectedId, "previous", hiddenBlockIds);
    if (!match) {
      setStatusMessage(tEditor("status.noSearchResults"));
      return;
    }

    setSelectedId(match.id);
    scrollToMatch(match.id, searchQuery);
    setStatusMessage(tEditor("status.searchResultSelected"));
  };

  /** 換えた後のブロックの文字と、換えた所の終わり。その文字のままなら続きはその後ろから探し、換えた後の文字をもう一度換えない。 */
  const replacedRef = useRef(new Map<string, number>());
  /** いま見せている所 (選んでいるブロック) から数えて最初の 1 つだけを換えて、次の 1 つを見せる。続けて押すと、そこが換わる。 */
  const replaceNext = () => {
    const query = searchQuery.trim();
    const textOf = (block: EditableBlock | null) => [block?.id, query, replaceText, inlineNodesToPlainText(ownText(block))].join("\n");
    /** `from` のブロックから数えて最初の、まだ換えていない 1 つ。最後まで来たら、残っている先頭へ回る。 */
    const replaceFrom = (from: string | null, searched: SigmaDocument) => {
      // 数式の中は換えられないので、探す所から外す。
      const content = JSON.parse(JSON.stringify(searched.content, (key, value) => key === "tex" ? "\n" : value)) as SigmaBlock[];
      const find = (id: string | null, direction: "next" | "previous") => findFirstBlockWithText(content, query, id, direction, hiddenBlockIds)?.id;
      const next = find(from, "next");
      // `from` に (紙面に出ている) 換える文字があれば、次の所の 1 つ前がそれになる。
      const first = next && find(next, "previous") === from ? from : next, seen = new Set<string>();
      for (let id = first; id && !seen.has(id); id = find(id, "next")) {
        const block = findBlock(searched, id), replaced = replaceOne(block, query, replaceText, replacedRef.current.get(textOf(block)) ?? 0);
        if (replaced) return replaced;
        seen.add(id);
      }
      return null;
    };
    const replaced = replaceFrom(selectedId, document);
    if (!replaced) {
      setStatusMessage(tEditor("status.nothingToReplace"));
      return;
    }

    const { block: { id }, at, end } = replaced;
    const replace = (searched: SigmaDocument) => updateBlockInDocument(searched, id, (block) => replaceOne(block, query, replaceText, at)?.block ?? block);
    if (commitDocumentChange(replace) === false) {
      return;
    }
    replacedRef.current.set(textOf(replaced.block), end);
    const shown = replaceFrom(id, replace(document))?.block.id ?? id;
    setSelectedId(shown);
    scrollToMatch(shown, searchQuery);
    setStatusMessage(tEditor("status.replacedOne"));
  };

  const replaceAll = () => {
    const count = countTextMatches(document.content, searchQuery, hiddenBlockIds);
    if (count === 0) {
      setStatusMessage(tEditor("status.nothingToReplace"));
      return;
    }

    if (commitDocumentChange((current) => replaceInDocument(current, searchQuery, replaceText, true, { skipBlockIds: skippedBlockIds })) === false) {
      return;
    }
    setStatusMessage(tEditor("status.replacedMany", { matches: count }));
  };

  const searchMatchCount = useMemo(
    () => countTextMatches(document.content, searchQuery, hiddenBlockIds),
    [document.content, hiddenBlockIds, searchQuery],
  );

  return { findNext, findPrevious, replaceNext, replaceAll, searchMatchCount };
}
