import { describe, expect, it, vi } from "vitest";

import { isComposingKeyboardEvent, withoutComposingKeys } from "./composing-key";

/** 変換を確定する Enter の届き方。Safari は変換が終わった後に送るので、`keyCode` にしか印が残らない。 */
const COMPOSING = {
  Chromium: { key: "Enter", isComposing: true, keyCode: 229 },
  Safari: { key: "Enter", isComposing: false, keyCode: 229 },
  Windows: { key: "Process", isComposing: false, keyCode: 229 },
};
const PLAIN = { key: "Enter", isComposing: false, keyCode: 13 };

describe("変換中のキー", () => {
  it.each(Object.entries(COMPOSING))("%s の確定の Enter を見分ける", (_name, event) => {
    expect(isComposingKeyboardEvent(event)).toBe(true);
  });

  it("変換していないときの Enter は、ふつうのキー", () => {
    expect(isComposingKeyboardEvent(PLAIN)).toBe(false);
  });

  it("欄の処理にも外側にも渡さず、ふつうのキーはそのまま渡す", () => {
    const onKeyDown = vi.fn(), stopPropagation = vi.fn(), pressed = withoutComposingKeys(onKeyDown);
    pressed({ nativeEvent: COMPOSING.Safari, stopPropagation });
    expect(onKeyDown).not.toHaveBeenCalled();
    expect(stopPropagation).toHaveBeenCalledOnce();
    pressed({ nativeEvent: PLAIN, stopPropagation });
    expect(onKeyDown).toHaveBeenCalledOnce();
    expect(stopPropagation).toHaveBeenCalledOnce();
  });
});
