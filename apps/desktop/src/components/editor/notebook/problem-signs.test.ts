// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GRADE_MARK, openProblemMenu, pressableButtons, problemButtons, problemSign, sizeProblemButtons } from "./problem-signs";

/** What a problem shows beside its text, 794 px of paper from 20 on: the names of its parts at the left, and its button at the right. */
let canvas: HTMLElement;
const place = (element: Element, left: number, top: number, width: number, height: number) => { element.getBoundingClientRect = () => new DOMRect(left, top, width, height); };
beforeEach(() => {
  document.body.innerHTML = `<div>
    <div class="problem-area-side-note"><span id="question">問1 問題文</span></div>
    <div class="problem-area-side-note"><span id="answer">解答</span></div>
    <section data-problem-area="prompt"><p tabindex="0">次の極限を求めよ。</p><button class="problem-action-button" id="button"></button></section>
  </div>`;
  canvas = document.querySelector("div")!;
  place(document.getElementById("question")!, 24, 300, 50, 14);
  place(document.getElementById("answer")!, 34, 330, 20, 14);
  place(document.getElementById("button")!, 740, 290, 30, 24);
});
afterEach(() => { vi.restoreAllMocks(); document.body.replaceChildren(); });
const at = (x: number, y: number, byFinger = true) => problemSign(canvas, { x, y }, byFinger, pressableButtons(canvas))?.id;
const write = () => canvas.querySelector("p")!.focus();

it("is as large as a finger for a finger, and as it is drawn for the pencil and a mouse", () => {
  expect([at(50, 307), at(50, 307, false)]).toEqual(["question", "question"]);
  expect([at(50, 288), at(50, 288, false)], "above it").toEqual(["question", undefined]);
  expect(at(50, 270), "farther above it than a finger is wide").toBeUndefined();
});

it("is the nearer one where the rooms of two of them meet", () => {
  expect([at(44, 320), at(44, 324)]).toEqual(["question", "answer"]);
});

it("is also what has the answer to a problem graded, at its right, which opens no menu", () => {
  const mark = canvas.appendChild(Object.assign(document.createElement("button"), { id: "mark", className: GRADE_MARK.slice(1) }));
  place(mark, 756, 260, 42, 28);
  expect([at(770, 274), at(770, 274, false), at(770, 254), at(770, 254, false)]).toEqual(["mark", "mark", "mark", undefined]);
  expect(at(753, 274), "over the text").toBeUndefined();
  expect(openProblemMenu(mark)).toBe(false);
});

it("does not reach over the text at the left of the button, but over the edge of the paper at its right", () => {
  write();
  expect([at(738, 300), at(741, 300), at(783, 300), at(786, 300)]).toEqual([undefined, "button", "button", undefined]);
});

it("is the button only while its part is written in, and from a moment after it has come: one lies on the paper of each part", () => {
  const button = document.getElementById("button")!, seen = () => problemButtons(canvas).map(({ id }) => id);
  button.style.pointerEvents = "none";
  expect([seen(), at(750, 300)]).toEqual([[], undefined]);
  write();
  expect([seen(), at(750, 300)]).toEqual([["button"], undefined]);
  button.style.pointerEvents = "auto";
  expect(at(750, 300)).toBe("button");
});

it("tells the button how large to be as it comes, by a hand or by the caret, and again while it is seen when the zoom changes", () => {
  const { style } = document.getElementById("button")!, text = canvas.querySelector("p")!, comes = () => text.dispatchEvent(new Event("pointerover", { bubbles: true }));
  let end = sizeProblemButtons(canvas, .5);
  expect(style.scale, "not seen yet").toBe("");
  comes();
  expect(style.scale).toBe("2");
  end();
  end = sizeProblemButtons(canvas, 4);
  expect(style.scale, "not seen at the new zoom").toBe("2");
  write();
  expect(style.scale).toBe("0.25");
  end();
  end = sizeProblemButtons(canvas, 2);
  expect(style.scale, "written in while the zoom changes").toBe("0.5");
  end();
  style.scale = "";
  comes();
  expect(style.scale, "no longer").toBe("");
});

it("opens the menu of the problem below it, where the button on the PC opens it, and tells whether there was one", () => {
  const asked = vi.fn();
  canvas.addEventListener("sigma-studio:request-page-menu", event => {
    const { target, clientX, clientY } = event as MouseEvent;
    asked((target as Element).id, clientX, clientY);
    if ((target as Element).id !== "answer") event.preventDefault();
  });
  expect([openProblemMenu(document.getElementById("button")!), openProblemMenu(document.getElementById("answer")!)]).toEqual([true, false]);
  // Its right edge is that of the button. At the left of the screen it keeps a little away from the edge.
  expect(asked.mock.calls).toEqual([["button", 550, 320], ["answer", 8, 350]]);
});
