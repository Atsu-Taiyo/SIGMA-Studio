// @vitest-environment happy-dom
import type { Editor } from "@tiptap/core";
import { act, useLayoutEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as Y from "yjs";

import { SharedDocument } from "@/features/collaboration/model/shared-document";
import { toBase64 } from "@/features/collaboration/model/protocol";
import { richText } from "@/features/collaboration/model/rich-text";
import type { ObjectValue } from "@/features/collaboration/model/value";
import type { CollaborationBridge, PresenceParticipant } from "@/features/collaboration/model/bridge";
import { RendererDocumentSession } from "@/features/collaboration/renderer/session";
import type { TextFlowBlock } from "@/features/text-editing";
import { createBlankDocument } from "@/lib/blank-document";
import { setAppLocale } from "@/lib/i18n/react";
import { DocumentSessionContext, DocumentWritableContext } from "./document-session-context";
import { clearTextRunSpan, getTextRunEditors } from "./text-flow/text-run-span";
import { TextFlowEditor } from "./TextFlowEditor";

/**
 * The browser moves the selection at once and tells ProseMirror a frame later. What a peer did in between put the old
 * selection back, and the next key deleted text that was no longer selected (0.552.0 and before). Here the browser
 * never tells (`selectionchange` is held back), so every path has to read the selection by itself.
 */
let root: Root;
let container: HTMLDivElement;
let peer: SharedDocument;
let session: RendererDocumentSession;
let showHeadingNumber: (number: string) => void;
let restore: (direction: "undo" | "redo") => void;
const holdBack = (event: Event) => event.stopImmediatePropagation();
const text = (id: string) => richText(peer.getRichFragment(id, "children")!);

beforeEach(() => {
  setAppLocale("ja");
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  peer = new SharedDocument();
  peer.initialize(JSON.parse(JSON.stringify({ ...createBlankDocument(), content: [
    { type: "heading", id: "h", level: 1, children: [{ type: "text", text: "見出し" }] },
    { type: "paragraph", id: "p", children: [{ type: "text", text: "この文を選ぶ。" }] },
  ] })) as ObjectValue, { sharedDocumentId: "shared", epoch: 1 });
  session = new RendererDocumentSession(
    { binding: { protocol: 1, epoch: 1, sharedDocumentId: "shared", docId: peer.project().docId as string, localFileId: "file" }, state: toBase64(peer.snapshot()), role: "editor", status: "saved", actorId: "self", assets: {} },
    { update: vi.fn(async () => {}), presence: vi.fn(async () => {}), flush: vi.fn(async () => {}) } as unknown as CollaborationBridge,
  );
  session.setActive(true);
});
afterEach(() => {
  window.removeEventListener("selectionchange", holdBack, true);
  clearTextRunSpan();
  act(() => root.unmount());
  container.remove();
  session.destroy();
  peer.destroy();
});

function Body({ writable = true }: { writable?: boolean }) {
  const [current, setCurrent] = useState(() => session.project());
  const [number, setNumber] = useState("1");
  useLayoutEffect(() => {
    showHeadingNumber = setNumber;
    restore = (direction) => setCurrent(session.restore(direction)!);
    return session.subscribe(() => setCurrent(session.project()));
  }, []);
  return <DocumentWritableContext.Provider value={writable}><DocumentSessionContext.Provider value={session}><TextFlowEditor
    blocks={current.content as TextFlowBlock[]} selectedId={null} historyRevision={0} onSelect={() => {}}
    headingNumbers={{ h: number }} textRunGroupId="body" textRunUnitId="unit" textRunScopeId="document" textRunOrder={0}
    onChange={(_ids, content) => setCurrent(session.change(session.project(), { ...session.project(), content }))}
  /></DocumentSessionContext.Provider></DocumentWritableContext.Provider>;
}
/** The whole sentence is selected, and ProseMirror knows. Then the user selects only `この文`, and it does not know yet. */
async function selectLess(): Promise<Editor> {
  await act(async () => root.render(<Body />));
  const [{ editor }] = getTextRunEditors("body");
  const start = editor.state.doc.firstChild!.nodeSize + 1;
  await act(async () => { editor.view.focus(); editor.commands.setTextSelection({ from: start, to: start + 7 }); });
  expect(selectedText(editor)).toBe("この文を選ぶ。");
  window.addEventListener("selectionchange", holdBack, true);
  selectInBrowser(editor, 3);
  expect(selectedText(editor)).toBe("この文を選ぶ。");
  return editor;
}
function selectInBrowser(editor: Editor, length: number): void {
  const node = [...editor.view.dom.querySelector('[data-sigma-doc-id="p"]')!.childNodes].find((child) => child.nodeType === Node.TEXT_NODE)!;
  window.getSelection()!.setBaseAndExtent(node, 0, node, length);
}
const selectedText = ({ state }: Editor) => state.doc.textBetween(state.selection.from, state.selection.to, "|");
function peerEdits(edit: () => void): void {
  const vector = peer.vector();
  peer.doc.transact(edit);
  session.receive({ type: "update", fileId: "file", epoch: 1, update: toBase64(peer.difference(vector)), identity: { actorId: "peer", operationId: "edit", kind: "manual" } });
}

it("a peer's edit leaves the selection the user has just made, and typing replaces only that", async () => {
  const editor = await selectLess();
  await act(async () => peerEdits(() => { text("h").insert(0, "新しい"); text("p").insert(0, "★"); }));
  expect(selectedText(editor)).toBe("この文");
  expect(window.getSelection()!.toString()).toBe("この文");
  expect(session.getSelection()).toEqual({ anchor: expect.objectContaining({ blockId: "p", offset: 1 }), head: expect.objectContaining({ blockId: "p", offset: 4 }) });

  await act(async () => { editor.commands.insertContent("これ"); });
  expect(editor.state.doc.textContent).toBe("新しい見出し★これを選ぶ。");
});

it("a peer's caret leaves it", async () => {
  const editor = await selectLess();
  const caret = toBase64(Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(text("p"), 5, -1)));
  await act(async () => session.receive({ type: "roster", fileId: "file", ownClientId: "own", participants: [
    { clientId: "other", actorId: "peer", role: "editor", profile: { actorId: "peer" }, state: { blockId: "p", selection: { anchor: caret, head: caret, anchorBlockId: "p", headBlockId: "p" } } } as unknown as PresenceParticipant,
  ] }));
  expect(container.querySelector(".session-peer-caret")).not.toBeNull();
  expect(selectedText(editor)).toBe("この文");
  expect(window.getSelection()!.toString()).toBe("この文");
});

