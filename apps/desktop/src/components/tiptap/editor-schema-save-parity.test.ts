// @vitest-environment happy-dom

import { Editor, type Extensions } from "@tiptap/core";
import { Fragment, Slice, type Node as ProseMirrorNode, type NodeType, type Schema } from "@tiptap/pm/model";
import { afterEach, describe, expect, it } from "vitest";

import { OverlayTextBlockAttrs } from "@/components/editor/overlay-canvas/overlay-text-block-attrs";
import { tiptapDocToOverlayTextBlocks } from "@/components/editor/text-flow/overlay-tiptap-adapter";
import { textFlowToTiptap, tiptapToTextFlow } from "@/components/editor/text-flow/tiptap-document-adapter";
import { createRichTextEngineExtensions } from "@/components/tiptap/rich-text-engine";
import {
  BoxBlockBodyExtension,
  BoxBlockExtension,
  BoxBlockTitleExtension,
  LayoutSectionExtension,
} from "@/components/tiptap/sigma-doc-container-extensions";
import { SigmaDocTextAttrs } from "@/components/tiptap/sigma-doc-text-attributes";
import { SigmaDocTextIdentity } from "@/components/tiptap/sigma-doc-text-identity";
import type { TextFlowBlock } from "@/features/text-editing";
import type { TiptapDoc } from "@/lib/tiptap-adapter";

/**
 * 編集面のスキーマが作れる構造は、どれも保存の変換で文字を保つ。
 *
 * SigmaDoc が正本で、編集面 (ProseMirror) は派生の表示。編集面のスキーマが SigmaDoc に無い入れ子を
 * 許すと、利用者がそこへ書いた文字は画面に出たあと、保存の変換で黙って捨てられる (`> ` で作った
 * 引用、囲み枠の中の引用、箇条書きの項目の中の引用・コードで実際に起きた)。
 *
 * ここでは編集面ごとに、スキーマから「親の中に子を置いた文書」を全部の組で作り、子の中の文字が
 * 保存の変換の後にも残ることを確かめる。新しいノードを足したり content 式を広げたりして変換が
 * 追いついていなければ、その組が落ちる。
 */
interface EditingSurface {
  name: string;
  extensions: () => Extensions;
  /** 編集面の JSON を、保存される形へ変換する。 */
  save: (doc: TiptapDoc, previous: TextFlowBlock[]) => unknown;
}

const SURFACES: EditingSurface[] = [
  {
    // `TextFlowEditor` と同じ構成。
    name: "本文",
    extensions: () => createRichTextEngineExtensions({
      blockExtensions: [
        SigmaDocTextAttrs,
        BoxBlockExtension,
        BoxBlockTitleExtension,
        BoxBlockBodyExtension,
        LayoutSectionExtension,
        SigmaDocTextIdentity,
      ],
      bodyBlocks: true,
      listMarkerTypography: true,
      orderedListMarkerStyles: true,
      searchHighlight: true,
    }),
    save: (doc, previous) => tiptapToTextFlow(doc, previous),
  },
  {
    // `text-shape-editor.tsx` と同じ構成。
    name: "図中テキスト",
    extensions: () => createRichTextEngineExtensions({
      blockExtensions: [OverlayTextBlockAttrs],
      enableMathDelimiters: true,
      bodyBlocks: true,
      listMarkerTypography: true,
      orderedListMarkerStyles: true,
      textBlockStyle: true,
    }),
    save: (doc, previous) => tiptapDocToOverlayTextBlocks(
      doc,
      previous.filter((block) => block.type !== "section" && block.type !== "problem"
        && block.type !== "boxBlock" && block.type !== "layoutSection"),
    ),
  },
];

const editors: Editor[] = [];

afterEach(() => {
  while (editors.length > 0) {
    editors.pop()?.destroy();
  }
});

function createEditor(surface: EditingSurface, blocks: TextFlowBlock[] = []): Editor {
  const editor = new Editor({
    element: document.createElement("div"),
    extensions: surface.extensions(),
    ...(blocks.length > 0 ? { content: textFlowToTiptap(blocks) } : {}),
  });
  editors.push(editor);
  return editor;
}

/** `type` の content 式が受け取れる子の種別。 */
function childTypes(type: NodeType): NodeType[] {
  const found = new Set<NodeType>();
  const visited = new Set([type.contentMatch]);
  const pending = [type.contentMatch];
  while (pending.length > 0) {
    const match = pending.pop()!;
    for (let index = 0; index < match.edgeCount; index += 1) {
      const edge = match.edge(index);
      found.add(edge.type);
      if (!visited.has(edge.next)) {
        visited.add(edge.next);
        pending.push(edge.next);
      }
    }
  }
  return [...found];
}

/** 文書の根から `type` までの、いちばん短い親子の列。 */
function pathFromDoc(schema: Schema, type: NodeType): NodeType[] | null {
  const queue: NodeType[][] = [[schema.topNodeType]];
  const visited = new Set<NodeType>([schema.topNodeType]);
  while (queue.length > 0) {
    const path = queue.shift()!;
    const last = path[path.length - 1];
    if (last === type) {
      return path;
    }
    for (const child of childTypes(last)) {
      if (!visited.has(child) && !child.isInline) {
        visited.add(child);
        queue.push([...path, child]);
      }
    }
  }
  return null;
}

