import { describe, expect, it } from "vitest";

import type { SigmaBlock, SigmaDocument } from "@/features/document";
import type { TextFlowSelectionBookmark } from "@/features/text-editing";
import { createBoxBlock } from "@/lib/box-blocks";
import { sampleDocument } from "@/lib/sample-document";

import { resolveHistoryCaret } from "./history-caret";

/** 1 枚目に先頭の 3 段落、4 枚目に残りがある教材。`shown` が今の窓に見えているブロック。 */
const TOP = ["a1", "a2", "a3"];
const FAR = ["d1", "d2", "d3", "d4"];

const paragraph = (id: string, text = id): SigmaBlock => ({ type: "paragraph", id, children: [{ type: "text", text }] });
const paragraphs = (...ids: string[]) => ids.map((id) => paragraph(id));

function note(content: SigmaBlock[], patch: Partial<SigmaDocument> = {}): SigmaDocument {
  return { ...structuredClone(sampleDocument), content, pageLayout: undefined, ...patch };
}

function caretIn(blockId: string, headId = blockId): TextFlowSelectionBookmark {
  const at = (id: string) => ({ blockId: id, offset: 1, affinity: "after" as const, kind: "text" as const });
  return { anchor: at(blockId), head: at(headId), preferredX: null };
}

function restore({ before, restored, recorded, current = recorded, shown, typing = false }: {
  before: SigmaDocument;
  restored: SigmaDocument;
  recorded: string | TextFlowSelectionBookmark | null;
  current?: string | TextFlowSelectionBookmark | null;
  shown: readonly string[];
  typing?: boolean;
}) {
  const selection = (from: string | TextFlowSelectionBookmark | null) => {
    const textSelection = typeof from === "string" ? caretIn(from) : from;
    return { selectedId: textSelection?.head.blockId ?? null, textSelection };
  };
  const { caret, selection: kept } = resolveHistoryCaret({
    before,
    restored,
    recorded: selection(recorded),
    current: selection(current),
    typing,
    isCaretShown: ({ head }) => shown.includes(head.blockId),
    isAnyBlockShown: (ids) => shown.some((id) => ids.has(id)),
  });
  return { goesTo: caret?.head.blockId ?? null, holds: kept.textSelection?.head.blockId ?? null, selected: kept.selectedId };
}

const body = paragraphs(...TOP, ...FAR);

describe("本文に触れない手を戻したとき", () => {
  const drawn = note(body, { metadata: { title: "図形を引いた後" } });
  const plain = note(body, { metadata: { title: "引く前" } });

  it("1 枚目に置いたままのカーソルへは行かない", () => {
    expect(restore({ before: drawn, restored: plain, recorded: "a1", shown: FAR }))
      .toEqual({ goesTo: null, holds: "a1", selected: "a1" });
  });

  it("やり直しも、元に戻すを押したときのカーソルへは行かない", () => {
    expect(restore({ before: plain, restored: drawn, recorded: "a1", current: "a1", shown: FAR }).goesTo).toBeNull();
  });

  it("手が覚えているカーソルより、今のカーソルを残す", () => {
    expect(restore({ before: drawn, restored: plain, recorded: "a1", current: "d2", shown: ["a1"] }))
      .toEqual({ goesTo: null, holds: "d2", selected: "d2" });
  });

  it("見えているカーソルには焦点を戻し、続きを打てるようにする", () => {
    expect(restore({ before: drawn, restored: plain, recorded: "d2", shown: FAR }).goesTo).toBe("d2");
  });

  it("文字の箱などで打っている途中なら、焦点を取らない", () => {
    expect(restore({ before: drawn, restored: plain, recorded: "d2", shown: FAR, typing: true }).goesTo).toBeNull();
  });

  it("カーソルを一度も置いていなければ、何も選ばない", () => {
    expect(restore({ before: drawn, restored: plain, recorded: null, shown: FAR }))
      .toEqual({ goesTo: null, holds: null, selected: null });
  });
});

