import type { AskedProblem } from "./answers";

/** A problem of the note, and what it is called there. */
export interface NamedProblem extends AskedProblem { name: string }

/** An answer which was written by hand, as an app is to look at it. */
export interface HandwrittenAnswer {
  /** What it is an answer to. Left out where nothing tells it, and where the note does not have that as text, as with a problem on a photo. */
  problem?: NamedProblem;
  /** All it could be an answer to, where nobody has pressed one of them: `problem` is then only what its place tells. */
  problems?: readonly NamedProblem[];
  /** In the order in which they are read. */
  rows: readonly {
    /** Where they lie to each other, as data (docs/sigma-doc-schema.md 「筆跡のデータ」). */
    strokes: readonly { id: string; data: string }[];
    /** The block of the problem below which it stands. */
    below?: string;
  }[];
  /** What the app has a picture of (`sigma-question`): the figures of the problem, or what was written into its text. */
  picture?: string;
  /** The problem has figures which no picture shows. */
  unseen?: boolean;
}

/** The paper on which an answer stands, for as long as somebody looks at what came of it. One goes on writing there meanwhile. */
export interface AnswerOnPaper {
  /** The answer as it is written now, or in words why there is nothing to look at. `to`: what somebody has said that it is an answer to, or that it is one to none of these. It holds from then on. */
  again(to?: NamedProblem | "none"): Promise<HandwrittenAnswer | string>;
  /** Marks these rows of an answer, counted from 0, until something of them is erased or changed. None: takes the marks away. */
  mark(answer: HandwrittenAnswer, rows: readonly number[]): void;
  /** Brings a row into sight, if it is not. */
  show(answer: HandwrittenAnswer, row: number): void;
  /** `change` takes room beside the paper, or gives it back. The paper goes along with it. */
  makeRoom(change: () => void): void;
}

/** Tells whether an answer is right, and where it goes wrong. It may take a while, and what is written may leave the device for it. */
export interface Grader {
  grade(answer: HandwrittenAnswer, paper: AnswerOnPaper): void;
}
