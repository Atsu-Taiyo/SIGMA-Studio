// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { sampleDocument } from "@/lib/sample-document";

import { AiRunCardComposer } from "./ai-run-card-composer";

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
  container.remove();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("AiRunCardComposer add menu", () => {
  it("keeps the card open when the 「＋」 menu takes focus from the empty input", async () => {
    // 「＋」の一覧 (共通の Menu) はカードの外 (body) に描かれ、開くと焦点が一覧へ移る。空の入力欄の
    // blur はカードから出たときにカードを閉じるので、この移動をカードの外と数えるとファイルを添付できない。
    const onRequestClose = vi.fn();
    await act(async () => root.render(
      <AiRunCardComposer
        roomId="room-1"
        documentIdentityKey="doc-1"
        document={sampleDocument}
        anchor={{ primaryBlockId: null, blockIds: [], shapeIds: [] }}
        provider="claude"
        onRequestClose={onRequestClose}
      />,
    ));
    const input = container.querySelector<HTMLTextAreaElement>("textarea")!;
    await act(async () => input.focus());
    expect(document.activeElement).toBe(input);

    // マウスで押したとき。共通の Menu は pointerdown で開き、ボタンを経ずに一覧へ焦点を移す。
    const add = container.querySelector<HTMLButtonElement>('button[aria-label="コンテキストを追加"]')!;
    await act(async () => {
      add.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, pointerType: "mouse" }));
    });

    const menu = document.querySelector<HTMLElement>('[role="menu"][aria-label="コンテキストを追加"]');
    expect(menu).not.toBeNull();
    expect(container.contains(menu)).toBe(false);
    expect(menu!.contains(document.activeElement)).toBe(true);
    expect(onRequestClose).not.toHaveBeenCalled();
  });
});
