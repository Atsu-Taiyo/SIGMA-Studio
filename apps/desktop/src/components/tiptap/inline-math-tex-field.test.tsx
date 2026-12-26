// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { DEFAULT_MATH_RENDER_ENVIRONMENT } from "@/lib/math-environment";
import { InlineMathField } from "./inline-math-extension";

let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
  root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function renderField(tex: string, onCommit = vi.fn()) {
  act(() => root.render(
    <InlineMathField
      tex={tex} locked={false} mathEnvironment={DEFAULT_MATH_RENDER_ENVIRONMENT}
      initialCursorPosition="end" initialLatexCommandTrigger={null} initialPlaceholderIndex={null}
      onInput={vi.fn()} onCancel={vi.fn()} onCommit={onCommit}
      onReturnToTextAfter={vi.fn()} onReturnToTextBefore={vi.fn()}
      onPointerDown={vi.fn()} onMouseDown={vi.fn()} onKeyDown={vi.fn()}
    />,
  ));
  return document.querySelector("textarea")!;
}

function replace(input: HTMLTextAreaElement, text: string, start = text.length, end = start) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, text);
    input.setSelectionRange(start, end);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function addCharge() {
  const charge = [...document.querySelectorAll("button")].find(button => button.textContent === "²⁺")!;
  act(() => charge.click());
}

function nextFrame() {
  act(() => { vi.advanceTimersToNextFrame(); });
}

it("keeps a replacement typed before the first frame when adding a charge and committing", () => {
  const commit = vi.fn();
  const input = renderField("\\ce{2H2 + O2 -> 2H2O}", commit);
  replace(input, "\\ce{Fe}");
  nextFrame();
  addCharge();
  nextFrame();
  expect(input.value).toBe("\\ce{Fe^2+}");
  expect(document.activeElement).toBe(input);
  expect(input.selectionStart).toBe(9);
  act(() => input.blur());
  expect(commit).toHaveBeenCalledExactlyOnceWith("\\ce{Fe^2+}");
});

it("uses the current selection after an external change and a new edit in the same frame", () => {
  const input = renderField("\\ce{Cu}");
  nextFrame();
  renderField("\\ce{Zn}");
  expect(input.value).toBe("\\ce{Zn}");
  replace(input, "\\ce{Fe^3+ + Cl}", 6, 9);
  addCharge();
  expect(input.value).toBe("\\ce{Fe^2+ + Cl}");
  expect([input.selectionStart, input.selectionEnd]).toEqual([9, 9]);
  input.setSelectionRange(4, 6);
  nextFrame();
  expect([input.selectionStart, input.selectionEnd]).toEqual([4, 6]);
});

it("places a charge inside the live closing brace even before the input event", () => {
  const input = renderField("\\ce{Cu + Zn}");
  input.value = "\\ce{Fe}";
  input.setSelectionRange(7, 7);
  addCharge();
  nextFrame();
  expect(input.value).toBe("\\ce{Fe^2+}");
});
