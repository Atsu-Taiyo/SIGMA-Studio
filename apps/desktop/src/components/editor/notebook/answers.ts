import type { ProblemNode, SigmaBlock } from "@/features/document";
import { lineTop, pageIndexForY, type InkLine, type MeasuredBlock } from "@/features/drawing";
import { answerRows } from "./answer-rows";
import { joinAreas, shapesArea, type Area } from "./figures";

/** What the rows of an answer are compared with: the text and the figures, where they lie on the paper now. */
export interface PrintedPaper {
  content: readonly SigmaBlock[];
  blocks: readonly MeasuredBlock[];
  figures: readonly Area[];
  /** From the top of a page to the top of the next one. */
  stride: number;
}

export interface AnswerRow {
  strokes: readonly InkLine[];
  /** The problem it is an answer to. Left out where that is not clear from where it stands. */
  problem?: string;
  /** The block of text it stands below. */
  below?: string;
  /** It lies over what is printed there, as a mark in the text of the problem does. */
  over: boolean;
}

/** All problems of a note, in its order. */
export function problemsIn(content: readonly SigmaBlock[]): ProblemNode[] {
  const problems: ProblemNode[] = [];
  const visit = (value: unknown) => {
    if (!value || typeof value !== "object") return;
    if ((value as { type?: unknown }).type === "problem") problems.push(value as ProblemNode);
    Object.values(value).forEach(visit);
  };
  visit(content);
  return problems;
}

/** A problem which one answers by itself, and the whole one of which it is a part. */
export interface AskedProblem { node: ProblemNode; within?: ProblemNode }

/** The problems one answers, in the order of the note. One made of others is not among them: each of those is. What stands in a solution or in a comment is a part of that. */
export function askedProblems(content: readonly SigmaBlock[]): AskedProblem[] {
  const asked: AskedProblem[] = [];
  const visit = (value: unknown, within?: ProblemNode) => {
    if (!value || typeof value !== "object") return;
    if ((value as { type?: unknown }).type !== "problem") { Object.values(value).forEach(child => visit(child, within)); return; }
    const node = value as ProblemNode, before = asked.length;
    visit([node.lead, node.prompt], within ?? node);
    if (asked.length === before) asked.push({ node, ...(within && { within }) });
  };
  visit(content);
  return asked;
}

/** Some words or a formula stand in it. What is only room to write in has none. */
export function saysSomething(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const { type, text, tex, title } = value as { type?: unknown; text?: unknown; tex?: unknown; title?: unknown };
  const own = type === "text" ? text : type === "section" ? title : tex;
  return typeof own === "string" ? !!own.trim() : Object.values(value).some(saysSomething);
}

/** A line of text of the note, or the place of the number of a problem. */
interface Line { block: string; problem?: string; page: number; left: number; right: number; top: number }
const NUMBER_PX = 40;

/** The lines in the order of the note, what is printed of them, and in which problem each block stands. Room which was left to write in is none of the lines: what is written there belongs to the text above it. */
function linesOf({ content, blocks, stride }: PrintedPaper) {
  const measured = new Map(blocks.filter(block => !block.undrawn && !block.derived).map(block => [block.id, block])), lines: Line[] = [], printed: Area[] = [], problems = new Map<string, string>();
  const add = ({ id, left = 0, width = 0 }: MeasuredBlock, problem: string | undefined, top: number) =>
    lines.push({ block: id, problem, page: pageIndexForY(top, stride).pageIndex, left, right: left + width, top });
  /** Gives back whether something in it was measured: then its own place says nothing more. */
  const visit = (value: unknown, problem?: string): boolean => {
    if (!value || typeof value !== "object") return false;
    const { id, type } = value as { id?: unknown; type?: unknown }, block = typeof id === "string" ? measured.get(id) : undefined, own = type === "problem" ? id as string : problem;
    if (own && typeof id === "string") problems.set(id, own);
    if (block && type === "problem") {
      // The first of its parts has the id of the problem, and the number stands at the head of it.
      add(block, block.id, block.top);
      printed.push({ left: block.left ?? 0, top: block.top, width: NUMBER_PX, height: Math.min(block.height ?? NUMBER_PX, NUMBER_PX) });
    }
    const inner = Object.values(value).map(child => visit(child, own)).some(Boolean);
    if (block && type !== "problem" && saysSomething(value)) for (const line of block.lines?.length ? block.lines : [{ ...block, height: block.height ?? 0, drawn: undefined }]) {
      const top = lineTop({ ...line, index: 0 });
      printed.push({ left: (line.left ?? block.left ?? 0) + (line.drawn?.dx ?? 0), top, width: line.width ?? 0, height: line.height });
      if (!inner) add(block, problem, top);
    }
    return inner || !!block;
  };
  visit(content);
  return { lines, printed, problems };
}

/** Between columns which stand side by side: where the room between them is, and how far down the page. */
function gutters(blocks: readonly MeasuredBlock[]) {
  const boxes = blocks.flatMap(({ top, left = 0, width = 0, height = 0 }) => width && height ? [{ top, left, right: left + width, bottom: top + height }] : []);
  const found: { x: number; top: number; bottom: number }[] = [];
  for (const a of boxes) for (const b of boxes) {
    if (a.right > b.left + 1 || a.bottom <= b.top || b.bottom <= a.top) continue;
    const x = (a.right + b.left) / 2, top = Math.min(a.top, b.top);
    if (found.some(one => Math.abs(one.x - x) < 8 && top >= one.top && top < one.bottom)) continue;
    // Down to what goes across both of them again.
    found.push({ x, top, bottom: Math.min(Infinity, ...boxes.filter(box => box.left < x - 1 && box.right > x + 1 && box.top > top).map(box => box.top)) });
  }
  return found;
}

