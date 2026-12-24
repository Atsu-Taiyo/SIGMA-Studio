// @vitest-environment happy-dom

import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Stepper } from "./Stepper";
import type { StepperProps } from "./Stepper";

let container: HTMLDivElement;
let root: Root;

// createRoot + act をテスト環境として使うことを React に伝える (React 18 以降の要求)。
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** 0〜5 を1つずつ動かす値。 */
function Count({ from = 0, ...props }: { from?: number } & Partial<StepperProps>) {
  const [count, setCount] = useState(from);
  return <Stepper label="回数" less="減らす" more="増やす" atLeast={count <= 0} atMost={count >= 5} value={`${count}回`} onStep={(by) => setCount(count + by)} {...props} />;
}
const render = (node: React.ReactNode) => act(() => root.render(node));
const button = (name: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;
const shown = () => container.querySelector("output")!.textContent;
const send = (name: string, type: string, init: PointerEventInit = {}) => {
  const event = type.startsWith("pointer") ? new PointerEvent(type, { bubbles: true, cancelable: true, isPrimary: true, button: 0, ...init }) : new MouseEvent(type, { bubbles: true, cancelable: true, detail: 1, ...init });
  act(() => { button(name).dispatchEvent(event); });
  return event;
};
/** 本物の画面と同じく、次に動くまでの間に描き直す。1つの act の中では描き直さない。 */
const wait = (ms: number) => { for (let left = ms; left > 0; left -= 20) act(() => { vi.advanceTimersByTime(Math.min(20, left)); }); };
/** 押して離す。`hold` は押している長さ。 */
const press = (name: string, hold = 50) => { send(name, "pointerdown"); wait(hold); send(name, "pointerup"); send(name, "click"); };

beforeEach(() => {
  vi.useFakeTimers();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

describe("Stepper", () => {
  it("names the value and both buttons, and says the value when it changes", () => {
    render(<Count />);
    const group = container.querySelector('[role="group"]')!;
    expect(group.getAttribute("aria-label")).toBe("回数");
    expect(Array.from(group.children, (child) => child.getAttribute("aria-label") ?? child.tagName)).toEqual(["減らす", "OUTPUT", "増やす"]);
    expect(container.querySelector("output")!.getAttribute("aria-live")).toBe("polite");
  });

  it("moves by one for each press, and rests at both ends", () => {
    render(<Count />);
    expect(button("減らす").disabled).toBe(true);
    press("増やす");
    press("増やす");
    expect(shown()).toBe("2回");
    expect(button("減らす").disabled).toBe(false);
    press("減らす");
    expect(shown()).toBe("1回");
  });

  it("goes on while it is held, without one more step when it is let go", () => {
    render(<Count />);
    send("増やす", "pointerdown");
    wait(399);
    expect(shown()).toBe("0回");
    wait(1);
    expect(shown()).toBe("1回");
    wait(240);
    expect(shown()).toBe("3回");
    send("増やす", "pointerup");
    send("増やす", "click");
    wait(1000);
    expect(shown()).toBe("3回");
    press("増やす");
    expect(shown()).toBe("4回");
  });

  it("stops at the end, and does not start again by itself when the value leaves the end", () => {
    render(<Count from={3} />);
    send("増やす", "pointerdown");
    wait(2000);
    expect(shown()).toBe("5回");
    // 押せなくなったボタンには pointerup が届かない。
    press("減らす");
    wait(2000);
    expect(shown()).toBe("4回");
  });

  it.each(["pointerleave", "pointercancel"])("stops when the press ends with %s", (end) => {
    render(<Count />);
    send("増やす", "pointerdown");
    // React は pointerleave を pointerout から作る。
    if (end === "pointerleave") send("増やす", "pointerout", { relatedTarget: document.body });
    else send("増やす", end);
    wait(2000);
    expect(shown()).toBe("0回");
  });

  it("moves by one from the keyboard also right after a hold", () => {
    render(<Count />);
    send("増やす", "pointerdown");
    wait(400);
    send("増やす", "pointerup");
    expect(shown()).toBe("1回");
    send("増やす", "click", { detail: 0 });
    expect(shown()).toBe("2回");
  });

  it("ignores the other buttons of a mouse and further fingers", () => {
    render(<Count />);
    send("増やす", "pointerdown", { button: 2 });
    send("増やす", "pointerdown", { isPrimary: false });
    wait(2000);
    expect(shown()).toBe("0回");
  });

  it("leaves the focus and the selection in the text, unless it has a field of its own", () => {
    render(<Count />);
    expect(send("増やす", "mousedown").defaultPrevented).toBe(true);
    render(<Stepper typed less="減らす" more="増やす" onStep={() => {}}><input aria-label="回数" /></Stepper>);
    expect(send("増やす", "mousedown").defaultPrevented).toBe(false);
    expect(container.querySelector('[role="group"]')).toBeNull();
    expect(container.querySelector("[data-typed]")).not.toBeNull();
  });

  it("clears its timer when it goes away while it is held", () => {
    const onStep = vi.fn();
    render(<Count onStep={onStep} />);
    send("増やす", "pointerdown");
    render(null);
    vi.advanceTimersByTime(2000);
    expect(onStep).not.toHaveBeenCalled();
  });
});
