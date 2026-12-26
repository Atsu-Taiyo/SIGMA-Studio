import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

import { INLINE_MATH_GLUE_CLASS_NAME, inlineMathJoinsPrecedingText } from "@/features/rendering/adapters";

/**
 * 数式のノードビューの根は折り返し用の `inline-math-glue` で、その中に `.inline-math-node`
 * (inline-block の外枠) がある (`INLINE_MATH_GLUE_CLASS_NAME`)。
 *
 * ProseMirror はノードの装飾 (テキスト選択の `text-selected`・コメント・AI 編集ロック・囲みランの
 * 採寸の属性) をノードビューの根に付ける。CSS と採寸はそれを `.inline-math-node` に付いたものとして
 * 読むので、ここで外枠へ写し、根からは外す。根に残すと、AI 編集ロックの `display: inline-block`
 * が根を折り返せる箱に戻し、囲みランの padding が二重に効く。
 */

type DecorationAttributes = Record<string, string>;

const OWN_GLUE_ATTRIBUTES = new Set(["class", "contenteditable"]);

/**
 * ProseMirror が根に付ける属性と同じ合成 (`computeOuterDeco` の最初の段): class は空白、
 * style は `;` でつなぎ、ほかは後勝ち。`nodeName` を持つ装飾から先は ProseMirror が根の外に
 * 別の要素を作ってそちらに付けるので、ここでは扱わない。
 */
export function mergeInlineMathDecorationAttributes(decorations: readonly Decoration[]): DecorationAttributes {
  const merged: DecorationAttributes = {};
  for (const decoration of decorations) {
    // `Decoration` の `type` は公開型に出ていないので、属性は構造で読む。
    const attrs = (decoration as { type?: { attrs?: Record<string, unknown> } }).type?.attrs;
    if (!attrs) continue;
    if (attrs.nodeName) break;
    for (const [name, value] of Object.entries(attrs)) {
      if (value === null || value === undefined) continue;
      const text = String(value);
      if (name === "class") merged.class = merged.class ? `${merged.class} ${text}` : text;
      else if (name === "style") merged.style = merged.style ? `${merged.style};${text}` : text;
      else merged[name] = text;
    }
  }
  return merged;
}

/** ProseMirror の `patchAttributes` と同じ差分で付け外しする (外枠が自分で持つクラスは残す)。 */
export function patchInlineMathDecorationAttributes(
  element: HTMLElement,
  previous: DecorationAttributes,
  next: DecorationAttributes,
): void {
  for (const name of Object.keys(previous)) {
    if (name !== "class" && name !== "style" && !(name in next)) element.removeAttribute(name);
  }
  for (const [name, value] of Object.entries(next)) {
    if (name !== "class" && name !== "style" && previous[name] !== value) element.setAttribute(name, value);
  }
  if (previous.class !== next.class) {
    const nextClasses = classTokens(next.class);
    for (const token of classTokens(previous.class)) {
      if (!nextClasses.includes(token)) element.classList.remove(token);
    }
    for (const token of nextClasses) element.classList.add(token);
  }
  if (previous.style !== next.style) {
    if (previous.style) {
      const property = /\s*([\w\-\xa1-￿]+)\s*:(?:"(?:\\.|[^"])*"|[^";])*/g;
      let match: RegExpExecArray | null;
      while ((match = property.exec(previous.style))) element.style.removeProperty(match[1]);
    }
    if (next.style) element.style.cssText += `;${next.style}`;
  }
}

/**
 * 根を自分の属性だけに戻す。変わらない属性は書かない (MutationObserver から呼ぶので、
 * 同じ値を書き直すと記録が出て止まらなくなる)。
 */
export function resetInlineMathGlueAttributes(glue: HTMLElement): void {
  for (const name of glue.getAttributeNames()) {
    if (!OWN_GLUE_ATTRIBUTES.has(name)) glue.removeAttribute(name);
  }
  if (glue.className !== INLINE_MATH_GLUE_CLASS_NAME) glue.className = INLINE_MATH_GLUE_CLASS_NAME;
}

