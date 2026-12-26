import { keyframes, type Frame } from "@/components/StartupSplash";
import { TIP } from "./NoteMark";

/**
 * How the pen of the logo writes its Σ (`PenReveal.tsx`): the way of its tip, and the ink, whose front is at the tip all the time.
 * Places are in the units of the logo, which is 1024 wide and high. Times are in ms from when the pen comes.
 */
type Point = readonly [x: number, y: number];

/** How long the logo is seen, whole and at rest, from the end of its motion until it may go. */
export const SEEN_MS = 1000;

/** The speed of the tip (units per ms) as it comes into sight, and at a corner of the Σ. It eases into each corner and out of it: between two of them it is six times as fast. */
const [COMING, CORNER] = [2.8, .85];
/** The ways of the tip, one after the other: how long each one takes, the speed at its end, and its Bézier curves. */
const WAYS: [ms: number, speed: number, ...curves: Point[]][] = [
  // It comes down to the paper,
  [105, CORNER, [930, 150], [900, 230], [760, 340], [739, 304]],
  // writes the line above, from the right to the left,
  [185, CORNER, [739, 304], [750, 262], [768, 188], [712, 174], [640, 160], [400, 186], [310, 209], [268, 219], [236, 212], [238, 234]],
  // goes down to the middle,
  [118, CORNER, [238, 234], [241, 266], [312, 334], [392, 414], [432, 453], [500, 478], [497, 508]],
  // back to the left,
  [130, CORNER, [497, 508], [494, 532], [402, 566], [306, 661], [254, 713], [164, 798], [180, 824]],
  // and along the line below to the right.
  [172, 1.4, [180, 824], [194, 845], [330, 780], [512, 753], [620, 737], [720, 728], [790, 734]],
  // Then it takes its place in the logo.
  [150, 0, [790, 734], [850, 738], [856, 690], TIP],
];
const ways = WAYS.map(([, , ...curves]) => along(curves));
/** How far the tip has gone when it comes to the paper, to each corner of the Σ, and to its end. */
const [PAPER, LEFT, MIDDLE, HEEL, WRITTEN] = ways.map((_, i) => ways.slice(0, i + 1).reduce((sum, { length }) => sum + length, 0));

/**
 * The Σ in strokes, each from one corner to the next. Where the outline of the Σ belongs to two of them, both have it, and each one
 * ends within the other. Its ink is written while the tip goes from `from` to `to`: `toward` is where it goes, and `round` how blunt
 * its front is.
 */
const [upper, knee, heel] = ["C252 272 265 228 315 218", "C603 496 600 530 570 550", "C217 838 178 789 211 741"];
const STROKES: { from: number; to: number; toward: Point; round: number; d: string }[] = [
  { from: PAPER, to: PAPER + 140, toward: [.1, -1], round: 60,
    d: "M773 271.8 C768 245 768 215 765 187 C838 190 861 233 812 320 C794 350 777 345 779 316 C781.4 293.2 780.2 279.4 773 271.8Z" },
  { from: PAPER + 95, to: LEFT - 30, toward: [-1, .06], round: 66,
    d: `M281 309 ${upper} C480 187 623 181 765 187 C838 190 861 233 812 320 C794 350 777 345 779 316 C783 278 777 265 750 264 C656 259 505 277 389 302 C362 310 318 318 281 309Z` },
  { from: LEFT + 40, to: MIDDLE - 16, toward: [.68, .73], round: 66,
    d: `M281 309 ${upper} C344 236 376 262 389 302 C451 374 511 429 572 473 ${knee} C551 550 497 521 463 501 C418 457 340 383 281 309Z` },
  { from: MIDDLE + 36, to: HEEL - 36, toward: [-.69, .72], round: 66,
    d: `M463 501 C482 474 532 460 572 473 ${knee} C496 598 414 666 356 726 C324 758 294 793 269 822 ${heel} C270 656 372 565 463 501Z` },
  { from: HEEL + 45, to: WRITTEN, toward: [.99, -.12], round: 46,
    d: `M211 741 C250 712 310 706 356 726 C489 699 637 687 739 687 Q784 687 829 700 Q848 706 828 713 C648 729 420 776 269 822 ${heel}Z` },
];
/** Before its ink a stroke is seen from so far behind the tip that nothing of it is there, and after it from so far ahead that all is. */
const [BEHIND, AHEAD] = [-300, 120];

/** The share of a way that a hand has gone after a share `u` of its time, with the least jerk for its speeds at both ends. */
const gone = (u: number, from: number, to: number) => from * (u - 6 * u ** 3 + 8 * u ** 4 - 3 * u ** 5)
  + 10 * u ** 3 - 15 * u ** 4 + 6 * u ** 5 + to * (7 * u ** 4 - 4 * u ** 3 - 3 * u ** 5);

/** Curves which are gone along by their length. */
function along(curves: Point[]) {
  const passed: { at: Point; length: number }[] = [{ at: curves[0], length: 0 }];
  for (let i = 0; i + 3 < curves.length; i += 3) for (let k = 1; k <= 50; k++) {
    const u = k / 50, v = 1 - u, parts = [v ** 3, 3 * v * v * u, 3 * v * u * u, u ** 3], before = passed.at(-1)!;
    const [x, y] = [0, 1].map(axis => parts.reduce((sum, part, j) => sum + part * curves[i + j][axis], 0));
    passed.push({ at: [x, y], length: before.length + Math.hypot(x - before.at[0], y - before.at[1]) });
  }
  const { length } = passed.at(-1)!;
  return { length, at(share: number): Point {
    const i = Math.max(1, passed.findIndex(point => point.length >= share * length)), [a, b] = [passed[i - 1], passed[i]];
    const u = (share * length - a.length) / (b.length - a.length);
    return [a.at[0] + (b.at[0] - a.at[0]) * u, a.at[1] + (b.at[1] - a.at[1]) * u];
  } };
}

