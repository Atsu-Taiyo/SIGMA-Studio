// @vitest-environment happy-dom

import type { Editor } from "@tiptap/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";

import { EMPTY_OVERLAY_SELECTION } from "@/components/editor/editor-shell/constants";
import { PageCanvasEditor } from "@/components/editor/PageCanvasEditor";
import { replaceTopLevelTextFlowBlocks } from "@/features/text-editing";
import { createBlankDocument } from "@/lib/blank-document";

import { INSERT_MANUAL_BREAK_EVENT } from "./text-flow/manual-break-command";

const noop = () => {};
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

// 打った文字は、教材に入ってから少し後に描かれる。ここでは描かないまま、改ページを頼む。
it("新しい教材の最初の行を打ってすぐの改ページは、その行の後ろに入る", async () => {
  const drawn = createBlankDocument("新しい教材");
  let latest = drawn;
  await act(async () => root.render(<PageCanvasEditor
    document={drawn} getDocument={() => latest} historyRevision={0} fontSize={14} zoom={100}
    selectedId={null} selectedInlineMath={null} overlaySelection={EMPTY_OVERLAY_SELECTION}
    pendingDeletion={null} overlayCommandRequest={null} overlayImageRequest={null} overlayActionRequest={null}
    onReplaceTextFlow={(ids, blocks) => { latest = { ...latest, content: replaceTopLevelTextFlowBlocks(latest.content, ids, blocks) }; }}
    onSelect={noop} onChange={noop} onDelete={noop} onCopyBlock={noop} onDuplicate={noop} onMove={noop} onAddProblemBlock={noop}
    onPageLayoutChange={noop} onOverlayChange={noop} onOverlayImagesRequest={noop} onReanchorOverlay={noop}
    onOverlayCommandHandled={noop} onOverlayImageHandled={noop} onOverlayActionHandled={noop}
  />));
  const { editor } = container.querySelector<HTMLElement & { editor: Editor }>(".text-flow-editor")!;

  await act(async () => { editor.chain().focus().insertContent("はじめに").run(); });
  await act(async () => { window.dispatchEvent(new CustomEvent(INSERT_MANUAL_BREAK_EVENT)); });

  expect(latest.content).toMatchObject([
    { id: drawn.content[0].id, children: [{ type: "text", text: "はじめに" }] },
    { type: "paragraph", pagination: { break: true }, children: [] },
  ]);
});
