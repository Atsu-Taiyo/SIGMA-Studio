// @vitest-environment happy-dom

import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ToolbarPopover } from "./ToolbarPopover";

/** Where a popover goes in a window of 800 × 800. It is as high as its list, or as the room it is told (`--toolbar-popover-room`). */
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

function Popover({ button, placement, clear }: { button: DOMRect; placement?: "top" | "bottom"; clear?: DOMRect }) {
  const anchor = useRef<HTMLButtonElement>(null);
  return <>
    <button type="button" ref={(el) => { anchor.current = el; if (el) el.getBoundingClientRect = () => button; }}/>
    <ToolbarPopover open anchorRef={anchor} onClose={() => {}} placement={placement} clearOf={clear && (() => clear)}>list</ToolbarPopover>
  </>;
}

/** `keyboard`: how much of the window it covers. `zoomed`: fingers have made the page larger, and less of it is seen. */
function place({ width = 200, height, keyboard, zoomed, ...props }: Parameters<typeof Popover>[0] & { width?: number; height: number; keyboard?: number; zoomed?: number }) {
  const seen = Object.assign(new EventTarget(), { scale: zoomed ?? 1, offsetTop: 0, height: (WINDOW - (keyboard ?? 0)) / (zoomed ?? 1) });
  vi.stubGlobal("visualViewport", seen);
  const room = (el: HTMLElement) => parseFloat(el.style.getPropertyValue("--toolbar-popover-room")) || Infinity;
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(width);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) { return Math.min(height, room(this)); });
  act(() => root.render(<Popover key={++opened} {...props}/>));
  // The list takes the room it was told, and is put right for that.
  act(() => { window.dispatchEvent(new Event("resize")); });
  const popover = document.querySelector<HTMLElement>("[data-toolbar-popover]")!, top = parseFloat(popover.style.top);
  return { left: parseFloat(popover.style.left), top, bottom: top + popover.offsetHeight, room: room(popover) };
}

const button = (top: number) => new DOMRect(300, top, 40, 40);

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
