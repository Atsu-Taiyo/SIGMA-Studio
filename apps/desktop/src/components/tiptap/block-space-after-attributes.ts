import { Plugin } from "@tiptap/pm/state";

import {
  BLOCK_SPACE_AFTER_CSS_VARIABLE,
  blockSpaceAfterFromStyleValue,
  blockSpaceAfterStyleAttr,
  LIST_INDENT_CSS_VARIABLE,
  LIST_ITEM_SPACE_AFTER_CSS_VARIABLE,
  listIndentFromStyleValue,
  listIndentStyleAttr,
  listItemSpaceAfterStyleAttr,
  orderedListMarkerDataAttr,
} from "@/features/document";

/**
 * ブロック下余白 (`spaceAfterPx`) を ProseMirror の doc へ載せる属性の定義。本文 (`SigmaDocTextAttrs`) と
 * 図中テキスト (`OverlayTextBlockAttrs`) が **同じ定義** を使う — 面ごとに書くと、片方だけ
 * 往復から落ちる (保存すると消える) 食い違いが起きる。
 *
 * どれも `keepOnSplit: false`: 「このブロックの下の余白」なので、Enter で割ったときは前半が持つ。
 */

/** 段落・見出し・リストの下余白。DOM へ出す — 編集面・静的描画・印刷/PDF が同じ custom property を読む。 */
export const BLOCK_SPACE_AFTER_ATTRIBUTE = {
  default: null,
  keepOnSplit: false,
  parseHTML: (element: HTMLElement) => blockSpaceAfterFromStyleValue(
    element.style.getPropertyValue(BLOCK_SPACE_AFTER_CSS_VARIABLE),
  ),
  renderHTML: (attributes: Record<string, unknown>) => blockSpaceAfterStyleAttr(attributes.spaceAfterPx),
};

/**
 * リスト項目 (`li`) の下余白の **描画側**。値の持ち主は先頭段落の {@link LIST_ITEM_LEADING_SPACE_AFTER_ATTRIBUTE}
 * (項目の id を持ち、分割・再構成を生き残る) で、`li` には専用の変数だけを書く。
 */
export const LIST_ITEM_SPACE_AFTER_ATTRIBUTE = {
  default: null,
  keepOnSplit: false,
  parseHTML: (element: HTMLElement) => blockSpaceAfterFromStyleValue(
    element.style.getPropertyValue(LIST_ITEM_SPACE_AFTER_CSS_VARIABLE),
  ),
  renderHTML: (attributes: Record<string, unknown>) => listItemSpaceAfterStyleAttr(attributes.spaceAfterPx),
};

/**
 * リスト項目の下余白の **保存側**。描かない — 先頭段落に通常のブロック余白として描くと、
 * 同じ余白が二重になる。HTML からは、先頭の段落に限って親の `li` が書いた専用変数を読み戻す
 * (payload を持たない貼り付け: 切り取り・別の編集面からのコピー。継続行は項目の値を持たない)。
 */
export const LIST_ITEM_LEADING_SPACE_AFTER_ATTRIBUTE = {
  default: null,
  keepOnSplit: false,
  parseHTML: (element: HTMLElement) => {
    const item = element.parentElement;
    return item?.tagName === "LI" && item.firstElementChild === element
      ? blockSpaceAfterFromStyleValue(item.style.getPropertyValue(LIST_ITEM_SPACE_AFTER_CSS_VARIABLE))
      : null;
  },
  renderHTML: () => ({}),
};

/**
 * リストの字下げ (`ListNode.indentEm`) と番号の形式 (`ListNode.markerStyle`)。本文と図中テキストが
 * 同じ定義を使う。どちらも DOM へ出す — `document-surface.css` が字下げの変数と `data-list-marker`
 * を読み、静的描画も同じものを書く。
 */
export const LIST_INDENT_ATTRIBUTE = {
  default: null,
  parseHTML: (element: HTMLElement) => listIndentFromStyleValue(
    element.style.getPropertyValue(LIST_INDENT_CSS_VARIABLE),
  ),
  renderHTML: (attributes: Record<string, unknown>) => listIndentStyleAttr(attributes.indentEm),
};

export const ORDERED_LIST_MARKER_STYLE_ATTRIBUTE = {
  default: null,
  parseHTML: (element: HTMLElement) => orderedListMarkerDataAttr(element.getAttribute("data-list-marker")) ?? null,
  renderHTML: (attributes: Record<string, unknown>) => {
    const marker = orderedListMarkerDataAttr(attributes.markerStyle);
    return marker ? { "data-list-marker": marker } : {};
  },
};

/**
 * `li` が描く下余白を、保存する値 (先頭段落の {@link LIST_ITEM_LEADING_SPACE_AFTER_ATTRIBUTE}) にそろえる。
 *
 * 項目の途中で割ると、`tr.split` は段落の属性を後半へ複製するが、`li` の属性は `keepOnSplit` に従って落ちる。
 * そのままだと保存には余白があるのに画面には無く、ページをまたいだ続き (保存の形から描く) と行がずれて切れる。
 */
export function createListItemSpaceAfterSyncPlugin(): Plugin {
  return new Plugin({
    appendTransaction: (transactions, _oldState, newState) => {
      if (!transactions.some((transaction) => transaction.docChanged)) return null;
      const transaction = newState.tr;
      newState.doc.descendants((node, pos) => {
        if (node.type.name === "listItem") {
          const saved = node.firstChild?.attrs.listItemSpaceAfterPx ?? null;
          if ((node.attrs.spaceAfterPx ?? null) !== saved) transaction.setNodeAttribute(pos, "spaceAfterPx", saved);
        }
        return !node.isTextblock && !node.isLeaf;
      });
      return transaction.docChanged ? transaction.setStoredMarks(newState.storedMarks) : null;
    },
  });
}
