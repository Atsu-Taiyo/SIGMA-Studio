// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { sampleDocument } from "@/lib/sample-document";

import { CommentDock, type CommentDockProps } from "./CommentDock";
import { FloatingCommentComposer } from "./FloatingCommentComposer";

// 入力欄の中身 (文字の編集) は見ない。Esc を受ける外側だけを確かめる。
vi.mock("@/components/editor/CommentThreadsPanel", () => ({
  CommentThreadsPanel: () => <p tabIndex={0} />,
  PendingCommentComposer: () => <p tabIndex={0} />,
}));

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const FIELDS: [string, (close: () => void) => React.ReactNode][] = [
  ["選んだ所に浮かぶコメントの欄", (close) => (
    <FloatingCommentComposer
      placement={{ left: 0, top: 0 }}
      author={{ name: "ゲスト" }}
      anchor={{ type: "block", blockId: "p_1" }}
      draft={[{ type: "text", text: "書きかけ" }]}
      document={sampleDocument}
      onDraftChange={() => undefined}
      onSubmit={() => undefined}
      onCancel={() => undefined}
      onDock={close}
    />
  )],
  ["コメントの一覧", (close) => (
    <CommentDock document={sampleDocument} open panel={{ threads: [] } as unknown as CommentDockProps["panel"]} onOpenChange={close} />
  )],
];

it.each(FIELDS)("%s は、変換を取り消す Esc では閉じず、次の Esc で閉じる", async (_name, field) => {
  const close = vi.fn();
  await act(async () => root.render(field(close)));
  const typing = document.querySelector("p[tabindex]")!;
  const escape = (init: KeyboardEventInit & { keyCode: number }) => act(async () => {
    typing.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true, ...init }));
  });

  await escape({ isComposing: true, keyCode: 229 });
  expect(close).not.toHaveBeenCalled();
  await escape({ keyCode: 27 });
  expect(close).toHaveBeenCalledOnce();
});
