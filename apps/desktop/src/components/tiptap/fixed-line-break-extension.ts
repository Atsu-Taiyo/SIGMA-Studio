import { Extension } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

import { FIXED_LINE_BREAK_ATTRIBUTE } from "@/components/editor/page-canvas/flow-probe";
import type { FixedLine } from "@/features/document";

/** 段落 id → 固定したときの中身の長さと、2 行目以降の行の始まり (`FixedLine` の数え方)。 */
export type FixedLineBreaks = ReadonlyMap<string, { length: number; starts: readonly number[] }>;

export interface FixedLineBreakOptions {
  getBreaks: () => FixedLineBreaks;
}

export const fixedLineBreakKey = new PluginKey<DecorationSet>("fixedLineBreak");

/**
 * 固定行 (`ParagraphNode.fixedLine`) の段落を、固定した行の始まりで改行して見せる。改行は装飾の
 * `<br>` で、文書の文字ではない (保存される本文は変わらない)。静的な紙面は同じ位置で切って
 * 同じ印の `<br>` を入れる (`TextFlowStaticBlock`)。計測は印の後を次の行として測る。
 *
 * 固定は編集で外れるので、編集した段落の改行は外れた固定と一緒に消える。外れるまでの間に中身の長さが
 * 固定と合わなくなった段落には入れない。値が外から変わったら `fixedLineBreakKey` の meta で知らせる。
 */
export const FixedLineBreakExtension = Extension.create<FixedLineBreakOptions>({
  name: "fixedLineBreak",

  addOptions() {
    return { getBreaks: () => new Map() };
  },

  addProseMirrorPlugins() {
    const build = (doc: ProseMirrorNode) => createFixedLineBreakDecorations(doc, this.options.getBreaks());
    return [
      new Plugin<DecorationSet>({
        key: fixedLineBreakKey,
        state: {
          init: (_config, state) => build(state.doc),
          apply: (transaction: Transaction, decorations) =>
            transaction.docChanged || transaction.getMeta(fixedLineBreakKey) !== undefined
              ? build(transaction.doc)
              : decorations,
        },
        props: {
          decorations: (state) => fixedLineBreakKey.getState(state) ?? DecorationSet.empty,
        },
      }),
    ];
  },
});

export function createFixedLineBreakDecorations(doc: ProseMirrorNode, breaks: FixedLineBreaks): DecorationSet {
  if (breaks.size === 0) return DecorationSet.empty;
  const decorations: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return !node.isLeaf;
    const id = typeof node.attrs?.sigmaDocId === "string" ? node.attrs.sigmaDocId : null;
    const spec = id ? breaks.get(id) : undefined;
    if (!id || !spec || spec.starts.length === 0) return false;
    const positions: number[] = [];
    let offset = 0;
    let next = 0;
    node.forEach((child, childOffset) => {
      const base = pos + 1 + childOffset;
      const breakHere = (position: number) => {
        if (next < spec.starts.length && spec.starts[next] === offset) {
          positions.push(position);
          next += 1;
        }
        offset += 1;
      };
      if (!child.isText) {
        breakHere(base);
        return;
      }
      let unit = 0;
      for (const char of child.text ?? "") {
        breakHere(base + unit);
        unit += char.length;
      }
    });
    if (offset !== spec.length || positions.length !== spec.starts.length) return false;
    positions.forEach((position, index) => {
      decorations.push(Decoration.widget(position, createFixedLineBreak, {
        key: `fixed-line-break:${id}:${index}`,
        side: -1,
        ignoreSelection: true,
      }));
    });
    return false;
  });
  return decorations.length > 0 ? DecorationSet.create(doc, decorations) : DecorationSet.empty;
}

function createFixedLineBreak(): HTMLElement {
  const lineBreak = document.createElement("br");
  lineBreak.setAttribute(FIXED_LINE_BREAK_ATTRIBUTE, "");
  return lineBreak;
}

/** 編集面に渡したブロック (問題の欄・箱・段組の中も) から、固定行の段落の改行位置を集める。 */
export function collectFixedLineBreaks(blocks: readonly unknown[]): FixedLineBreaks {
  const breaks = new Map<string, { length: number; starts: readonly number[] }>();
  const visit = (value: unknown) => {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    const block = value as { type?: unknown; id?: unknown; fixedLine?: FixedLine };
    if (block.type === "paragraph") {
      if (typeof block.id === "string" && block.fixedLine && block.fixedLine.lines.length > 1) {
        breaks.set(block.id, { length: block.fixedLine.length, starts: block.fixedLine.lines.slice(1).map((line) => line.start) });
      }
      return;
    }
    if (block.type === "text" || block.type === "mathInline") return;
    for (const child of Object.values(value)) {
      if (child && typeof child === "object") visit(child);
    }
  };
  visit(blocks);
  return breaks;
}

/** 改行位置が変わったかを比べる鍵。 */
export function fixedLineBreaksKey(breaks: FixedLineBreaks): string {
  return Array.from(breaks, ([id, { length, starts }]) => `${id}:${length}:${starts.join(",")}`).join("|");
}
