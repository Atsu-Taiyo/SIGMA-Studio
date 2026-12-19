// @vitest-environment happy-dom

import { Editor, Extension, type Extensions } from "@tiptap/core";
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
import { inlineNodesToTiptapDoc, tiptapDocToInlineNodes, type TiptapDoc } from "@/lib/tiptap-adapter";

/**
 * 編集面のスキーマが作れる構造は、どれも保存の変換で文字を保つ。
 *
 * SigmaDoc が正本で、編集面 (ProseMirror) は派生の表示。編集面のスキーマが SigmaDoc に無い入れ子を
 * 許すと、利用者がそこへ書いた文字は画面に出たあと、保存の変換で黙って捨てられる (`> ` で作った
 * 引用、囲み枠の中の引用、箇条書きの項目の中の引用・コードで実際に起きた)。
 *
 * ここでは編集面ごとに、スキーマから「親の中に子を置いた文書」と「親の中に子を 2 つ並べた文書」を
 * 全部の組で作り、子の中の文字が保存の変換の後にも残ることを確かめる。新しいノードを足したり
 * content 式を広げたりして変換が追いついていなければ、その組が落ちる。
 */
interface EditingSurface {
  name: string;
  extensions: () => Extensions;
  /** 編集面の JSON を、保存される形へ変換する。 */
  save: (doc: TiptapDoc, previous: TextFlowBlock[]) => unknown;
  /** スキーマが作れるはずの構造。これが消えていたら、検査が空回りしている。 */
  covers: string[];
}

const LIST_AND_BODY_BLOCKS = ["doc > bulletList > listItem > paragraph", "doc > quote > codeBlock", "doc > paragraph + paragraph"];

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
    covers: LIST_AND_BODY_BLOCKS,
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
    covers: LIST_AND_BODY_BLOCKS,
  },
];

/** 1 ブロックぶんの inline だけを保存する編集面。 */
const SINGLE_BLOCK_SURFACES: EditingSurface[] = [
  {
    // `table-cell-content-editor.tsx` と同じ構成。
    name: "表のセル",
    extensions: () => createRichTextEngineExtensions({
      drawBoxedRunFrames: false,
      enableMathDelimiters: true,
      heading: false,
      placeholder: "",
      singleBlock: true,
      textBlockStyle: true,
    }),
    save: tiptapDocToInlineNodes,
    covers: ["doc > paragraph"],
  },
  {
    // `CommentRichTextEditor.tsx` と同じ構成。
    name: "コメント",
    extensions: () => createRichTextEngineExtensions({
      heading: false,
      localHistory: true,
      placeholder: "",
      singleBlock: true,
    }),
    save: tiptapDocToInlineNodes,
    covers: ["doc > paragraph"],
  },
  {
    // `RichTextEditor.tsx` と同じ構成 (揃えの属性だけを足す拡張は構造を変えないので省く)。
    name: "ブロックエディタ",
    extensions: () => createRichTextEngineExtensions({
      lineHeight: true,
      placeholder: "",
      searchHighlight: true,
      singleBlock: true,
    }),
    save: tiptapDocToInlineNodes,
    covers: ["doc > paragraph", "doc > heading"],
  },
];

const editors: Editor[] = [];

afterEach(() => {
  while (editors.length > 0) {
    editors.pop()?.destroy();
  }
});

