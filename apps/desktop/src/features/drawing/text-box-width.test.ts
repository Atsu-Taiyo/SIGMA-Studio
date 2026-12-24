import { describe, expect, it } from "vitest";

import type { OverlayTextShape } from "@/features/document";

import { DEFAULT_TEXT_SHAPE_WIDTH } from "./text-shape-font";
import { createTextBoxFollower, START_TEXT_BOX_WIDTH, textBoxSpan, type TextBoxPaper } from "./text-box-width";

const paper: TextBoxPaper = { page: { x: 0, w: 794 }, margins: { x: 76, w: 642 } };

function textBox(w: number, { x = 100, rotation, ...props }: { x?: number; rotation?: number } & Partial<OverlayTextShape["props"]> = {}): OverlayTextShape {
  return { id: "text", type: "text", x, y: 40, ...(rotation ? { rotation } : {}), props: { w, h: 16, blocks: [], color: "black", size: "m", ...props } };
}

/** A box in which somebody writes: `text` is how wide its text is drawn. */
function writing(w: number, text: number, options: Parameters<typeof textBox>[1] & { on?: TextBoxPaper } = {}) {
  const { on, ...rest } = options;
  const follower = createTextBoxFollower();
  let box = textBox(w, rest);
  follower.saw(text);
  const resized = (width?: number) => {
    if (width !== undefined) box = { ...box, props: { ...box.props, w: width } };
    return box.props.w;
  };
  return {
    /** The writer makes the text this wide. */
    write: (next: number, shown?: boolean) => resized(follower.follow(textBoxSpan(box, on)!, () => next, { shown })),
    /** The text gets this wide by an undo or by somebody else, who may change the box as well. */
    saw: (next: number, width?: number) => { follower.saw(next); return resized(width); },
    resize: resized,
    follower,
  };
}

describe("a text box which is as wide as its text", () => {
  it("gets wider and narrower with it", () => {
    const { write } = writing(162, 160);
    expect(write(168)).toBe(170);
    expect(write(176.2)).toBe(179);
    expect(write(96)).toBe(98);
  });

  it("stays as wide as a new box for its first letters, and when they are gone", () => {
    const { write } = writing(START_TEXT_BOX_WIDTH, 0);
    expect(START_TEXT_BOX_WIDTH).toBe(32);
    expect(write(8)).toBe(32);
    expect(write(48)).toBe(50);
    expect(write(0)).toBe(32);
  });

  it("is found by another browser, which draws the text up to a pixel wider or narrower", () => {
    expect(writing(162, 161).write(169)).toBe(171);
    expect(writing(162, 159).write(167)).toBe(169);
  });

  it("keeps its width when a change leaves the text as wide as it was", () => {
    // Also the one from the other browser: another colour does not correct it.
    expect(writing(162, 159).write(159)).toBe(162);
  });

  it("goes on following after an undo, which gives it back its width", () => {
    const { write, saw } = writing(162, 160);
    write(168);
    write(176);
    saw(168, 170);
    expect(write(180)).toBe(182);
  });

  it("follows the next letter after somebody else changed the text", () => {
    const { write, saw } = writing(162, 160);
    write(168);
    expect(saw(240)).toBe(170);
    expect(write(248)).toBe(250);
  });
});

describe("a text box with a width of its own", () => {
  it("keeps it, however the text changes", () => {
    const { write } = writing(DEFAULT_TEXT_SHAPE_WIDTH, 0);
    for (const text of [16, 176, 192, 176, 0]) expect(write(text)).toBe(DEFAULT_TEXT_SHAPE_WIDTH);
  });

  it("does not follow once its text happens to fill it", () => {
    const { write } = writing(DEFAULT_TEXT_SHAPE_WIDTH, 100);
    expect(write(190)).toBe(DEFAULT_TEXT_SHAPE_WIDTH);
    expect(write(198)).toBe(DEFAULT_TEXT_SHAPE_WIDTH);
  });

  it("is asked for the width of its text only once", () => {
    const { follower } = writing(DEFAULT_TEXT_SHAPE_WIDTH, 100);
    let asked = 0;
    const textWidth = () => { asked += 1; return 200; };
    for (let i = 0; i < 3; i += 1) follower.follow({ w: DEFAULT_TEXT_SHAPE_WIDTH, room: Infinity }, textWidth);
    expect(asked).toBe(1);
  });

  it("gets one when somebody makes a box wider or narrower which followed until then", () => {
    const { write, resize } = writing(162, 160);
    write(168);
    resize(300);
    expect(write(176)).toBe(300);
    // And the other way round: it was made as wide as its text, which the writer has made longer meanwhile.
    resize(178);
    expect(write(176)).toBe(178);
    expect(write(184)).toBe(186);
  });
});

describe("the end of the paper", () => {
  it("stops a box at the margin, where the text goes on in a new line, and lets it come back", () => {
    const { write } = writing(602, 600, { on: paper });
    expect(write(640)).toBe(paper.margins.x + paper.margins.w - 100);
    expect(write(700)).toBe(618);
    expect(write(610)).toBe(612);
  });

  it("lets a box which lies over the margin go on to the edge of the paper", () => {
    expect(textBoxSpan(textBox(100, { x: 640 }), paper)).toEqual({ w: 100, room: 794 - 16 - 640 });
    // One which lies even farther out stays as it is.
    expect(textBoxSpan(textBox(200, { x: 640 }), paper)).toEqual({ w: 200, room: 200 });
  });

  it("is found from where the canvas begins, as in a header, which begins at the margin", () => {
    expect(textBoxSpan(textBox(100, { x: 24 }), { page: { x: -76, w: 794 }, margins: { x: 0, w: 642 } })?.room).toBe(618);
  });

  it("is not there on a board, nor to the right of a turned box", () => {
    expect(textBoxSpan(textBox(100))?.room).toBe(Infinity);
    expect(textBoxSpan(textBox(100, { rotation: 1.5 }), paper)?.room).toBe(Infinity);
  });
});

describe("a formula which is being written", () => {
  it("makes the box as wide as it needs meanwhile, and gives the width back when nothing comes of it", () => {
    const { write } = writing(162, 159);
    expect(write(180, true)).toBe(182);
    expect(write(200, true)).toBe(202);
    expect(write(159, true)).toBe(162);
  });

  it("goes on from the width in the note when the canvas is drawn anew from it", () => {
    const { write, resize } = writing(162, 160);
    write(180, true);
    resize(162);
    expect(write(190, true)).toBe(192);
    expect(write(190)).toBe(192);
    expect(write(198)).toBe(200);
  });

  it("knows the box again when it is drawn as it was a moment ago, behind a quick writer", () => {
    const { write, resize } = writing(162, 160);
    write(180, true);
    write(200, true);
    resize(182);
    expect(write(200, true)).toBe(202);
    resize(182);
    expect(write(200)).toBe(202);
    expect(write(208)).toBe(210);
  });
});

it("leaves alone what is no plain text box", () => {
  expect(textBoxSpan(textBox(100, { textWrap: "none" }))).toBeUndefined();
  expect(textBoxSpan(textBox(100, { textScaleX: 0.8 }))).toBeUndefined();
  expect(textBoxSpan(undefined)).toBeUndefined();
  expect(textBoxSpan({ ...textBox(100), type: "callout" } as never)).toBeUndefined();
});