it("what is drawn again later for the text, such as a number or a page break, leaves it", async () => {
  const editor = await selectLess();
  await act(async () => showHeadingNumber("2"));
  expect(selectedText(editor)).toBe("この文");
  expect(window.getSelection()!.toString()).toBe("この文");
});

it("undo and redo leave it", async () => {
  await act(async () => root.render(<Body />));
  const [{ editor }] = getTextRunEditors("body");
  await act(async () => { editor.view.focus(); editor.commands.insertContentAt(1, "自分の"); });
  expect(editor.state.doc.firstChild!.textContent).toBe("自分の見出し");
  for (const [direction, heading] of [["undo", "見出し"], ["redo", "自分の見出し"]] as const) {
    window.removeEventListener("selectionchange", holdBack, true);
    await selectLess();
    await act(async () => restore(direction));
    expect(editor.state.doc.firstChild!.textContent).toBe(heading);
    expect(selectedText(editor)).toBe("この文");
    expect(window.getSelection()!.toString()).toBe("この文");
  }
});

it("undoing the first figure keeps the unread selection and a peer's delayed figure", async () => {
  const square = (id: string, x: number) => ({
    id, type: "geo", x, y: 10, rotation: 0,
    props: { w: 40, h: 40, geo: "rectangle", fill: "none", color: "#111111", labelColor: "#111111", dash: "solid", size: "s" },
  } as const);
  const before = session.project();
  const first = square("own", 10);
  session.change(before, { ...before, pageLayout: { ...before.pageLayout!,
    overlay: { overlaySnapshot: { version: 1, shapes: [first], assets: {} } },
  } });
  peer.applyUpdate(session.shared.difference(peer.vector()));
  const old = peer.project();
  const next = structuredClone(old);
  const overlay = (next.pageLayout as ObjectValue).overlay as ObjectValue;
  ((overlay.overlaySnapshot as ObjectValue).shapes as ObjectValue[]).push(square("other", 100));
  peer.change(old, next);
  const delayed = toBase64(peer.difference(session.shared.vector()));

  const editor = await selectLess();
  const check = (expected: string[]) => {
    expect(selectedText(editor)).toBe("この文");
    expect(window.getSelection()!.toString()).toBe("この文");
    expect(session.project().pageLayout?.overlay?.overlaySnapshot?.shapes.map(shape => shape.id).sort()).toEqual(expected);
  };
  await act(async () => restore("undo"));
  check([]);
  await act(async () => session.receive({ type: "update", fileId: "file", epoch: 1, update: delayed,
    identity: { actorId: "peer", operationId: "add", kind: "manual" } }));
  check(["other"]);
  await act(async () => restore("redo"));
  check(["other", "own"]);
  await act(async () => restore("undo"));
  check(["other"]);
});

it("the next key starts from the caret the browser has already moved", async () => {
  await act(async () => root.render(<Body />));
  const [{ editor }] = getTextRunEditors("body");
  const start = editor.state.doc.firstChild!.nodeSize + 1;
  await act(async () => { editor.view.focus(); editor.commands.setTextSelection(1); });
  window.addEventListener("selectionchange", holdBack, true);
  selectInBrowser(editor, 0);
  expect(editor.state.selection.head).toBe(1);
  await act(async () => { editor.view.dom.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", keyCode: 40, bubbles: true, cancelable: true })); });
  expect(editor.state.selection.head).toBe(start);
});

it("text that is still being converted is not read", async () => {
  const editor = await selectLess();
  await act(async () => { editor.view.dom.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })); });
  const { domObserver } = editor.view as unknown as { domObserver: { flush(): void } };
  expect(editor.view.composing).toBe(true);
  const dispatch = vi.spyOn(editor.view, "dispatch");
  const read = vi.spyOn(domObserver, "flush");
  // Measure only the heading refresh. Yielding to timers here can also count the
  // independent flush ProseMirror's DOMObserver.stop schedules after 20 ms.
  act(() => showHeadingNumber("2"));
  expect(dispatch).toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
});

it("who may only read keeps the selection to copy, though the text never has the focus", async () => {
  await act(async () => root.render(<Body writable={false} />));
  const [{ editor }] = getTextRunEditors("body");
  // A caret that another test asked for goes to the next editor that opens, with the focus. A browser gives it none.
  editor.view.dom.blur();
  await act(async () => { selectInBrowser(editor, 7); document.dispatchEvent(new Event("selectionchange")); });
  expect(editor.view.hasFocus()).toBe(false);
  expect(selectedText(editor)).toBe("この文を選ぶ。");

  window.addEventListener("selectionchange", holdBack, true);
  selectInBrowser(editor, 3);
  await act(async () => peerEdits(() => { text("p").insert(0, "★"); }));
  expect(editor.state.doc.textContent).toBe("見出し★この文を選ぶ。");
  expect(window.getSelection()!.toString()).toBe("この文");
  expect(selectedText(editor)).toBe("この文");
});
