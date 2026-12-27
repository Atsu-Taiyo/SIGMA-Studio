import { strokeBounds, type InkLine } from "@/features/drawing";

/*
 * Which strokes of an answer are one row of it. All of this is measured in `h`, the height of the high strokes of its
 * letters. A hand keeps no lines: rows run up or down, stand close together, and have fractions, exponents and braces in
 * them. So nothing is cut at lines across the paper: strokes hang together which stand beside each other, and those which
 * were written right after each other close by. Where that leaves a doubt, two rows are taken for one: a row torn apart
 * could not be read at all.
 */

interface Box { left: number; top: number; right: number; bottom: number }
const boxOf = (stroke: InkLine): Box => {
  const { left, top, width, height } = strokeBounds([stroke]);
  return { left, top, right: left + width, bottom: top + height };
};
const join = (a: Box, b: Box): Box => ({ left: Math.min(a.left, b.left), top: Math.min(a.top, b.top), right: Math.max(a.right, b.right), bottom: Math.max(a.bottom, b.bottom) });
const wide = (box: Box) => box.right - box.left, high = (box: Box) => box.bottom - box.top;
/** How far apart they are, below 0 where one goes over the other. */
const across = (a: Box, b: Box) => Math.max(a.left, b.left) - Math.min(a.right, b.right), down = (a: Box, b: Box) => Math.max(a.top, b.top) - Math.min(a.bottom, b.bottom);

/** The height of most high strokes, whatever dots, dashes and figures are among them. */
function letterHeight(boxes: readonly Box[]): number {
  const heights = boxes.map(high).sort((a, b) => a - b);
  return Math.max(6, heights[Math.floor(heights.length * .85)] ?? 0);
}
/** A dash and a dot are as high as the middle of a letter: there they stand in the row. */
const grown = (box: Box, least: number): Box => {
  const more = Math.max(0, least - high(box)) / 2;
  return { ...box, top: box.top - more, bottom: box.bottom + more };
};
/** A dash, or a bar, which a hand draws a little up or down. */
const isFlat = (box: Box, h: number) => high(box) < Math.max(.35 * h, .12 * wide(box)) && wide(box) > .5 * h;
/** An axis, the side of a figure, a brace around several rows. */
const isTall = (box: Box, h: number) => high(box) > 2.6 * h;

/** One is in the row of the other. */
function isBeside(a: Box, b: Box, h: number): boolean {
  const gap = across(a, b), one = grown(a, .4 * h), other = grown(b, .4 * h), shared = -down(one, other) / Math.min(high(one), high(other));
  // What is written beside a figure is not a part of it, and a brace stands right before its rows.
  return gap <= (isTall(a, h) || isTall(b, h) ? .5 : 1.6) * h && shared >= (gap <= .6 * h ? .3 : .45);
}
/** Written right after each other: an exponent, the dot of an i, the parts of a kanji, a fraction down to its bar. */
function goesOn(before: Box, after: Box, h: number): boolean {
  if (across(before, after) > .6 * h) return false;
  const bar = isFlat(before, h) || isFlat(after, h), under = isFlat(before, h) && after.top > before.top;
  // A long line can also be one under a result, and then the next row begins below it (`joinFractions`).
  return down(before, after) <= (bar && !under ? .7 : .45) * h && !(under && wide(before) > 1.2 * h && !isFlat(after, h));
}

class Groups {
  private readonly of: number[];
  constructor(private readonly boxes: readonly Box[]) { this.of = boxes.map((_, i) => i); }
  find(i: number): number { while (this.of[i] !== i) i = this.of[i] = this.of[this.of[i]]; return i; }
  join(a: number, b: number) { this.of[this.find(a)] = this.find(b); }
  /** Each group with its members, in the order in which they were written, and what it takes on the paper. */
  all(): { members: number[]; box: Box }[] {
    const groups = new Map<number, { members: number[]; box: Box }>();
    this.boxes.forEach((box, i) => {
      const group = groups.get(this.find(i));
      if (group) { group.members.push(i); group.box = join(group.box, box); } else groups.set(this.find(i), { members: [i], box });
    });
    return [...groups.values()];
  }
}

/**
 * A fraction has something over its bar and under it, and all of that is no wider than the bar. The row below a line under a
 * result is. Fractions beside each other can have their lower parts in one group.
 */
function joinFractions(groups: Groups, boxes: readonly Box[], h: number) {
  const stands = (box: Box, bar: Box, over: boolean, far: number) => {
    const middle = (box.left + box.right) / 2, gap = over ? bar.top - box.bottom : box.top - bar.bottom;
    return middle > bar.left - .3 * h && middle < bar.right + .3 * h && gap > -.3 * h && gap < far * h;
  };
  const bars = boxes.flatMap((bar, i) => isFlat(bar, h) && wide(bar) > .7 * h
    && [true, false].every(over => boxes.some((box, j) => j !== i && !isFlat(box, h) && stands(box, bar, over, .6))) ? [i] : []);
  for (const { members } of groups.all()) for (const over of [true, false]) {
    const own = members.map(j => bars.find(i => !members.includes(i) && stands(boxes[j], boxes[i], over, 2)));
    if (own.every(i => i !== undefined)) own.forEach(i => groups.join(i!, members[0]));
  }
}

