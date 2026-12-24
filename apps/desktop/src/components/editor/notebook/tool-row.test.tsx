import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { addColor, DEFAULT_INK_PREFERENCES } from "./ink-preferences";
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
const row = (hand: Hand, room: number, bar: boolean) => renderToStaticMarkup(<ToolRow hand={hand} room={room} bar={bar} preferences={preferences} change={ignore} takeHand={ignore}
  figures={{ anchor: { current: null }, open: false, toggle: ignore }} text={bar ? written : { ...written, panel: { open: ignore, view: null } }}/>);
const names = (markup: string) => Array.from(markup.matchAll(/aria-label="([^"]*)"/g), ([, name]) => name);

describe("the settings of a tool in the bar of the PC", () => {
  it.each([...WRITE_KINDS, "shape"] as const)("%s has what it has on the iPad", hand => {
    for (const room of [1000, 700, 560, 480, 360, 240]) expect(row(hand, room, true), String(room)).toBe(row(hand, room, false));
  });

  it("text has the colors of the pen, those added to it among them", () => {
    const colors = (bar: boolean) => names(row("text", 1000, bar)).filter(name => name.startsWith("色 "));
    expect(colors(true)).toEqual(names(row("ballpoint", 1000, true)).filter(name => name.startsWith("色 ")));
    expect(colors(false)).toEqual(colors(true));
    expect(colors(true)).toContain("色 #123456");
  });
});
