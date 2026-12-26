// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { sampleDocument } from "@/lib/sample-document";

import { AiTaskDock } from "./AiTaskDock";
import { CARD_HOVER_REST_MS } from "./GraphItemActionsMenu";
import { GraphWidgetCard } from "./GraphSettingsControls";

// 変換を取り消す Esc (変換中: isComposing、または Safari の keyCode 229) は入力欄のもの。
// 開いている一覧・札・小さな窓は、その Esc では閉じず、次のふつうの Esc で閉じる。

let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const COMPOSING: [string, KeyboardEventInit & { keyCode: number }][] = [
  ["変換中の Esc", { isComposing: true, keyCode: 229 }],
  ["Safari が変換の後に送る Esc", { keyCode: 229 }],
];

const escape = (target: EventTarget, init: KeyboardEventInit & { keyCode: number }) => act(async () => {
  target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true, ...init }));
});

it.each(COMPOSING)("AI タスクの一覧は、%s では閉じない", async (_name, composing) => {
  await act(async () => root.render(
    <AiTaskDock
      documentIdentityKey="file_1"
      document={sampleDocument}
      previewGroups={[]}
      staleGroups={[]}
      activeDocumentRevision={null}
      busy={false}
      onApplyGroup={async () => ({ ok: true }) as never}
      onDismissGroup={() => undefined}
      onRebaseGroup={async () => ({ ok: true })}
      onRevertProposal={() => undefined}
      resolvedProposals={[]}
    />,
  ));
  const toggle = document.querySelector<HTMLButtonElement>(".ai-task-dock-toggle")!;
  await act(async () => { document.querySelector(".ai-task-dock-root")!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })); });
  expect(toggle.getAttribute("aria-expanded")).toBe("true");

  // 本文で日本語を打っている途中。
  await escape(document.body, composing);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  await escape(document.body, { keyCode: 27 });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
});

it.each(COMPOSING)("立体の詳しい設定の札は、%s では閉じない (札の外でも中でも)", async (_name, composing) => {
  vi.useFakeTimers();
  await act(async () => root.render(
    <GraphWidgetCard label="回転体 の詳細設定" title={<span>回転体</span>} openDetailsOnCardHover>
      <input aria-label="オブジェクト名" />
    </GraphWidgetCard>,
  ));
  const details = () => document.querySelector('[role="dialog"][aria-label="回転体 の詳細設定"]');
  const card = document.querySelector<HTMLElement>(".graph-curve-editor")!;
  await act(async () => { card.dispatchEvent(new MouseEvent("mouseenter")); });
  await act(async () => { vi.advanceTimersByTime(CARD_HOVER_REST_MS); });
  expect(details()).not.toBeNull();

  // 札の外 (パネルの名前の欄など) で打っている途中: GraphItemActionsMenu が受ける Esc。
  await escape(document.body, composing);
  expect(details()).not.toBeNull();
  // 札の中の欄で打っている途中: ToolbarPopover が受ける Esc。
  await escape(details()!.querySelector("input")!, composing);
  expect(details()).not.toBeNull();

  await escape(details()!.querySelector("input")!, { keyCode: 27 });
  expect(details()).toBeNull();
});
