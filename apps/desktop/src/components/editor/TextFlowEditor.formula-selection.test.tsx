// @vitest-environment happy-dom
import type { Editor } from "@tiptap/core";
import { act, useLayoutEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { requestInlineMathEdit } from "@/components/tiptap/inline-math-edit-request";
import { SELECT_INLINE_MATH_EVENT } from "@/components/tiptap/inline-math-extension";
import type { CollaborationBridge } from "@/features/collaboration/model/bridge";
import { toBase64 } from "@/features/collaboration/model/protocol";
import { richText } from "@/features/collaboration/model/rich-text";
import { SharedDocument } from "@/features/collaboration/model/shared-document";
import type { ObjectValue } from "@/features/collaboration/model/value";
import { RendererDocumentSession } from "@/features/collaboration/renderer/session";
import type { TextFlowBlock } from "@/features/text-editing";
import { createBlankDocument } from "@/lib/blank-document";
import { setAppLocale } from "@/lib/i18n/react";
import { setInlineMathInputMode } from "@/lib/inline-math-mode";
import { DocumentSessionContext } from "./document-session-context";
import { clearTextRunSpan, getTextRunEditors } from "./text-flow/text-run-span";
import { TextFlowEditor } from "./TextFlowEditor";

/**
 * Whoever writes a formula is in the formula's own field, and the text around it keeps the formula selected. Taking in
 * the document moves that selection to the end and back. It was reported as if the user had chosen another place: the
 * formula was no longer the selected one, and its palette closed under a resting pointer (0.2026.1238 and before).
 */
let root: Root;
let container: HTMLDivElement;
/** What the shell keeps: the formula it was told of last, or nothing once a place in the text is reported. */
let selectedFormula: string | null;
const onFormula = (event: Event) => { selectedFormula = (event as CustomEvent<{ id: string }>).detail.id; };

const paragraph = (id: string, text: string): TextFlowBlock => ({ type: "paragraph", id, children: [{ type: "text", text }] });
const surface = (order: number) => ({
  selectedId: null, historyRevision: 0, onSelect: () => { selectedFormula = null; },
  textRunGroupId: "body", textRunUnitId: `unit${order}`, textRunScopeId: "document", textRunOrder: order,
});

beforeEach(() => {
  setAppLocale("ja");
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  selectedFormula = null;
  window.addEventListener(SELECT_INLINE_MATH_EVENT, onFormula);
});
afterEach(() => {
  window.removeEventListener(SELECT_INLINE_MATH_EVENT, onFormula);
  clearTextRunSpan();
  act(() => root.unmount());
  container.remove();
  setInlineMathInputMode("mathlive");
});

/** Starts a formula after the first two characters, as Ctrl+M does, and waits until its field has the focus. */
async function writeFormula(): Promise<Editor> {
  const [{ editor }] = getTextRunEditors("body");
  await act(async () => {
    editor.view.focus();
    editor.chain().setTextSelection(3).insertMathInline({ id: "m1", tex: "" }).run();
    requestInlineMathEdit(editor, "m1");
  });
  await act(async () => { await vi.waitFor(() => expect(document.activeElement?.matches(".inline-math-field")).toBe(true), 10_000); });
  expect(selectedFormula).toBe("m1");
  return editor;
}

it.each([
  ["the text it was put into is drawn late", 2, "mathlive"],
  ["its text grows and the last paragraph moves to the next part", 1, "mathlive"],
  // This field stands outside the text, in a popover of its own.
  ["the text it was put into is drawn late, and it is written as TeX", 2, "tex"],
] as const)("keeps the formula selected when %s", async (_when, staying, mode) => {
  setInlineMathInputMode(mode);
  let written: TextFlowBlock[] = [];
  let draw!: () => void;
  /** Like the app, the document draws a moment after it was written. By then the focus is in the formula. */
  function Body() {
    const [parts, setParts] = useState([[paragraph("p1", "数式を書く"), paragraph("p2", "次の段落")], [paragraph("p3", "下の段落")]]);
    useLayoutEffect(() => {
      draw = () => setParts(([, below]) => [written.slice(0, staying), [...written.slice(staying), ...below]]);
    }, []);
    return parts.map((blocks, order) => <TextFlowEditor key={order} {...surface(order)} blocks={blocks}
      onChange={(_ids, next) => { written = next; }} />);
  }
  await act(async () => root.render(<Body />));
  const editor = await writeFormula();

  await act(async () => draw());
  expect(getTextRunEditors("body").map((part) => part.editor.state.doc.childCount)).toEqual([staying, 3 - staying]);
  expect(selectedFormula).toBe("m1");

  // Going back to the text is a choice of the user's.
  await act(async () => { editor.view.focus(); });
  expect(selectedFormula).toBeNull();
});

it("keeps the formula selected when a peer edits the text before it, until a peer deletes it", async () => {
  const peer = new SharedDocument();
  peer.initialize(JSON.parse(JSON.stringify({ ...createBlankDocument(), content: [paragraph("p1", "数式を書く")] })) as ObjectValue,
    { sharedDocumentId: "shared", epoch: 1 });
  const session = new RendererDocumentSession(
    { binding: { protocol: 1, epoch: 1, sharedDocumentId: "shared", docId: peer.project().docId as string, localFileId: "file" }, state: toBase64(peer.snapshot()), role: "editor", status: "saved", actorId: "self", assets: {} },
    { update: vi.fn(async () => {}), presence: vi.fn(async () => {}), flush: vi.fn(async () => {}) } as unknown as CollaborationBridge,
  );
  session.setActive(true);
  function Body() {
    const [current, setCurrent] = useState(() => session.project());
    useLayoutEffect(() => session.subscribe(() => setCurrent(session.project())), []);
    return <DocumentSessionContext.Provider value={session}><TextFlowEditor {...surface(0)} blocks={current.content as TextFlowBlock[]}
      onChange={(_ids, content) => setCurrent(session.change(session.project(), { ...session.project(), content }))} />
    </DocumentSessionContext.Provider>;
  }
  await act(async () => root.render(<Body />));
  const editor = await writeFormula();

  const peerEdits = (edit: (text: ReturnType<typeof richText>) => void) => act(async () => {
    peer.applyUpdate(session.shared.difference(peer.vector()));
    const vector = peer.vector();
    peer.doc.transact(() => edit(richText(peer.getRichFragment("p1", "children")!)));
    session.receive({ type: "update", fileId: "file", epoch: 1, update: toBase64(peer.difference(vector)), identity: { actorId: "peer", operationId: "edit", kind: "manual" } });
  });

  await peerEdits((text) => text.insert(0, "ここに"));
  expect(editor.state.doc.textContent).toBe("ここに数式を書く");
  expect(selectedFormula).toBe("m1");

  await peerEdits((text) => text.delete(5, 1));
  expect(container.querySelector(".inline-math-node")).toBeNull();
  expect(selectedFormula).toBeNull();
  session.destroy();
  peer.destroy();
});
