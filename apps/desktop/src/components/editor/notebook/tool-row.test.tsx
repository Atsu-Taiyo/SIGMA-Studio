// @vitest-environment happy-dom
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addColor, DEFAULT_INK_PREFERENCES, POINTER_MODES } from "./ink-preferences";
import { islandRoom } from "./island-room";
import { ToolRow, type NotebookText } from "./ToolRow";
import { WRITE_KINDS, type Hand } from "./tool-state";

/**
 * The pen screen of the PC has the settings of the tool in hand in its bar, and the iPad in an island over the paper.
 * With as much room they have the same kinds, widths and colors. That neither gets a row of its own is held in
 * `apps/ipad/tests/unit/same-parts.test.ts`.
 */
const ignore = () => {};
const preferences = { ...DEFAULT_INK_PREFERENCES, ...addColor(DEFAULT_INK_PREFERENCES, "pen", "#123456") };
const written = { text: { enabled: true, fontSize: 9, textColor: "#123456" }, math: ignore, ribbon: ignore } as unknown as NotebookText;
const tool = (hand: Hand, room: number, bar: boolean, more: Partial<ComponentProps<typeof ToolRow>> = {}) => <ToolRow hand={hand} room={room} bar={bar} preferences={preferences} change={ignore} takeHand={ignore}
  figures={{ anchor: { current: null }, open: false, toggle: ignore }} text={written} {...more}/>;
const row = (...of: Parameters<typeof tool>) => renderToStaticMarkup(tool(...of));
const names = (markup: string) => Array.from(markup.matchAll(/aria-label="([^"]*)"/g), ([, name]) => name);
/** The buttons, each with its name and what is said of it. */
const buttons = (markup: string) => Array.from(markup.matchAll(/<button([^>]*)>(.*?)<\/button>/g), ([, attributes, inside]) => ({
  name: /aria-label="([^"]*)"/.exec(attributes)?.[1] ?? inside.replace(/<[^>]*>/g, ""), words: inside.replace(/<[^>]*>/g, ""),
  chosen: attributes.includes('aria-pressed="true"'), off: / disabled=/.test(attributes) }));

describe("the settings of a tool in the bar of the PC", () => {
  it.each([...WRITE_KINDS, "shape"] as const)("%s has what it has on the iPad", hand => {
    for (const room of [1000, 700, 560, 480, 360, 240]) expect(row(hand, room, true), String(room)).toBe(row(hand, room, false));
  });

  it("text has the colors of the pen, those added to it among them, where the iPad has the format beside the text", () => {
    const colors = (hand: Hand) => names(row(hand, 1000, true)).filter(name => name.startsWith("色 "));
    expect(colors("text")).toEqual(colors("ballpoint"));
    expect(colors("text")).toContain("色 #123456");
    expect(names(row("text", 1000, false))).toEqual(["数式", "化学反応式", "書式・数式ツール"]);
  });
});

describe("the settings of the red pointer", () => {
  const WAYS = ["点", "消える軌跡", "残る軌跡"], CLEAR = "軌跡を消す";
  const pointer = (bar: boolean, { mode = "dot", last = false, room = 1000 }: { mode?: typeof POINTER_MODES[number]; last?: boolean; room?: number } = {}) =>
    buttons(row("pointer", room, bar, { preferences: { ...preferences, pointer: mode }, trails: { last, clear: ignore } }));

  it("has the three ways its light stays, and the one in hand is marked: with their names on the PC, and as pictures on the iPad", () => {
    POINTER_MODES.forEach((mode, i) => {
      for (const bar of [true, false]) {
        const shown = pointer(bar, { mode });
        expect(shown.map(({ name }) => name)).toEqual([...WAYS, CLEAR]);
        expect(shown.filter(({ chosen }) => chosen).map(({ name }) => name)).toEqual([WAYS[i]]);
        expect(shown.map(({ words }) => words)).toEqual(bar ? [...WAYS, CLEAR] : ["", "", "", ""]);
      }
    });
  });

  it("clears trails while some lie there, and keeps the place of that button while there are none", () => {
    for (const bar of [true, false]) for (const last of [true, false]) expect(pointer(bar, { last }).at(-1)).toMatchObject({ name: CLEAR, off: !last });
  });

  it("folds the three ways into the one in hand in the narrowest window only", () => {
    for (const window of [1194, 834, 507, 375, 320]) {
      const { room } = islandRoom(window - 116), shown = pointer(false, { mode: "fading", room }).map(({ name }) => name);
      expect(shown, String(window)).toEqual(window === 320 ? ["ポインタの種類 消える軌跡", CLEAR] : [...WAYS, CLEAR]);
    }
  });
});

/** The panels at the right, which are open in many windows of the PC, take their room from the bar. */
describe("the names of the ways in the bar of the PC", () => {
  /** As wide as `notebook.css` makes them, a name with 13 for each letter. */
  const wide = (el: Element): number => el.matches("i") ? 9 : !el.matches("button") ? Array.from(el.children, wide).reduce((sum, each) => sum + each, 0)
    : el.matches("[data-icon-only=true]") ? 44 : 50 + 13 * el.textContent.length;
  const pictures = { eraser: 458, lasso: 88, pointer: 185 }, least = { eraser: 97, lasso: 88, pointer: 97 };
  let root: Root;
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) { return wide(this); });
    root = createRoot(document.body.appendChild(document.createElement("div")));
  });
  afterEach(() => {
    act(() => root.unmount());
    document.body.replaceChildren();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.each(["eraser", "lasso", "pointer"] as const)("%s has them while the row has room for them, and never reaches over it", hand => {
    const eraser = { anchor: { current: null }, open: false, toggle: ignore, show: ignore };
    const at = (room: number) => {
      act(() => root.render(tool(hand, room, true, { eraser, trails: { last: true, clear: ignore } })));
      const own = document.querySelector(".notebook-row")!;
      return { width: wide(own), named: own.querySelectorAll(".notebook-kind").length, names: names(own.outerHTML) };
    };
    const { width: full, named } = at(1000);
    expect(named).toBe(hand === "pointer" ? 4 : 2);
    // Narrower and narrower, and back again.
    const rooms = Array.from({ length: 1000 - least[hand] + 1 }, (_, i) => 1000 - i);
    for (const room of [...rooms, ...rooms.toReversed()]) {
      const seen = at(room);
      expect(seen.width, String(room)).toBeLessThanOrEqual(room);
      expect(seen.named, String(room)).toBe(room >= full ? named : 0);
      if (room < full && room >= pictures[hand]) expect(seen.width, String(room)).toBe(pictures[hand]);
    }
    // Where not even all pictures have room, it has what an island has.
    const { names: narrow } = at(least[hand]);
    expect(narrow).toEqual(names(row(hand, least[hand], false, { eraser, trails: { last: true, clear: ignore } })));
  });
});
