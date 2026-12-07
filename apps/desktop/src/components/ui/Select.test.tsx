// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Select } from "./Select";
import { ModalFrame } from "./Modal";

const OPTIONS = [
  { value: "x", label: "x軸" },
  { value: "y", label: "y軸" },
  { value: "locked", label: "選べない軸", disabled: true },
  { value: "z", label: "z軸" },
];

let container: HTMLDivElement;
let root: Root;

// createRoot + act をテスト環境として使うことを React に伝える (React 18 以降の要求)。
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function render(node: React.ReactNode) {
  act(() => {
    root.render(node);
  });
}

function trigger(): HTMLButtonElement {
  const element = container.querySelector<HTMLButtonElement>(".ui-select");
  if (!element) throw new Error("Select のトリガーが見つかりません");
  return element;
}

function listbox(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[role="listbox"]');
}

function options(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'));
}

function option(value: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(`[role="option"][data-value="${value}"]`);
  if (!element) throw new Error(`選択肢 ${value} が見つかりません`);
  return element;
}

function press(target: Element, key: string) {
  act(() => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

describe("Select", () => {
  it("keeps the option list inside the app instead of handing it to the OS", () => {
    render(<Select aria-label="回転軸" value="y" options={OPTIONS} onChange={() => {}} />);

    // Radix がフォーム用に置く隠しの select は、form の外では描かれない。
    expect(container.querySelector("select")).toBeNull();
    expect(trigger().getAttribute("role")).toBe("combobox");
    expect(trigger().getAttribute("aria-haspopup")).toBe("listbox");
    expect(trigger().textContent).toContain("y軸");
    // 閉じている間は選択肢のDOMを持たない。
    expect(listbox()).toBeNull();

    act(() => trigger().click());
    expect(trigger().getAttribute("aria-expanded")).toBe("true");
    expect(trigger().getAttribute("aria-controls")).toBe(listbox()?.id);
    expect(options().map((element) => element.textContent)).toEqual(["x軸", "y軸", "選べない軸", "z軸"]);
    expect(option("y").dataset.state).toBe("checked");
    expect(option("x").dataset.state).toBe("unchecked");
  });

  it("commits a clicked option by its own value and closes", () => {
    const picked: string[] = [];
    render(<Select aria-label="回転軸" value="y" options={OPTIONS} onChange={(value) => picked.push(value)} />);

    act(() => trigger().click());
    act(() => option("z").click());
    expect(picked).toEqual(["z"]);
    expect(listbox()).toBeNull();
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
  });

  it("opens from the keyboard, commits with Enter, and cancels with Escape", () => {
    const picked: string[] = [];
    render(<Select aria-label="回転軸" value="y" options={OPTIONS} onChange={(value) => picked.push(value)} />);

    press(trigger(), "ArrowDown");
    expect(trigger().getAttribute("aria-expanded")).toBe("true");
    press(option("z"), "Enter");
    expect(picked).toEqual(["z"]);
    expect(listbox()).toBeNull();

    press(trigger(), "Enter");
    expect(listbox()).not.toBeNull();
    press(option("x"), "Escape");
    expect(listbox()).toBeNull();
    expect(picked).toEqual(["z"]);
  });

  it("never commits a disabled option", () => {
    const picked: string[] = [];
    render(<Select aria-label="回転軸" value="x" options={OPTIONS} onChange={(value) => picked.push(value)} />);

    act(() => trigger().click());
    expect(option("locked").hasAttribute("data-disabled")).toBe(true);
    act(() => option("locked").click());
    expect(picked).toEqual([]);
    expect(listbox()).not.toBeNull();
  });

  it("accepts the empty string as an ordinary option value", () => {
    const picked: string[] = [];
    const inheritOptions = [{ value: "", label: "既定に従う" }, { value: "serif", label: "明朝" }];
    render(<Select aria-label="書体" value="" options={inheritOptions} onChange={(value) => picked.push(value)} />);

    expect(trigger().textContent).toContain("既定に従う");
    expect(trigger().dataset.value).toBe("");
    act(() => trigger().click());
    act(() => option("serif").click());
    expect(picked).toEqual(["serif"]);

    render(<Select aria-label="書体" value="serif" options={inheritOptions} onChange={(value) => picked.push(value)} />);
    act(() => trigger().click());
    act(() => option("").click());
    expect(picked).toEqual(["serif", ""]);
  });

  it("shows the placeholder when the value matches no option", () => {
    render(<Select aria-label="回転軸" value="w" placeholder="軸を選ぶ" options={OPTIONS} onChange={() => {}} />);

    expect(trigger().textContent).toContain("軸を選ぶ");
    expect(trigger().hasAttribute("data-placeholder")).toBe(true);
  });

  it("publishes the current value and list size on the closed trigger", () => {
    render(<Select aria-label="回転軸" value="z" options={OPTIONS} onChange={() => {}} />);

    expect(trigger().dataset.value).toBe("z");
    expect(trigger().dataset.optionCount).toBe("4");
  });

  it("leaves the trigger to its screen's CSS unless the settings field look is asked for", () => {
    // Screens such as the custom command panel size a bare `.ui-select` themselves (`height: 32px`);
    // a default look would add a 34px minimum that their CSS never overrides.
    render(<Select aria-label="回転軸" value="z" options={OPTIONS} onChange={() => {}} />);
    const plainClasses = trigger().className.split(" ");

    render(<Select aria-label="回転軸" value="z" variant="field" options={OPTIONS} onChange={() => {}} />);
    const fieldClasses = trigger().className.split(" ");

    render(<Select aria-label="回転軸" value="z" variant="field" className="settings-select" options={OPTIONS} onChange={() => {}} />);
    const bothClasses = trigger().className.split(" ");

    expect(fieldClasses.filter((name) => !plainClasses.includes(name))).toHaveLength(1);
    expect(bothClasses).toEqual([...fieldClasses, "settings-select"]);
  });

  it("wraps the shown value and every option label so long text ends in an ellipsis", () => {
    // Radix drops `className` on Select.Value and Select.ItemText, so the truncating class has to
    // sit on a wrapper of our own or it never reaches the DOM.
    render(<Select aria-label="回転軸" value="z" options={OPTIONS} onChange={() => {}} />);
    const shown = trigger().firstElementChild as HTMLElement;
    expect(shown.className).not.toBe("");
    expect(shown.textContent).toBe("z軸");

    act(() => trigger().click());
    const label = Array.from(option("x").children).find((child) => child.getAttribute("aria-hidden") !== "true") as HTMLElement;
    expect(label.className).not.toBe("");
    expect(label.textContent).toBe("x軸");
  });

  it("marks its list as a floating editor layer and keeps Escape to itself", () => {
    // The canvas and the text-format popover listen for keys on window; the open list must not
    // let them see its arrow keys or Escape (ToolbarPopover and the earlier Select did the same).
    const windowKeys: string[] = [];
    const listen = (event: KeyboardEvent) => windowKeys.push(event.key);
    window.addEventListener("keydown", listen);
    try {
      render(<Select aria-label="回転軸" value="y" options={OPTIONS} onChange={() => {}} />);
      act(() => trigger().click());
      expect(listbox()!.closest("[data-toolbar-popover]")).not.toBeNull();
      press(option("y"), "Escape");
      expect(listbox()).toBeNull();
      expect(windowKeys).not.toContain("Escape");
    } finally {
      window.removeEventListener("keydown", listen);
    }
  });

  it("flattens grouped options into one sequence with group labels", () => {
    render(
      <Select
        aria-label="フォント"
        value="serif"
        options={[
          { label: "ゴシック", options: [{ value: "sans", label: "標準ゴシック" }] },
          { label: "明朝", options: [{ value: "serif", label: "標準明朝" }, { value: "mincho", label: "Hiragino Mincho" }] },
        ]}
        onChange={() => {}}
      />,
    );

    act(() => trigger().click());
    expect(options().map((element) => element.dataset.value)).toEqual(["sans", "serif", "mincho"]);
    expect(Array.from(document.querySelectorAll('[role="group"]')).map((group) => group.getAttribute("aria-labelledby"))
      .every(Boolean)).toBe(true);
    expect(option("serif").dataset.state).toBe("checked");
  });

  it("closes its menu before Escape dismisses the owning modal", () => {
    let dismissals = 0;
    render(
      <ModalFrame open ariaLabel="設定" onDismiss={() => { dismissals += 1; }}>
        <Select aria-label="回転軸" value="y" options={OPTIONS} onChange={() => {}} />
      </ModalFrame>,
    );
    const button = document.querySelector<HTMLButtonElement>(".ui-select")!;
    act(() => button.click());
    expect(listbox()).not.toBeNull();
    // モーダルの中で開いたメニューは、モーダルの背面 (フォーカスの範囲) へ出す。
    expect(listbox()!.closest("[data-modal-backdrop]")).not.toBeNull();
    press(option("y"), "Escape");
    expect(listbox()).toBeNull();
    expect(dismissals).toBe(0);
    press(button, "Escape");
    expect(dismissals).toBe(1);
  });
});