/**
 * Where the tip is 120 times a second, how far it has gone, and by how many degrees the pen leans over more than in the logo: less on
 * its way to the right.
 */
const frames: { ms: number; far: number; at: Point; lean: number }[] = [{ ms: 0, far: 0, at: WAYS[0][2], lean: 11 }];
WAYS.forEach(([time, speed], i) => {
  const way = ways[i], before = i ? WAYS[i - 1][1] : COMING, count = Math.round(time * .12), { ms, far, lean: leant } = frames.at(-1)!;
  for (let k = 1; k <= count; k++) {
    const share = gone(k / count, before * time / way.length, speed * time / way.length), at = way.at(share), last = frames.at(-1)!;
    const lean = speed ? last.lean + (7 - 3 * (at[0] - last.at[0]) / (time / count) - last.lean) * .16 : leant * (1 - gone(k / count, 0, 0));
    frames.push({ ms: ms + time * k / count, far: far + share * way.length, at, lean });
  }
});
/** When the Σ is written. */
const WRITTEN_MS = WAYS.slice(0, -1).reduce((sum, [ms]) => sum + ms, 0);
/** The yellow line comes from the left while the pen takes its place, and eases in and out as well. */
const LINE = { from: WRITTEN_MS - 10, to: WRITTEN_MS + 220, left: 150, right: 872, ease: "cubic-bezier(0.5, 0, 0.2, 1)" };
const END = LINE.to;

const percent = (units: number) => `${+(units / 10.24).toFixed(2)}%`;
const place = (x: number, y: number) => `transform: translate(${percent(x)}, ${percent(y)})`;
const polygon = (points: Point[]) => `polygon(${points.map(([x, y]) => `${percent(x)} ${percent(y)}`).join(", ")})`;
/** The front of a stroke whose tip is at 0, 0, with all that is behind it. */
const front = ([dx, dy]: Point, round: number) => polygon([-300, -130, ...Array.from({ length: 21 }, (_, i) => i * 6 - 60), 130, 300].map(side => {
  const back = side * side / round;
  return [-dx * back - dy * side, -dy * back + dx * side];
}));
/** The front of the line has the slant of its right end, as of a marker. */
const slanted = polygon([[-900, 700], [0, 700], [-80, 940], [-900, 940]]);

/**
 * The motions of all parts if the pen comes at `beginMs`. Each one begins at once and takes as long as the whole (`keyframes`), and
 * nothing but `transform` and `opacity` moves: WebKit does that by itself while the page is busy. A stroke is seen through a window with
 * the shape of its front, which goes `there` with the tip. What is in the window goes `back` by as much, so that the ink stays where it is.
 */
export function penMotion(beginMs: number) {
  const css: string[] = [], ALWAYS = -beginMs;
  const motion = (part: string, steps: Frame[]) => {
    const made = keyframes(`note-${part}-${beginMs}`, beginMs + END, ...steps.map(([look, ...at]): Frame => [look, ...at.map(ms => beginMs + ms)]));
    css.push(made.css);
    return made.animation;
  };
  const windowed = (part: string, places: [at: Point, ...ms: number[]][], ease = "") => ({
    there: motion(`${part}-there`, places.map(([[x, y], ...ms]) => [place(x, y) + ease, ...ms])),
    back: motion(`${part}-back`, places.map(([[x, y], ...ms]) => [place(-x, -y) + ease, ...ms])),
  });
  const strokes = STROKES.map(({ from, to, toward, round, d }, i) => {
    const first = frames.findIndex(({ far }) => far >= from - .01), last = frames.findLastIndex(({ far }) => far <= to + .01);
    const off = ({ at }: { at: Point }, by: number): Point => [at[0] + toward[0] * by, at[1] + toward[1] * by];
    return { d, edge: front(toward, round), ...windowed(`stroke-${i + 1}`, [
      [off(frames[first], BEHIND), ALWAYS, frames[first - 1].ms],
      ...frames.slice(first, last + 1).map(({ at, ms }): [Point, number] => [at, ms]),
      [off(frames[last], AHEAD), frames[last].ms + 60, END],
    ]) };
  });
  const line = { edge: slanted, ...windowed("line", [[[LINE.left, 0], ALWAYS, LINE.from], [[LINE.right, 0], LINE.to]], `; animation-timing-function: ${LINE.ease}`) };
  // What cannot be seen at all is not drawn by WebKit, and would be missing if the page is busy when its turn comes: hence .001.
  const pen = motion("pen", frames.map(({ ms, at: [x, y], lean }, i) => [
    `${place(x - TIP[0], y - TIP[1])} rotate(${+lean.toFixed(2)}deg)${i === 0 ? "; opacity: .001" : i === 8 ? "; opacity: 1" : ""}`,
    ...i ? [] : [ALWAYS], ms, ...i < frames.length - 1 ? [] : [END],
  ]));
  // At the end the logo itself takes the place of what is written: it is there, under it, before that goes.
  const logo = motion("logo", [["opacity: .001", ALWAYS, END - 20], ["opacity: 1", END - 10, END]]);
  const reveal = motion("reveal", [["opacity: 1", ALWAYS, END - 10], ["opacity: 0", END]]);
  return { css: css.join("\n"), strokes, line, pen, reveal, logo };
}
