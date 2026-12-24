// @vitest-environment happy-dom
import { act, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LETTERS, lettersAtOnce } from "../../../../tests/helpers/letters-at-once";
import type { TextFormat } from "./text-format";
import { useWrittenFormat, useWrittenPlace } from "./written-text";

const toolbar = { text: { textAlign: "justify" } } as unknown as TextFormat;
const drawn = vi.fn();
let canvas: HTMLElement, root: Root, width: number, write: (letter: number) => void;
const told = () => document.querySelector("output")!.textContent;
/** What lies beside the text is drawn with each letter, as all of the editor is. */
function Beside({ place }: { place?: boolean }) {
  const [letter, setLetter] = useState(0);
  useEffect(() => { write = setLetter; }, []);
  return place ? <Place letter={letter}/> : <Format letter={letter}/>;
}
function Place({ letter }: { letter: number }) {
  drawn(letter);
  return <output>{useWrittenPlace(canvas)}</output>;
}
function Format({ letter }: { letter: number }) {
  const { format, body } = useWrittenFormat({ canvas, toolbar });
  drawn(letter);
  return <output>{format.text.textAlign + (body ? " body" : "")}</output>;
}
const show = (place?: boolean) => act(() => root.render(<Beside place={place}/>));
/** The box is as wide as what is written in it. */
const type = (letter: number) => { width = letter * 16; write(letter); };

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  document.body.innerHTML = `<div><p id="body" contenteditable="true" tabindex="0">本文</p>
    <section data-overlay-shape-id="box"><p id="box" contenteditable="true" tabindex="0" style="text-align: center">箱</p></section></div><main></main>`;
  canvas = document.querySelector("div")!;
  width = 16;
  document.querySelector("section")!.getBoundingClientRect = () => new DOMRect(10, 20, width, 30);
  root = createRoot(document.querySelector("main")!);
  drawn.mockClear();
});
afterEach(() => { act(() => root.unmount()); document.body.replaceChildren(); });
const caretIn = (id: string) => {
  const text = document.getElementById(id)!;
  text.focus();
  window.getSelection()!.collapse(text.firstChild, 1);
};

it("draws the format of the text once with each letter, however fast they come, in a box which grows with them", () => {
  caretIn("box");
  show();
  drawn.mockClear();
  lettersAtOnce(type);
  expect(drawn).toHaveBeenCalledTimes(LETTERS);
  expect(told()).toBe("center");
});

it("tells where the text is before the screen is drawn, however fast the letters come", () => {
  caretIn("box");
  show(true);
  const seen: (string | null)[] = [];
  lettersAtOnce(letter => { seen.push(told()); type(letter); });
  expect([...seen.slice(1), told()]).toEqual(Array.from({ length: LETTERS }, (_, n) => `10,20,${(n + 1) * 16},30`));
});

it("knows the side of the lines of a box, and follows the caret into the body, where the toolbar knows it", () => {
  caretIn("box");
  show();
  expect(told()).toBe("center");
  act(() => { caretIn("body"); document.dispatchEvent(new Event("selectionchange")); });
  expect(told()).toBe("justify body");
  // A field beside the text is written in: the text is as it was.
  act(() => { (document.activeElement as HTMLElement).blur(); document.dispatchEvent(new Event("selectionchange")); });
  expect(told()).toBe("justify body");
});
