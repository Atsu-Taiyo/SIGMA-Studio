// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ColorPalette } from "./ColorPalette";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.localStorage.clear();
  window.localStorage.setItem("sigma-studio:ui-locale", "ja");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

/** パレットを開き直す。文字・線・塗りのどのパレットも、この部品を新しく出す。 */
async function open(value: string | null = null) {
  const onChange = vi.fn();
  await act(async () => root.render(<ColorPalette key={Math.random()} value={value} onChange={onChange} />));
  return onChange;
}
const row = (name: string) => Array.from(container.querySelectorAll('[role="listbox"]')).find((list) => list.getAttribute("aria-label") === name) ?? null;
const swatches = (name: string) => Array.from(row(name)?.querySelectorAll<HTMLElement>('[role="option"]') ?? []);
const recent = () => swatches("最近使った色").map((swatch) => swatch.title);
const choose = (name: string, color: string) => act(async () => swatches(name).find((swatch) => swatch.title === color)!.click());

describe("ColorPalette の「最近使った色」", () => {
  it("まだ何も選んでいなければ出ない", async () => {
    await open("#ff0000");
    expect(row("最近使った色")).toBeNull();
  });

  it("選んだ色が、次に開いたパレットに新しい順で出る。開いている間は並びを変えない", async () => {
    const onChange = await open();
    await choose("標準カラー", "#ffc400");
    await choose("標準カラー", "#ec7a7a");
    expect(onChange.mock.calls).toEqual([["#ffc400"], ["#ec7a7a"]]);
    expect(recent()).toEqual([]);

    await open("#ec7a7a");
    expect(recent()).toEqual(["#ec7a7a", "#ffc400"]);
    expect(swatches("最近使った色").map((swatch) => swatch.getAttribute("aria-selected"))).toEqual(["true", "false"]);

    await choose("最近使った色", "#ffc400");
    expect(recent()).toEqual(["#ec7a7a", "#ffc400"]);
    await open();
    expect(recent()).toEqual(["#ffc400", "#ec7a7a"]);
  });

  it("上の段と「カスタム」にいつもある色は、繰り返さない", async () => {
    window.localStorage.setItem("sigma-studio:color-palette.custom", JSON.stringify(["#33cc66"]));
    await open();
    await act(async () => swatches("シンプル（明）")[3].click());
    await choose("カスタム", "#33cc66");
    await choose("標準カラー", "#ffc400");
    await open();
    expect(recent()).toEqual(["#ffc400"]);
  });
});