function grouped<T>(all: readonly T[], by: (one: T) => number): [number, T[]][] {
  const groups = new Map<number, T[]>();
  for (const one of all) { const some = groups.get(by(one)); if (some) some.push(one); else groups.set(by(one), [one]); }
  return [...groups].sort(([a], [b]) => a - b);
}
const middleOf = (strokes: readonly InkLine[]) => {
  const { left, top, width, height } = shapesArea(strokes)!;
  return { x: left + width / 2, y: top + height / 2, bottom: top + height };
};
/** Writing which goes out over the edge of its column still stands in it. */
const ASIDE_PX = 16;
/** The text to which something on its page belongs: what is above it in its column. A second column which begins with room to write in goes on with the last of the first one. */
function textAbove(here: readonly Line[], { x, y }: { x: number; y: number }): Line | undefined {
  const above = here.filter(line => line.top <= y), beside = above.filter(({ left, right }) => x > left - ASIDE_PX && x < right + ASIDE_PX);
  return beside.length ? beside.reduce((low, next) => next.top >= low.top ? next : low) : above[above.length - 1];
}

/**
 * The rows of some handwriting, page after page, and to which problem each is an answer. One writes below what one answers, or
 * beside it: a row belongs to the text which is above it in its column, across all the room which was left for it.
 */
export function rowsOnPaper(strokes: readonly InkLine[], paper: PrintedPaper): AnswerRow[] {
  const { stride } = paper, pageOf = (y: number) => pageIndexForY(y, stride).pageIndex, { lines, printed } = linesOf(paper), rows: AnswerRow[] = [];
  const middles = new Map(strokes.map(stroke => [stroke, middleOf([stroke])]));
  // A picture as large as the paper is what one writes on.
  const areas = [...printed, ...paper.figures.filter(({ height }) => height < stride / 2)];
  const isOver = ({ x, y }: { x: number; y: number }) => areas.some(({ left, top, width, height }) => x > left && x < left + width && y > top && y < top + height);
  /** With what an answer goes on which stands on a page without any text. Where other problems stand before it, too, only one which has filled the page before does. */
  const goesOn = (page: number): { line: Line; alone: boolean } | undefined => {
    if (page < 1) return;
    const own = lines.filter(line => line.page === page - 1), line = own[own.length - 1];
    const last = line ? { line, alone: own.every(({ problem }) => !problem || problem === line.problem) } : goesOn(page - 1), problem = last?.line.problem;
    const filled = !!problem && rows.some(row => row.problem === problem && middleOf(row.strokes).bottom > (page - .3) * stride);
    return problem && (last!.alone || filled) ? last : undefined;
  };
  for (const [page, own] of grouped(strokes, stroke => pageOf(middles.get(stroke)!.y))) {
    const between = gutters(paper.blocks.filter(({ top, undrawn }) => !undrawn && pageOf(top) === page)), here = lines.filter(line => line.page === page);
    const columnOf = ({ x, y }: { x: number; y: number }) => between.filter(one => y >= one.top && y < one.bottom && x > one.x).length;
    for (const [, some] of grouped(own, stroke => columnOf(middles.get(stroke)!))) for (const row of answerRows(some)) {
      const line = here.length ? textAbove(here, middleOf(row)) : goesOn(page)?.line;
      rows.push({ strokes: row, problem: line?.problem, below: line?.block, over: row.filter(stroke => isOver(middles.get(stroke)!)).length > row.length / 2 });
    }
  }
  return rows;
}

/** The answer to a problem as far as it is written: what lies over the text of the problem is only one where there is nothing else, as in blanks to fill in. */
export function answerTo(problem: string, rows: readonly AnswerRow[]): AnswerRow[] {
  const own = rows.filter(row => row.problem === problem), beside = own.filter(row => !row.over);
  return beside.length ? beside : own;
}

/** A figure of the note: where it lies, and the block of text it hangs on, where it does. */
export interface PrintedFigure { area: Area; on?: string }
/** To which problem each of some figures belongs: that of the text it hangs on, or else that of the text above it, as with a row which is written there. A picture as large as the paper belongs to none. */
export function problemsOfFigures(figures: readonly PrintedFigure[], paper: PrintedPaper): (string | undefined)[] {
  const { lines, problems } = linesOf(paper), pageOf = (y: number) => pageIndexForY(y, paper.stride).pageIndex;
  return figures.map(({ area: { left, top, width, height }, on }) => {
    if (on !== undefined && problems.has(on)) return problems.get(on);
    if (height >= paper.stride / 2) return undefined;
    const y = top + height / 2;
    return textAbove(lines.filter(line => line.page === pageOf(y)), { x: left + width / 2, y })?.problem;
  });
}

/** Where the words of a problem lie, on the page on which it begins. Nothing where it is not drawn. */
export function problemArea({ id, lead, prompt }: ProblemNode, { blocks, stride }: Pick<PrintedPaper, "blocks" | "stride">): Area | undefined {
  const own = new Set([id]), collect = (value: unknown) => {
    if (!value || typeof value !== "object") return;
    if (typeof (value as { id?: unknown }).id === "string") own.add((value as { id: string }).id);
    Object.values(value).forEach(collect);
  };
  collect([lead, prompt]);
  const drawn = blocks.filter(block => own.has(block.id) && !block.undrawn && block.width && block.height), first = drawn.find(block => block.id === id) ?? drawn[0];
  const pageOf = ({ top }: { top: number }) => pageIndexForY(top, stride).pageIndex;
  return joinAreas(drawn.filter(block => pageOf(block) === pageOf(first)).map(({ left = 0, top, width = 0, height = 0 }) => ({ left, top, width, height })));
}