function classTokens(value: string | undefined): string[] {
  return value ? value.split(/\s+/).filter(Boolean) : [];
}

/**
 * 前の字が始めの括弧の数式に付ける装飾の属性。ノードビューはこれを見て包みの先頭に U+2060 を置き
 * (`setInlineMathGlueJoiner`)、外枠へは写さない。決まりは `inlineMathJoinsPrecedingText` だけが持つ。
 */
export const INLINE_MATH_JOINS_PRECEDING_ATTRIBUTE = "data-inline-math-joins-preceding";

const inlineMathJoinerKey = new PluginKey<DecorationSet>("inlineMathJoiner");

/**
 * 前の字が始めの括弧の数式に `INLINE_MATH_JOINS_PRECEDING_ATTRIBUTE` の装飾を付ける。
 *
 * 前の字だけが変わっても数式のノードは変わらず、ノードビューの `update` は呼ばれない。装飾にすると、
 * 付け外しで ProseMirror がノードビューを更新する。打鍵のたびに文書全体を見直さないよう、変わった
 * 範囲の段落だけを数え直す。囲みの数式は flex の箱の中で組まれるので付けない (静的レンダラと同じ)。
 */
export function createInlineMathJoinerPlugin(mathTypeName: string): Plugin<DecorationSet> {
  return new Plugin<DecorationSet>({
    key: inlineMathJoinerKey,
    state: {
      init: (_, state) => DecorationSet.create(state.doc, collectJoinerDecorations(state.doc, 0, state.doc.content.size, mathTypeName)),
      apply: (tr, previous) => {
        if (!tr.docChanged) return previous;
        let next = previous.map(tr.mapping, tr.doc);
        for (const [from, to] of changedTextblockRanges(tr)) {
          next = next.remove(next.find(from, to)).add(tr.doc, collectJoinerDecorations(tr.doc, from, to, mathTypeName));
        }
        return next;
      },
    },
    props: {
      decorations: (state) => inlineMathJoinerKey.getState(state),
    },
  });
}

/** `from`〜`to` に掛かる段落の、前の字が始めの括弧の数式の装飾。 */
function collectJoinerDecorations(doc: ProseMirrorNode, from: number, to: number, mathTypeName: string): Decoration[] {
  const decorations: Decoration[] = [];
  doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isTextblock) return true;
    let precedingText: string | null = null;
    node.forEach((child, offset) => {
      if (child.isText) {
        precedingText = child.text ?? null;
        return;
      }
      if (child.type.name === mathTypeName
        && !child.marks.some((mark) => mark.type.name === "boxed")
        && inlineMathJoinsPrecedingText(precedingText)) {
        const start = pos + 1 + offset;
        decorations.push(Decoration.node(start, start + child.nodeSize, { [INLINE_MATH_JOINS_PRECEDING_ATTRIBUTE]: "" }));
      }
      precedingText = null;
    });
    return false;
  });
  return decorations;
}

/** 取引で変わった範囲を含む段落の範囲 (新しい文書の位置)。 */
function changedTextblockRanges(tr: Transaction): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  tr.mapping.maps.forEach((map, index) => {
    const rest = tr.mapping.slice(index + 1);
    map.forEach((_oldStart, _oldEnd, newStart, newEnd) => {
      ranges.push([rest.map(newStart, -1), rest.map(newEnd, 1)]);
    });
  });
  const size = tr.doc.content.size;
  return ranges.map(([from, to]) => {
    const start = tr.doc.resolve(Math.max(0, Math.min(from, size)));
    const end = tr.doc.resolve(Math.max(0, Math.min(to, size)));
    return [start.parent.isTextblock ? start.start() : start.pos, end.parent.isTextblock ? end.end() : end.pos];
  });
}