describe("本文の手を戻したとき", () => {
  const edited = (id: string, text: string) => body.map((block) => block.id === id ? paragraph(id, text) : block);

  it("打った段落が見えていなくても、そこへ行く", () => {
    expect(restore({ before: note(edited("a2", "a2あ")), restored: note(body), recorded: "a2", shown: FAR }).goesTo).toBe("a2");
  });

  it("打った後に 1 枚目へカーソルを移していたら、やり直しでは打った所に残る", () => {
    const typed = note(edited("d2", "d2あ"));
    expect(restore({ before: note(body), restored: typed, recorded: "a1", current: "d2", shown: FAR }))
      .toEqual({ goesTo: "d2", holds: "d2", selected: "d2" });
  });

  it("改行・結合・並べ替えも、カーソルの居る所の変化とみなす", () => {
    const split = note(paragraphs(...TOP, "d1", "new", "d2", "d3", "d4"));
    const swapped = note(paragraphs(...TOP, "d2", "d1", "d3", "d4"));
    expect(restore({ before: split, restored: note(body), recorded: "d1", shown: TOP }).goesTo).toBe("d1");
    expect(restore({ before: note(body), restored: split, recorded: "new", shown: TOP }).goesTo).toBe("new");
    expect(restore({ before: swapped, restored: note(body), recorded: "d1", shown: TOP }).goesTo).toBe("d1");
  });

  it("消した範囲が戻るときは、選んでいた範囲へ行く", () => {
    const removed = note(paragraphs(...TOP, "d1", "d4"));
    expect(restore({ before: removed, restored: note(body), recorded: caretIn("d2", "d3"), current: "d1", shown: FAR }).goesTo).toBe("d3");
  });

  it("離れた段落を変えた手では、1 枚目のカーソルへ行かない", () => {
    const added = note(paragraphs(...TOP, ...FAR, "e1"));
    expect(restore({ before: added, restored: note(body), recorded: "a1", shown: FAR }).goesTo).toBeNull();
  });

  it("教材を読み直して別の参照になっただけのブロックは、変わったとみなさない", () => {
    expect(restore({ before: note(structuredClone(body)), restored: note(body), recorded: "a1", shown: FAR }).goesTo).toBeNull();
  });

  it("カーソルのあるブロックが無くなるなら、そこを今の選択として残さない", () => {
    const added = note(paragraphs(...TOP, "d1", "new", "d2", "d3", "d4"));
    expect(restore({ before: added, restored: note(body), recorded: "a1", current: "new", shown: ["d1", "new", "d2"] }))
      .toEqual({ goesTo: null, holds: "a1", selected: "a1" });
  });
});

describe("何か所もまとめて変えた手 (すべて置換・AI の編集)", () => {
  const replaced = note(body.map((block) => paragraph(block.id, `${block.id}改`)));

  it("変わった所が見えているなら、離れたカーソルへは行かない", () => {
    expect(restore({ before: replaced, restored: note(body), recorded: "a1", shown: FAR }))
      .toEqual({ goesTo: null, holds: "a1", selected: "a1" });
  });

  it("変わった所が 1 つも見えていなければ、カーソルへ行く", () => {
    expect(restore({ before: replaced, restored: note(body), recorded: "a1", shown: ["footer"] }).goesTo).toBe("a1");
  });
});

describe("入れ物の中のカーソル", () => {
  const boxed = (style: Parameters<typeof createBoxBlock>[0], ids: string[]) => {
    const box = createBoxBlock(style, "", { id: "box", bodyId: "b1" });
    return note([...paragraphs(...TOP), { ...box, blocks: ids.map((id) => paragraph(id)) } as SigmaBlock, ...paragraphs(...FAR)]);
  };
  const box = boxed("fancybox", ["b1", "b2", "b3", "b4"]);

  it("枠の種類を変えた手は、枠の中のカーソルの所の変化とみなす", () => {
    expect(restore({ before: boxed("shadebox", ["b1", "b2", "b3", "b4"]), restored: box, recorded: "b1", shown: FAR }).goesTo).toBe("b1");
  });

  it("同じ枠の離れた段落を変えた手は、変化とみなさない", () => {
    expect(restore({ before: boxed("fancybox", ["b1", "b2", "b3", "b4", "b5"]), restored: box, recorded: "b1", shown: FAR }).goesTo).toBeNull();
  });
});

describe("ヘッダー・フッターの文字", () => {
  const withHeader = (text: string) => {
    const layout = structuredClone(sampleDocument.pageLayout)!;
    return note(body, { pageLayout: { ...layout, header: { ...layout.header!, blocks: [paragraph("h1", text)] } } as SigmaDocument["pageLayout"] });
  };

  it("ヘッダーの文字を変えた手だけが、ヘッダーのカーソルへ行く", () => {
    expect(restore({ before: withHeader("新"), restored: withHeader("旧"), recorded: "h1", shown: FAR }).goesTo).toBe("h1");
    expect(restore({ before: withHeader("旧"), restored: { ...withHeader("旧"), metadata: { title: "別名" } }, recorded: "h1", shown: FAR }).goesTo).toBeNull();
  });
});
