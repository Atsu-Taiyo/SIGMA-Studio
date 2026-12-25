// @vitest-environment happy-dom
import { act, useReducer, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TextFlowEditor } from "@/components/editor/TextFlowEditor";
import { clearTextRunSpan, getTextRunEditors } from "@/components/editor/text-flow/text-run-span";
import type { InlineNode, SigmaBlock, SigmaDocument } from "@/features/document";
import type { TextFlowBlock } from "@/features/text-editing";
import { createBoxBlock } from "@/lib/box-blocks";

import { movesSelectedBlock } from "./body-selection";
import { tEditor } from "./editor-translations";
import { useDocumentSearchCommands } from "./use-document-search";

const paragraph = (id: string, text: string): SigmaBlock => ({ id, type: "paragraph", children: [{ type: "text", text }] });

function documentOf(content: SigmaBlock[]): SigmaDocument {
  return { version: "2.0", docId: "search", metadata: { title: "検索" }, content, outputProfiles: {} } as unknown as SigmaDocument;
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

type Commands = ReturnType<typeof useDocumentSearchCommands>;

async function renderCommands(options: {
  content: SigmaBlock[];
  hiddenBlockIds?: ReadonlySet<string>;
  commit?: (change: unknown) => boolean;
}) {
  const setSelectedId = vi.fn();
  const setStatusMessage = vi.fn();
  const commitDocumentChange = vi.fn(options.commit ?? (() => true));
  let commands: Commands | null = null;
  function Harness() {
    commands = useDocumentSearchCommands({
      document: documentOf(options.content),
      selectedId: null,
      searchQuery: "needle",
      replaceText: "pin",
      hiddenBlockIds: options.hiddenBlockIds,
      setSelectedId,
      setStatusMessage,
      commitDocumentChange,
    });
    return null;
  }
  await act(async () => root.render(<Harness />));
  return { commands: commands as unknown as Commands, setSelectedId, setStatusMessage, commitDocumentChange };
}

describe("document search commands", () => {
  it("does not move the selection into, or count, a block the page does not show", async () => {
    const { commands, setSelectedId, setStatusMessage } = await renderCommands({
      content: [paragraph("shown", "plain"), paragraph("folded", "needle here")],
      hiddenBlockIds: new Set(["folded"]),
    });

    expect(commands.searchMatchCount).toBe(0);
    commands.findNext();
    expect(setSelectedId).not.toHaveBeenCalled();
    expect(setStatusMessage).toHaveBeenLastCalledWith(tEditor("status.noSearchResults"));
  });

  it("does not report a replacement the document refused (the refusal message stays)", async () => {
    const { commands, setStatusMessage, commitDocumentChange } = await renderCommands({
      content: [paragraph("shown", "needle"), paragraph("other", "needle")],
      commit: () => false,
    });

    commands.replaceAll();
    commands.replaceNext();

    expect(commitDocumentChange).toHaveBeenCalledTimes(2);
    expect(setStatusMessage).not.toHaveBeenCalled();
  });

  it("reports a replacement the document took", async () => {
    const { commands, setStatusMessage } = await renderCommands({
      content: [paragraph("shown", "needle"), paragraph("other", "needle")],
    });

    commands.replaceAll();

    expect(setStatusMessage).toHaveBeenLastCalledWith(tEditor("status.replacedMany", { matches: 2 }));
  });
});

/** 文書と選択を持つ画面の代わり。続けて押したときの動きを見る。 */
async function openEditor(content: SigmaBlock[], { by = "pin", ...options }: { by?: string; selectedId?: string; hiddenBlockIds?: ReadonlySet<string> } = {}) {
  let commands!: Commands, document!: SigmaDocument, selectedId!: string | null, undo!: () => void, setWords!: (by: string) => void;
  const setStatusMessage = vi.fn();
  function Editor() {
    const [states, setStates] = useState(() => [documentOf(content)]);
    const [selected, setSelected] = useState(options.selectedId ?? null);
    const [words, changeWords] = useState(by);
    setWords = changeWords;
    document = states.at(-1)!;
    selectedId = selected;
    undo = () => setStates((all) => all.slice(0, -1));
    commands = useDocumentSearchCommands({
      document,
      selectedId,
      searchQuery: "needle",
      replaceText: words,
      hiddenBlockIds: options.hiddenBlockIds,
      setSelectedId: setSelected,
      setStatusMessage,
      commitDocumentChange: (change) => setStates((all) => [...all, typeof change === "function" ? change(all.at(-1)!) : change]),
    });
    return null;
  }
  await act(async () => root.render(<Editor key={Math.random()} />));
  return {
    press: (name: "findNext" | "replaceNext") => act(async () => commands[name]()),
    undo: () => act(async () => undo()),
    changeWords: (by: string) => act(async () => setWords(by)),
    /** 段落ごとの文字 (数式は TeX)。 */
    texts: () => document.content.map((block) => (block as { children: InlineNode[] }).children.map((node) => node.type === "text" ? node.text : node.tex).join("")),
    json: () => JSON.stringify(document.content),
    selected: () => selectedId,
    setStatusMessage,
  };
}

describe("replacing one", () => {
  const four = () => [paragraph("a", "needle 1, needle 2"), paragraph("plain", "-"), paragraph("b", "needle 3"), paragraph("c", "needle 4")];

  it("replaces the one which was found, not the first of the document, and then the next", async () => {
    const { press, texts, selected } = await openEditor(four());
    await press("findNext");
    await press("findNext");
    expect(selected()).toBe("b");

    await press("replaceNext");
    expect(texts()).toEqual(["needle 1, needle 2", "-", "pin 3", "needle 4"]);
    expect(selected()).toBe("c");

    // After the last one it begins again with those which were left out.
    await press("replaceNext");
    expect(texts()).toEqual(["needle 1, needle 2", "-", "pin 3", "pin 4"]);
    expect(selected()).toBe("a");
  });

  it("replaces the first one from where the caret is", async () => {
    const { press, texts, selected } = await openEditor(four(), { selectedId: "plain" });
    await press("replaceNext");
    expect(texts()).toEqual(["needle 1, needle 2", "-", "pin 3", "needle 4"]);
    expect(selected()).toBe("c");
  });

  it("goes on behind the new words, also where the words which are looked for are in them", async () => {
    const { press, undo, changeWords, texts, selected, setStatusMessage } = await openEditor(four(), { by: "needles" });
    await press("replaceNext");
    await press("replaceNext");
    expect(texts()).toEqual(["needles 1, needles 2", "-", "needle 3", "needle 4"]);

    // 取り消した所は、もう一度換えられる。
    await undo();
    await press("replaceNext");
    await press("replaceNext");
    await press("replaceNext");
    expect(texts()).toEqual(["needles 1, needles 2", "-", "needles 3", "needles 4"]);

    // None is left. Other words may still take the place of these.
    await press("replaceNext");
    expect(setStatusMessage).toHaveBeenLastCalledWith(tEditor("status.nothingToReplace"));
    expect(selected()).toBe("a");
    await changeWords("pin");
    await press("replaceNext");
    expect(texts()).toEqual(["pins 1, needles 2", "-", "needles 3", "needles 4"]);
  });

  it("passes a formula and a block the page does not show", async () => {
    const formula: SigmaBlock = { id: "formula", type: "paragraph", children: [{ type: "text", text: "need" }, { type: "mathInline", id: "m", tex: "needle", display: "inline" }, { type: "text", text: "le" }] };
    const { press, texts, setStatusMessage } = await openEditor([formula, paragraph("folded", "needle"), paragraph("shown", "needle")], { selectedId: "folded", hiddenBlockIds: new Set(["folded"]) });
    await press("replaceNext");
    await press("replaceNext");
    expect(texts()).toEqual(["needneedlele", "needle", "pin"]);
    expect(setStatusMessage).toHaveBeenLastCalledWith(tEditor("status.nothingToReplace"));
  });

  it("replaces words of which only a part is bold, and keeps the rest as it is", async () => {
    const half: SigmaBlock = { id: "half", type: "paragraph", children: [{ type: "text", text: "a nee", marks: ["bold"] }, { type: "text", text: "dle z" }] };
    const { press, json } = await openEditor([half]);
    await press("replaceNext");
    expect(JSON.parse(json())[0].children).toEqual([{ type: "text", text: "a pin", marks: ["bold"] }, { type: "text", text: " z" }]);
  });

  it.each(["section", "item", "more", "box"])("finds the words of a section, of a list item and of the title of a box: %s", async (id) => {
    const words: InlineNode[] = [{ type: "text", text: "needle" }];
    const content = [
      paragraph("first", "needle"),
      { id: "section", type: "section", title: "needle" },
      { id: "list", type: "list", listType: "bullet", items: [{ type: "listItem", id: "item", children: words, continuations: [{ type: "paragraph", id: "more", children: words }] }] },
      { ...createBoxBlock("fancybox", "", { id: "box" }), title: words },
    ] as SigmaBlock[];
    const before = JSON.stringify(content), at = before.indexOf("needle", before.indexOf(`"id":"${id}"`));
    const { press, json } = await openEditor(content, { selectedId: id });
    await press("replaceNext");
    expect(json()).toBe(before.slice(0, at) + "pin" + before.slice(at + "needle".length));
  });
});

/**
 * While the search is used, the focus is in its field, and the caret stays in the text. A replacement changes the text from
 * outside: the text takes the document in again, and tells where its caret is. Until 0.2026.1238 that block was then the
 * selected one, and the next press replaced the words there. The editor above has no text, so it did not show.
 */
describe("replacing beside a text with a caret", () => {
  afterEach(() => clearTextRunSpan());

  it.each([
    ["before them", "a", [4]], ["between them", "c", [4]], ["behind them", "d", [4]],
    ["before them, in two parts of the text", "a", [2, 2]], ["between them, in two parts", "c", [2, 2]], ["behind them, in two parts", "d", [2, 2]],
  ] as const)("goes on to the next one with the caret %s", async (_where, caret, parts) => {
    let now = { document: documentOf(["a", "b", "c", "d"].map((id) => paragraph(id, `the needle ${id}`))), selectedId: null as string | null };
    let commands!: Commands;
    const setStatusMessage = vi.fn();
    function Shell() {
      const [, draw] = useReducer((times: number) => times + 1, 0);
      const setSelectedId = (id: string) => { now = { ...now, selectedId: id }; draw(); };
      commands = useDocumentSearchCommands({
        ...now, searchQuery: "needle", replaceText: "pin", setSelectedId, setStatusMessage,
        commitDocumentChange: (change) => { now = { ...now, document: typeof change === "function" ? change(now.document) : change }; draw(); },
      });
      return <>
        <input />
        {parts.map((size, order) => <TextFlowEditor key={order} blocks={now.document.content.slice(order * 2, order * 2 + size) as TextFlowBlock[]}
          selectedId={now.selectedId} historyRevision={0} onChange={() => {}}
          onSelect={(id, takenIn = false) => { if (movesSelectedBlock(takenIn, now.selectedId, now.document)) setSelectedId(id); }}
          textRunGroupId="body" textRunUnitId={`part${order}`} textRunScopeId="document" textRunOrder={order} />)}
      </>;
    }
    await act(async () => root.render(<Shell />));
    const texts = getTextRunEditors("body").map(({ editor }) => editor);
    /** What the paper shows: the blocks in which the words were replaced. */
    const replaced = () => texts.flatMap((text) => text.state.doc.children.filter((line) => line.textContent.includes("pin")).map((line) => line.attrs.sigmaDocId)).join("");
    await act(async () => texts.forEach((text) => text.state.doc.forEach((line, offset) => {
      if (line.attrs.sigmaDocId === caret) text.chain().focus().setTextSelection(offset + 3).run();
    })));
    expect(now.selectedId).toBe(caret);
    await act(async () => container.querySelector("input")!.focus());
    while (now.selectedId !== "b") await act(async () => commands.findNext());

    const seen: string[] = [];
    for (let i = 0; i < 4; i++) {
      await act(async () => commands.replaceNext());
      seen.push(`${replaced()}, then ${now.selectedId}`);
    }
    expect(seen).toEqual(["b, then c", "bc, then d", "bcd, then a", "abcd, then a"]);
    await act(async () => commands.replaceNext());
    expect(setStatusMessage).toHaveBeenLastCalledWith(tEditor("status.nothingToReplace"));
  });
});
