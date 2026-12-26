// @vitest-environment happy-dom

import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setAppLocale } from "@/lib/i18n/react";
import { NO_WORDS, SearchPanel, type Found, type Replace } from "./SearchPanel";

let container: HTMLDivElement, root: Root;
const found = { matches: 4, next: vi.fn(), previous: vi.fn() }, replace = { can: true, begin: vi.fn(), one: vi.fn(), all: vi.fn() };

/** The panel with the words its callers keep. */
function Panel({ can = true, ...more }: Partial<Found> & Partial<Pick<Replace, "can">>) {
  const [words, setWords] = useState({ ...NO_WORDS, query: "関数" });
  return <SearchPanel words={words} change={(some) => setWords((now) => ({ ...now, ...some }))} found={{ ...found, ...more }} replace={{ ...replace, can }} />;
}
const show = (panel: React.ReactNode) => act(async () => root.render(panel));
const button = (name: string) => Array.from(container.querySelectorAll("button")).find((el) => (el.getAttribute("aria-label") ?? el.textContent) === name)!;
const field = (name: string) => container.querySelector<HTMLInputElement>(`input[aria-label="${name}"]`)!;
const press = (el: HTMLElement) => act(async () => el.click());
const enter = (el: HTMLElement, more: KeyboardEventInit = {}) => act(async () => el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, ...more })));
const count = () => container.querySelector('[role="status"]')!.textContent;

beforeEach(() => {
  setAppLocale("ja");
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.clearAllMocks();
});

describe("SearchPanel", () => {
  it("goes on with Enter and back with Shift, but not with the Enter which ends a conversion", async () => {
    await show(<Panel />);
    // Safari sends it when the conversion is over, with the code of a key which the input method took.
    for (const taken of [{ isComposing: true }, { keyCode: 229 }]) await enter(field("検索"), taken);
    expect(found.next).not.toHaveBeenCalled();
    await enter(field("検索"));
    expect([found.next.mock.calls.length, found.previous.mock.calls.length]).toEqual([1, 0]);
    await enter(field("検索"), { shiftKey: true });
    expect([found.next.mock.calls.length, found.previous.mock.calls.length]).toEqual([1, 1]);
  });

  it("says how many there are, and which one is shown when that is known", async () => {
    await show(<Panel />);
    expect(count()).toBe("4 件");
    await show(<Panel at={1} />);
    expect(count()).toBe("1 / 4 件");
    await press(button("検索をクリア"));
    await show(<Panel matches={0} />);
    expect(count()).toBe("");
  });

  it("says that it is still searching, and what it has found so far", async () => {
    await show(<Panel matches={0} searching />);
    expect(count()).toBe("検索中…");
    await show(<Panel searching />);
    expect([count(), container.querySelector('[role="status"] .ui-shimmer-text')?.textContent]).toEqual(["4 件", "4 件"]);
    await press(button("検索をクリア"));
    expect(count()).toBe("");
  });

  it("has no way on when nothing is found", async () => {
    await show(<Panel matches={0} />);
    expect(count()).toBe("0 件");
    expect([button("前を検索").disabled, button("次を検索").disabled]).toEqual([true, true]);
    await enter(field("検索"));
    expect(found.next).not.toHaveBeenCalled();
  });

  it("opens the other words below with the focus in them, and replaces one with Enter", async () => {
    await show(<Panel />);
    await press(button("置換を開く"));
    expect(document.activeElement).toBe(field("置換"));
    expect(replace.begin).toHaveBeenCalled();
    await enter(field("置換"), { keyCode: 229 });
    expect(replace.one).not.toHaveBeenCalled();
    await enter(field("置換"));
    await press(button("すべて置換"));
    expect([replace.one.mock.calls.length, replace.all.mock.calls.length]).toEqual([1, 1]);
    await press(button("置換を閉じる"));
    expect(field("置換")).toBeNull();
  });

  it("says why nothing of what is found can be replaced", async () => {
    await show(<Panel can={false} />);
    await press(button("置換を開く"));
    expect([button("置換").disabled, button("すべて置換").disabled]).toEqual([true, true]);
    expect(container.textContent).toContain("数式の中、手書き、ロックしたテキストボックスの文字は置き換えられません");
    await enter(field("置換"));
    expect(replace.one).not.toHaveBeenCalled();
  });
});