/** `type` のノードで、中の最初の文字ブロックに `marker` を持つもの。文字を持てなければ null。 */
function nodeHoldingText(schema: Schema, type: NodeType, marker: string, depth = 0): ProseMirrorNode | null {
  if (type.isTextblock) {
    return type.createAndFill(null, schema.text(marker));
  }
  if (type.isLeaf || depth > 4) {
    return null;
  }
  for (const child of childTypes(type)) {
    const inner = child.isInline ? null : nodeHoldingText(schema, child, marker, depth + 1);
    const node = inner ? type.createAndFill(null, Fragment.from(inner)) : null;
    if (node) {
      return node;
    }
  }
  return null;
}

interface NestingCase {
  name: string;
  doc: ProseMirrorNode;
  marker: string;
}

function nestingCases(schema: Schema): NestingCase[] {
  const cases: NestingCase[] = [];
  for (const parent of Object.values(schema.nodes)) {
    if (parent.isInline || parent.isLeaf || parent.isTextblock) {
      continue;
    }
    const path = pathFromDoc(schema, parent);
    for (const child of path ? childTypes(parent) : []) {
      const marker = `文字_${parent.name}_${child.name}`;
      const inner = child.isInline ? null : nodeHoldingText(schema, child, marker);
      const doc = inner && path!.reduceRight<ProseMirrorNode | null>(
        (node, ancestor) => node && ancestor.createAndFill(null, Fragment.from(node)),
        inner,
      );
      if (doc) {
        doc.check();
        cases.push({ name: `${path!.map((type) => type.name).join(" > ")} > ${child.name}`, doc, marker });
      }
    }
  }
  return cases;
}

const LIST_WITH_CONTINUATION: TextFlowBlock[] = [{
  type: "list",
  id: "list",
  listType: "bullet",
  items: [{
    type: "listItem",
    id: "item",
    children: [{ type: "text", text: "項目" }],
    continuations: [{ type: "paragraph", id: "continuation", children: [{ type: "text", text: "続きの文" }] }],
  }],
}];

function positionOfText(editor: Editor, text: string): number {
  let position = -1;
  editor.state.doc.descendants((node, pos) => {
    if (node.isText && node.text?.includes(text)) {
      position = pos;
    }
  });
  return position;
}

function savedText(surface: EditingSurface, editor: Editor, previous: TextFlowBlock[]): string {
  return JSON.stringify(surface.save(editor.getJSON() as TiptapDoc, previous));
}

for (const surface of SURFACES) {
  describe(`${surface.name}: スキーマが作れる構造は保存しても文字を保つ`, () => {
    const cases = nestingCases(createEditor(surface).schema);
    editors.pop()?.destroy();

    it("covers lists, quotes and code blocks", () => {
      const names = cases.map((testCase) => testCase.name);
      expect(names).toContain("doc > bulletList > listItem > paragraph");
      expect(names).toContain("doc > quote > codeBlock");
    });

    it.each(cases)("$name", ({ doc, marker }) => {
      expect(JSON.stringify(surface.save(doc.toJSON() as TiptapDoc, []))).toContain(marker);
    });
  });

  describe(`${surface.name}: 箇条書きの項目の続きの文`, () => {
    it("keeps the text when the quote command is used on it", () => {
      const editor = createEditor(surface, LIST_WITH_CONTINUATION);
      editor.commands.setTextSelection(positionOfText(editor, "続きの文") + 1);

      editor.commands.toggleQuoteBlock();

      expect(savedText(surface, editor, LIST_WITH_CONTINUATION)).toContain("続きの文");
    });

    it.each(["> ", "``` "])("keeps the text when %j is typed at its start", (typed) => {
      const editor = createEditor(surface, LIST_WITH_CONTINUATION);
      const start = positionOfText(editor, "続きの文");
      editor.commands.setTextSelection(start);

      for (const character of typed) {
        const { from, to } = editor.state.selection;
        const handled = editor.view.someProp("handleTextInput", (handle) => (
          handle(editor.view, from, to, character, () => editor.state.tr.insertText(character, from, to))
        ));
        if (!handled) {
          editor.view.dispatch(editor.state.tr.insertText(character, from, to));
        }
      }

      expect(savedText(surface, editor, LIST_WITH_CONTINUATION)).toContain("続きの文");
    });

    it("keeps every text of pasted HTML whose list item holds a quote and code", () => {
      const editor = createEditor(surface, LIST_WITH_CONTINUATION);
      editor.commands.setTextSelection(positionOfText(editor, "続きの文") + "続きの文".length);

      editor.view.pasteHTML(
        "<ul><li><p>貼った項目</p><blockquote><p>貼った引用</p></blockquote>"
          + "<pre><code>貼ったコード</code></pre><p>貼った続き</p></li></ul>",
      );

      const saved = savedText(surface, editor, LIST_WITH_CONTINUATION);
      for (const text of ["項目", "続きの文", "貼った項目", "貼った引用", "貼ったコード", "貼った続き"]) {
        expect(saved).toContain(text);
      }
    });

    it("keeps a pasted code block and the item it was pasted into", () => {
      const editor = createEditor(surface, LIST_WITH_CONTINUATION);
      editor.commands.setTextSelection(positionOfText(editor, "項目") + "項目".length);
      const code = editor.schema.nodes.codeBlock.create({ sigmaDocId: "pasted_code" }, editor.schema.text("print(1)"));

      editor.view.dispatch(editor.state.tr.replaceSelection(new Slice(Fragment.from(code), 0, 0)));

      const saved = savedText(surface, editor, LIST_WITH_CONTINUATION);
      expect(saved).toContain("print(1)");
      expect(saved).toContain("項目");
      expect(saved).toContain("続きの文");
    });
  });
}