function createEditor(surface: EditingSurface, content?: TiptapDoc): Editor {
  const editor = new Editor({
    element: document.createElement("div"),
    extensions: surface.extensions(),
    ...(content ? { content } : {}),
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

interface StructureCase {
  name: string;
  doc: ProseMirrorNode;
  markers: string[];
}

/** `path` の末尾の親に `children` を入れた文書。スキーマが許さない並びなら null。 */
function docHolding(path: NodeType[], children: ProseMirrorNode[]): ProseMirrorNode | null {
  const parent = path[path.length - 1];
  if (!parent.validContent(Fragment.from(children))) {
    return null;
  }
  return path.slice(0, -1).reduceRight<ProseMirrorNode | null>(
    (node, ancestor) => node && ancestor.createAndFill(null, Fragment.from(node)),
    parent.create(null, children),
  );
}

function structureCases(schema: Schema): StructureCase[] {
  const cases: StructureCase[] = [];
  for (const parent of Object.values(schema.nodes)) {
    const path = parent.isInline || parent.isLeaf || parent.isTextblock ? null : pathFromDoc(schema, parent);
    if (!path) {
      continue;
    }
    const pathName = path.map((type) => type.name).join(" > ");
    const children = childTypes(parent).filter((child) => !child.isInline);
    for (const child of children) {
      const marker = `文字_${parent.name}_${child.name}`;
      const inner = nodeHoldingText(schema, child, marker);
      const doc = inner && (docHolding(path, [inner]) ?? path.reduceRight<ProseMirrorNode | null>(
        (node, ancestor) => node && ancestor.createAndFill(null, Fragment.from(node)),
        inner,
      ));
      if (doc) {
        doc.check();
        cases.push({ name: `${pathName} > ${child.name}`, doc, markers: [marker] });
      }
      for (const sibling of children) {
        const markers = [`一つ目_${parent.name}_${child.name}`, `二つ目_${parent.name}_${sibling.name}`];
        const first = nodeHoldingText(schema, child, markers[0]);
        const second = nodeHoldingText(schema, sibling, markers[1]);
        const pair = first && second && docHolding(path, [first, second]);
        if (pair) {
          pair.check();
          cases.push({ name: `${pathName} > ${child.name} + ${sibling.name}`, doc: pair, markers });
        }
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

function savedText(surface: EditingSurface, editor: Editor, previous: TextFlowBlock[] = []): string {
  return JSON.stringify(surface.save(editor.getJSON() as TiptapDoc, previous));
}

function typeText(editor: Editor, text: string) {
  for (const character of text) {
    const { from, to } = editor.state.selection;
    const handled = editor.view.someProp("handleTextInput", (handle) => (
      handle(editor.view, from, to, character, () => editor.state.tr.insertText(character, from, to))
    ));
    if (!handled) {
      editor.view.dispatch(editor.state.tr.insertText(character, from, to));
    }
  }
}

/** 日本語入力が処理したキーの keyCode。変換を確定した Enter もこれで届く。 */
const IME_KEY_CODE = 229;

/** ProseMirror が keydown を渡すのと同じ順でキーの処理を呼ぶ。 */
function pressEnter(editor: Editor, keyCode = 13) {
  const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
  Object.defineProperty(event, "keyCode", { value: keyCode });
  editor.view.someProp("handleKeyDown", (handle) => handle(editor.view, event));
}

for (const surface of [...SURFACES, ...SINGLE_BLOCK_SURFACES]) {
  describe(`${surface.name}: スキーマが作れる構造は保存しても文字を保つ`, () => {
    const cases = structureCases(createEditor(surface).schema);
    editors.pop()?.destroy();

    it("builds the structures this surface is known to allow", () => {
      expect(cases.map((testCase) => testCase.name)).toEqual(expect.arrayContaining(surface.covers));
    });

    it.each(cases)("$name", ({ doc, markers }) => {
      const saved = JSON.stringify(surface.save(doc.toJSON() as TiptapDoc, []));
      for (const marker of markers) {
        expect(saved).toContain(marker);
      }
    });
  });
}

for (const surface of SINGLE_BLOCK_SURFACES) {
  describe(`${surface.name}: 打った文字`, () => {
    function editorWithText(text: string): Editor {
      const editor = createEditor(surface, inlineNodesToTiptapDoc([{ type: "text", text }]));
      editor.commands.setTextSelection(editor.state.doc.content.size - 1);
      return editor;
    }

    it("keeps what is typed after Enter", () => {
      const editor = editorWithText("一行目");

      pressEnter(editor);
      typeText(editor, "二行目");

      const saved = savedText(surface, editor);
      expect(saved).toContain("一行目");
      expect(saved).toContain("二行目");
    });

    it("adds no line break when the Enter that confirmed a conversion arrives after the composition ended", () => {
      const editor = editorWithText("日本語");

      pressEnter(editor, IME_KEY_CODE);

      expect(savedText(surface, editor)).not.toContain("\\n");
      expect(editor.state.doc.childCount).toBe(1);
    });

    it("does not hand that Enter to the surface's own Enter shortcut, such as sending a comment", () => {
      let sent = 0;
      const editor = new Editor({
        element: document.createElement("div"),
        extensions: [
          ...surface.extensions(),
          Extension.create({
            name: "sendOnEnter",
            priority: 1000,
            addKeyboardShortcuts: () => ({ Enter: () => { sent += 1; return true; } }),
          }),
        ],
        content: inlineNodesToTiptapDoc([{ type: "text", text: "日本語" }]),
      });
      editors.push(editor);

      pressEnter(editor, IME_KEY_CODE);
      expect(sent).toBe(0);
      pressEnter(editor);
      expect(sent).toBe(1);
    });

    it.each(["- ", "1. "])("keeps %j as typed, because a list would not be saved", (typed) => {
      const editor = editorWithText("文");
      editor.commands.setTextSelection(1);

      typeText(editor, typed);

      expect(editor.getText()).toBe(`${typed}文`);
      expect(savedText(surface, editor)).toContain(`${typed}文`);
    });
  });
}

for (const surface of SURFACES) {
  describe(`${surface.name}: 箇条書きの項目の続きの文`, () => {
    it("keeps the text when the quote command is used on it", () => {
      const editor = createEditor(surface, textFlowToTiptap(LIST_WITH_CONTINUATION));
      editor.commands.setTextSelection(positionOfText(editor, "続きの文") + 1);

      editor.commands.toggleQuoteBlock();

      expect(savedText(surface, editor, LIST_WITH_CONTINUATION)).toContain("続きの文");
    });

    it.each(["> ", "``` "])("keeps the text when %j is typed at its start", (typed) => {
      const editor = createEditor(surface, textFlowToTiptap(LIST_WITH_CONTINUATION));
      const start = positionOfText(editor, "続きの文");
      editor.commands.setTextSelection(start);

      typeText(editor, typed);

      expect(savedText(surface, editor, LIST_WITH_CONTINUATION)).toContain("続きの文");
    });

    it("keeps every text of pasted HTML whose list item holds a quote and code", () => {
      const editor = createEditor(surface, textFlowToTiptap(LIST_WITH_CONTINUATION));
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
      const editor = createEditor(surface, textFlowToTiptap(LIST_WITH_CONTINUATION));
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
