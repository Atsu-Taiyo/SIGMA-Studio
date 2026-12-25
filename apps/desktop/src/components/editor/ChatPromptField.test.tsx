// @vitest-environment happy-dom

import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ChatPromptField } from "./ChatPromptField";

// createRoot + act をテスト環境として使うことを React に伝える (React 18 以降の要求)。
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
const onSubmit = vi.fn();
const onCancel = vi.fn();

const render = (props: Partial<ComponentProps<typeof ChatPromptField>> = {}) =>
  act(() => root.render(<ChatPromptField value="この式は？" onChange={() => {}} onSubmit={onSubmit} onCancel={onCancel} {...props} />));
const field = () => container.querySelector("textarea")!;
const button = () => container.querySelector("button")!;
const enter = () => act(() => { field().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });

beforeEach(() => {
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("ChatPromptField", () => {
  it("sends with the button and with Enter", () => {
    render();
    act(() => button().click());
    enter();
    expect(onSubmit).toHaveBeenCalledTimes(2);
  });

  it("still takes writing while only sending is stopped", () => {
    render({ sendDisabled: true });
    expect([field().disabled, button().disabled]).toEqual([false, true]);
    enter();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("offers to stop while an answer is made, and Enter sends nothing then", () => {
    render({ busy: true });
    act(() => button().click());
    enter();
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("carries its size to the styles, and is as on the PC without one", () => {
    render();
    expect(container.querySelector(".chat-prompt-field")!.getAttribute("data-size")).toBe("md");
    render({ size: "touch" });
    expect(container.querySelector(".chat-prompt-field")!.getAttribute("data-size")).toBe("touch");
  });
});
