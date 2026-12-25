// @vitest-environment happy-dom

import { act, useRef, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ToolbarPopover } from "./ToolbarPopover";

/**
 * Where a popover goes in a window of 800 × 800. It is as high as its list, or as the room it is told (`--toolbar-popover-room`), and
 * beside its button no wider than it is told there (`--toolbar-popover-across`).
 */
const WINDOW = 800;
let root: Root, opened = 0;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal("innerWidth", WINDOW);
  vi.stubGlobal("innerHeight", WINDOW);
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(() => {
  act(() => root.unmount());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

function Popover({ button, placement, within, clear }: Pick<ComponentProps<typeof ToolbarPopover>, "placement"> & {
  button: DOMRect; within?: { left: number; top: number; right: number; bottom: number }; clear?: DOMRect;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  return <>
    <button type="button" ref={(el) => { anchor.current = el; if (el) el.getBoundingClientRect = () => button; }}/>
    <ToolbarPopover open anchorRef={anchor} onClose={() => {}} placement={placement} within={() => within} clearOf={clear && (() => clear)}>list</ToolbarPopover>
  </>;
}

/** `keyboard`: how much of the window it covers. `zoomed`: fingers have made the page larger, and less of it is seen. */
function place({ width = 200, height, keyboard, zoomed, ...props }: Parameters<typeof Popover>[0] & { width?: number; height: number; keyboard?: number; zoomed?: number }) {
  const seen = Object.assign(new EventTarget(), { scale: zoomed ?? 1, offsetTop: 0, height: (WINDOW - (keyboard ?? 0)) / (zoomed ?? 1) });
  vi.stubGlobal("visualViewport", seen);
  const told = (el: HTMLElement, what: "room" | "across") => parseFloat(el.style.getPropertyValue(`--toolbar-popover-${what}`)) || Infinity, room = (el: HTMLElement) => told(el, "room");
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) { return Math.min(width, told(this, "across")); });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) { return Math.min(height, room(this)); });
  act(() => root.render(<Popover key={++opened} {...props}/>));
  // The list takes the room it was told, and is put right for that.
  act(() => { window.dispatchEvent(new Event("resize")); });
  const popover = document.querySelector<HTMLElement>("[data-toolbar-popover]")!, top = parseFloat(popover.style.top), left = parseFloat(popover.style.left);
  return { left, top, right: left + popover.offsetWidth, bottom: top + popover.offsetHeight, room: room(popover) };
}

const button = (top: number, left = 300) => new DOMRect(left, top, 40, 40);