/** What is too small for a row goes with what it is next to: a limit over a sum, a letter at the corner of a figure. */
function joinSmall(groups: Groups, h: number) {
  for (const { members, box } of groups.all().sort((a, b) => wide(a.box) - wide(b.box))) {
    if (wide(box) > 3 * h) break;
    let nearest: { to: number; far: number } | undefined;
    for (const other of groups.all()) {
      if (groups.find(other.members[0]) === groups.find(members[0])) continue;
      const figure = isTall(other.box, 1.6 * h) && wide(other.box) > 2 * h, far = Math.max(across(box, other.box), down(box, other.box), 0);
      if (figure ? far < 1.2 * h && high(box) < 1.6 * h : far < .5 * h && high(box) < .75 * h && across(box, other.box) < 0) {
        if (!nearest || far < nearest.far) nearest = { to: other.members[0], far };
      }
    }
    if (nearest) groups.join(members[0], nearest.to);
  }
}

/** In one row, but further apart: a condition after a result, or its number. Each of two columns keeps its own rows. */
function joinFar(groups: Groups, boxes: readonly Box[], h: number) {
  // Rows which run up or down are compared where they face each other.
  const end = (members: readonly number[], right: boolean) => {
    const edge = right ? Math.max(...members.map(i => boxes[i].right)) : Math.min(...members.map(i => boxes[i].left));
    return grown(members.map(i => boxes[i]).filter(box => right ? box.right > edge - 1.5 * h : box.left < edge + 1.5 * h).reduce(join), .8 * h);
  };
  for (const left of groups.all().sort((a, b) => a.box.left - b.box.left)) {
    const after = groups.all().filter(({ box }) => box.left >= left.box.right).sort((a, b) => a.box.left - b.box.left).find(({ members, box }) => {
      if (isTall(box, h) || isTall(left.box, h)) return false;
      const gap = across(left.box, box), from = end(left.members, true), to = end(members, false);
      return gap < 3 * h && -down(from, to) >= .6 * Math.min(high(from), high(to))
        // The hand went on to the right, which it does not do for a new row.
        || gap < 12 * h && members[0] === left.members[left.members.length - 1] + 1 && Math.abs(from.top + from.bottom - to.top - to.bottom) < 2.4 * h;
    });
    if (after) groups.join(left.members[0], after.members[0]);
  }
}

/** Those of the left column first, where there are two. */
function inOrder<T extends { box: Box }>(rows: readonly T[]): T[] {
  const byLeft = [...rows].sort((a, b) => a.box.left - b.box.left);
  for (let i = 1, right = -Infinity; i < byLeft.length; i++) {
    right = Math.max(right, byLeft[i - 1].box.right);
    if (byLeft[i].box.left > right && i > 1 && byLeft.length - i > 1) return [...inOrder(byLeft.slice(0, i)), ...inOrder(byLeft.slice(i))];
  }
  return byLeft.sort((a, b) => a.box.top + a.box.bottom - b.box.top - b.box.bottom);
}

/** The rows of some handwriting on one sheet, in the order in which they are read. The strokes come in the order in which they were written. */
export function answerRows(strokes: readonly InkLine[]): InkLine[][] {
  if (!strokes.length) return [];
  const boxes = strokes.map(boxOf), h = letterHeight(boxes), groups = new Groups(boxes);
  const byLeft = boxes.map((_, i) => i).sort((a, b) => boxes[a].left - boxes[b].left);
  byLeft.forEach((i, at) => {
    for (const j of byLeft.slice(at + 1)) {
      if (boxes[j].left > boxes[i].right + 1.6 * h) break;
      if (isBeside(boxes[i], boxes[j], h) || Math.abs(i - j) < 4 && goesOn(boxes[Math.min(i, j)], boxes[Math.max(i, j)], h)) groups.join(i, j);
    }
  });
  joinFractions(groups, boxes, h);
  joinSmall(groups, h);
  joinFar(groups, boxes, h);
  // A line drawn between two parts of an answer, and a dot where the pencil rested, are no rows.
  const rows = groups.all().filter(({ members, box }) => !(members.length === 1 && (Math.max(wide(box), high(box)) < .3 * h || Math.min(wide(box), high(box)) < .25 * h && Math.max(wide(box), high(box)) > 4 * h)));
  return inOrder(rows).map(({ members }) => members.map(i => strokes[i]));
}
