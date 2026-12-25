import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

import { countDecorationFullWalk } from "./decoration-walk-metrics";

const SEARCH_QUERY_EVENT = "sigma-studio:search-query";
const searchHighlightKey = new PluginKey<{ query: string }>("searchHighlight");

/**
 * いま本文に印を付けている検索語。書くのは `markSearchQuery` だけ。通知はイベント 1 本なので、通知より後に
 * 生まれたエディタ (タブ切替やページ増加で新しく載った本文ユニット) は、この値で始まる。
 */
let markedQuery = "";

/**
 * 本文にある `query` に印を付ける (空なら消す)。検索の欄が、開いている間だけ使う。印は各エディタの文字から毎回
 * 導かれるので、教材が変わっただけでは呼ばなくてよい (呼ぶと、本文ユニットの数だけ transaction が増える)。
 */
export function markSearchQuery(query: string): void {
  if (query === markedQuery) {
    return;
  }
  markedQuery = query;
  window.dispatchEvent(new CustomEvent(SEARCH_QUERY_EVENT, { detail: { query } }));
}

export const SearchHighlightExtension = Extension.create({
  name: "searchHighlight",

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: searchHighlightKey,
        state: {
          init: () => ({ query: markedQuery }),
          apply(transaction, previous) {
            const query = transaction.getMeta(searchHighlightKey);
            if (typeof query === "string") {
              return { query };
            }

            return previous;
          },
        },
        props: {
          decorations(state) {
            const query = searchHighlightKey.getState(state)?.query.trim();
            if (!query) {
              return DecorationSet.empty;
            }

            const decorations: Decoration[] = [];
            countDecorationFullWalk();
            state.doc.descendants((node, position) => {
              if (!node.isText || !node.text) {
                return;
              }

              let fromIndex = 0;
              while (fromIndex <= node.text.length) {
                const matchIndex = node.text.indexOf(query, fromIndex);
                if (matchIndex < 0) {
                  break;
                }

                decorations.push(
                  Decoration.inline(position + matchIndex, position + matchIndex + query.length, {
                    class: "search-match-highlight",
                  }),
                );
                fromIndex = matchIndex + query.length;
              }
            });

            return DecorationSet.create(state.doc, decorations);
          },
        },
        view(view) {
          const listener = (event: Event) => {
            const query = event instanceof CustomEvent && typeof event.detail?.query === "string" ? event.detail.query : "";
            view.dispatch(view.state.tr.setMeta(searchHighlightKey, query));
          };

          window.addEventListener(SEARCH_QUERY_EVENT, listener);
          return {
            destroy() {
              window.removeEventListener(SEARCH_QUERY_EVENT, listener);
            },
          };
        },
      }),
    ];
  },
});
