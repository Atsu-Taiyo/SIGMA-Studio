// @vitest-environment happy-dom
import { act, type KeyboardEventHandler } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AiChatTextInput } from "../editor/AiChatTextInput";
import { SearchField } from "./SearchField";
import { TextArea, TextField } from "./TextField";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

type Keys = { onKeyDown: KeyboardEventHandler<HTMLElement> };
const FIELDS: [string, (keys: Keys) => React.ReactNode][] = [
  ["TextField", (keys) => <TextField aria-label="名前" {...keys} />],
  ["TextArea", (keys) => <TextArea aria-label="説明" {...keys} />],
  ["SearchField", (keys) => <SearchField aria-label="検索" value="" onChange={() => undefined} {...keys} />],
  ["AiChatTextInput", (keys) => <AiChatTextInput aria-label="指示" {...keys} />],
];

describe.each(FIELDS)("%s", (_name, field) => {
  function press(init: KeyboardEventInit & { keyCode: number }) {
    act(() => {
      container.querySelector("input, textarea")!.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
    });
  }

  it("変換中の Enter と Esc は、欄を使う画面にも、欄の外にも届かない", () => {
    const onKeyDown = vi.fn(), around = vi.fn(), page = vi.fn();
    act(() => root.render(<div onKeyDown={around}>{field({ onKeyDown })}</div>));
    window.addEventListener("keydown", page);
    try {
      press({ key: "Enter", isComposing: true, keyCode: 229 });
      press({ key: "Escape", isComposing: true, keyCode: 229 });
      // Safari: 確定の Enter は、変換が終わった後に届く。
      press({ key: "Enter", isComposing: false, keyCode: 229 });
      for (const heard of [onKeyDown, around, page]) expect(heard).not.toHaveBeenCalled();

      press({ key: "Enter", isComposing: false, keyCode: 13 });
      for (const heard of [onKeyDown, around, page]) expect(heard).toHaveBeenCalledOnce();
    } finally {
      window.removeEventListener("keydown", page);
    }
  });
});
