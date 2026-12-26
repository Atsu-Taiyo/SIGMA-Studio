// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { TextFlowEditor } from "@/components/editor/TextFlowEditor";
import { clearTextRunSpan, getTextRunEditors } from "@/components/editor/text-flow/text-run-span";
import type { SigmaDocument } from "@/features/document";
import type { TextFlowBlock } from "@/features/text-editing";
import { createBlankDocument } from "@/lib/blank-document";
import { movesSelectedBlock } from "./body-selection";

/**
 * A long text is drawn in several parts, each with a caret of its own, also those which nobody writes in. When the
 * document is changed from outside, by the search, by AI or by a peer, the part with the change takes it in again and tells
 * where its caret is. Until 0.2026.1238 that became the selected block, and the next command was carried out there.
 */
let root: Root, container: HTMLDivElement;
/** Two parts, with "a" and "b" in the first, and "c" and "d" in the second. */
let parts: TextFlowBlock[][];
let selectedId: string | null;
const line = (id: string, text = `line ${id}`): TextFlowBlock => ({ type: "paragraph", id, children: [{ type: "text", text }] });

function draw() {
  const document = { ...createBlankDocument(), content: parts.flat() } as SigmaDocument;
  root.render(<>
    <input />
    {parts.map((blocks, order) => <TextFlowEditor key={order} blocks={blocks} selectedId={selectedId} historyRevision={0} onChange={() => {}}
      onSelect={(id, takenIn = false) => { if (movesSelectedBlock(takenIn, selectedId, document)) { selectedId = id; draw(); } }}
      textRunGroupId="body" textRunUnitId={`part${order}`} textRunScopeId="document" textRunOrder={order} />)}
  </>);
}
const putCaret = (part: number, block: number) => act(async () => {
  const { editor } = getTextRunEditors("body")[part];
  editor.chain().focus().setTextSelection(editor.state.doc.children.slice(0, block).reduce((sum, node) => sum + node.nodeSize, 0) + 3).run();
});
const changeFromOutside = (next: TextFlowBlock[][]) => act(async () => { parts = next; draw(); });
const shown = () => getTextRunEditors("body").map(({ editor }) => editor.state.doc.children.map((node) => node.textContent).join("|"));

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  parts = [[line("a"), line("b")], [line("c"), line("d")]];
  selectedId = null;
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  await act(async () => draw());
});
afterEach(async () => {
  clearTextRunSpan();
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("stays with the block in which the caret is, when another part of the text is changed", async () => {
  await putCaret(0, 1);
  expect(selectedId).toBe("b");
  await changeFromOutside([parts[0], [line("c"), line("d", "changed")]]);
  expect(shown()).toEqual(["line a|line b", "line c|changed"]);
  expect(selectedId).toBe("b");
});

it("stays with a block which was chosen from outside, when the part with the caret is changed", async () => {
  await putCaret(0, 0);
  await act(async () => { container.querySelector("input")!.focus(); selectedId = "b"; draw(); });
  await changeFromOutside([[line("a"), line("b", "changed")], parts[1]]);
  expect(shown()[0]).toBe("line a|changed");
  expect(selectedId).toBe("b");
});

it("goes to the caret when the selected block is deleted", async () => {
  await putCaret(0, 0);
  await act(async () => { container.querySelector("input")!.focus(); selectedId = "b"; draw(); });
  await changeFromOutside([[line("a")], parts[1]]);
  expect(selectedId).toBe("a");
});