describe("a popover of a toolbar", () => {
  it("opens on its side of the button, and on the other one where there is no room", () => {
    expect(place({ button: button(100), height: 300 })).toMatchObject({ left: 300, top: 147 });
    expect(place({ button: button(600), height: 300 })).toMatchObject({ bottom: 593 });
    expect(place({ button: button(600), height: 300, placement: "top" })).toMatchObject({ bottom: 593 });
    expect(place({ button: button(100), height: 300, placement: "top" })).toMatchObject({ top: 147 });
  });

  it("tells a long list how high it may be, on the side with more room", () => {
    expect(place({ button: button(100), height: 5000 })).toMatchObject({ top: 147, bottom: 792, room: 645 });
    expect(place({ button: button(600), height: 5000 })).toMatchObject({ top: 8, bottom: 593, room: 585 });
  });

  it("opens beside its button, and on the other side of it where there is no room", () => {
    expect(place({ button: button(100), height: 300, placement: "right" })).toMatchObject({ left: 347, top: 100 });
    expect(place({ button: button(100), height: 300, placement: "left" })).toMatchObject({ right: 293, top: 100 });
    expect(place({ button: button(100, 740), height: 300, placement: "right" })).toMatchObject({ right: 733, top: 100 });
    expect(place({ button: button(100, 20), height: 300, placement: "left" })).toMatchObject({ left: 67, top: 100 });
  });

  it("has the height of the window beside its button, and gets narrower there rather than to lie over it", () => {
    expect(place({ button: button(600), height: 300, placement: "right" })).toMatchObject({ top: 492, bottom: 792 });
    expect(place({ button: button(600), height: 5000, placement: "right" })).toMatchObject({ top: 8, bottom: 792 });
    expect(place({ button: button(100), width: 700, height: 300, placement: "right" })).toMatchObject({ left: 347, right: 792 });
    // Where too little would be left of it, it keeps its width.
    expect(place({ button: new DOMRect(200, 100, 400, 40), width: 500, height: 300, placement: "right" })).toMatchObject({ left: 8, right: 508 });
  });

  it("stays in the part of the window it is given, on every side", () => {
    const within = { left: 100, top: 92, right: 700, bottom: 600 };
    expect(place({ button: button(100, 90), height: 5000, within })).toMatchObject({ left: 108, top: 147, bottom: 592 });
    expect(place({ button: button(500, 660), height: 5000, placement: "top", within })).toMatchObject({ right: 692, top: 100, bottom: 493 });
    expect(place({ button: button(540), height: 300, placement: "right", within })).toMatchObject({ left: 347, bottom: 592 });
    expect(place({ button: button(540), height: 5000, placement: "right", within })).toMatchObject({ top: 100, bottom: 592 });
    expect(place({ button: button(100, 560), height: 300, placement: "right", within })).toMatchObject({ right: 553 });
    // A keyboard on the screen covers more of it.
    expect(place({ button: button(100), height: 5000, within, keyboard: 300 })).toMatchObject({ top: 147, bottom: 492 });
  });

  it("stays above a keyboard on the screen", () => {
    expect(place({ button: button(100), height: 5000, keyboard: 300 })).toMatchObject({ top: 147, bottom: 492, room: 345 });
    // Under this button there would be room without the keyboard.
    expect(place({ button: button(300), height: 200 })).toMatchObject({ top: 347 });
    expect(place({ button: button(300), height: 200, keyboard: 300 })).toMatchObject({ bottom: 293 });
    // A page which was made larger has no keyboard over it.
    expect(place({ button: button(300), height: 200, zoomed: 2 })).toMatchObject({ top: 347 });
  });

  describe("with something to keep in sight", () => {
    it("goes beside it where there is room", () => {
      const figure = new DOMRect(280, 160, 200, 200);
      expect(place({ button: button(100), height: 300, clear: figure })).toMatchObject({ left: 487, top: 147 });
    });
    it("stays at its button where it does not cover it", () => {
      const figure = new DOMRect(280, 160, 200, 200);
      expect(place({ button: button(400), height: 300, clear: figure })).toMatchObject({ left: 300, top: 447 });
    });
    // The island for the letters lies above the line which is written, which goes over the whole width.
    const line = new DOMRect(40, 152, 720, 24);
    it("goes beyond a line which leaves no room beside it", () => {
      expect(place({ button: button(100), height: 300, placement: "top", clear: line })).toMatchObject({ left: 300, top: 183, bottom: 483 });
      // The same from below: the island lies under the line.
      const above = new DOMRect(40, 564, 720, 24);
      expect(place({ button: button(600), height: 300, clear: above })).toMatchObject({ bottom: 557 });
    });
    it("lets a long list scroll rather than to lie over that line", () => {
      expect(place({ button: button(100), height: 5000, placement: "top", clear: line })).toMatchObject({ top: 183, bottom: 792, room: 609 });
      expect(place({ button: button(100), height: 5000, placement: "top", clear: line, keyboard: 300 })).toMatchObject({ top: 183, bottom: 492, room: 309 });
      // On its own side, where that has more room.
      const low = new DOMRect(40, 652, 720, 24);
      expect(place({ button: button(600), height: 5000, placement: "top", clear: low })).toMatchObject({ top: 8, bottom: 593, room: 585 });
    });
    it("does not leave its button for something which lies farther away, or where hardly anything of a list would be seen", () => {
      const far = new DOMRect(40, 280, 720, 24);
      expect(place({ button: button(100), height: 300, placement: "top", clear: far })).toMatchObject({ top: 147 });
      // Neither above (85) nor beyond the line (109) is there enough of it.
      expect(place({ button: button(100), height: 5000, placement: "top", clear: line, keyboard: 500 })).toMatchObject({ room: 145 });
    });
  });
});
