import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import type { OverlayPoint, OverlayShape, SigmaDocument } from "@/features/document";
import { formatProblemNumberLabel } from "@/features/document/problem-layout";
import { isInk, pageIndexForY, type InkLine } from "@/features/drawing";
import { Button } from "@/components/ui/Button";
import { Toast } from "@/components/ui/Toast";
import { useT } from "@/lib/i18n/react";
import { getProblemNumberMap } from "@/lib/problem-numbering";
import { useStableCallback } from "@/lib/react/use-stable-callback";
import { pictureOfAnswer, type Pictured } from "./answer-picture";
import { answerTo, askedProblems, problemArea, problemsOfFigures, rowsOnPaper, saysSomething, type AnswerRow, type PrintedPaper } from "./answers";
import { besideDock, islandsRoom } from "./bottom-room";
import { figureArea, joinAreas, shapesArea, type Area } from "./figures";
import { GradeMarks, WrongRows, type WrongRow } from "./GradeMarks";
import type { AnswerOnPaper, Grader, HandwrittenAnswer, NamedProblem } from "./grading";
import { areaOnScreen } from "./handwriting";
import { canvasSpace, isMarker } from "./ink-geometry";
import { pageViewOf } from "./page-view";
import { isWriting, untilStill } from "./pencil-down";
import type { ShownParts } from "./shown-parts";
import { still } from "./views";
import { strokesToRead } from "./written-formula";

/** More rows than that are not looked at in one go. */
const MOST_ROWS = 60;
/** What a picture shows, and the words of a problem do not. */
const PICTURES = new Set<OverlayShape["type"]>(["image", "graph2dShape", "graph3dShape", "chartShape", "tableShape", "chemicalStructureShape"]);

/** What the lasso went around: the strokes, and what else there was of handwriting by then. */
interface Lassoed { ids: ReadonlySet<string>; others: ReadonlySet<string>; region?: Area & { polygon?: readonly OverlayPoint[] };
  /** The problems its rows stood at, and their pages. */
  problems: ReadonlySet<string | undefined>; pages: ReadonlySet<number> }
/** Which handwriting is an answer: all at a problem whose button was pressed, or what was lassoed and written there since. */
type Asked = { problem: NamedProblem } | { lasso: Lassoed; to?: NamedProblem | "none" };

const isAnswerInk = (shape: OverlayShape): shape is InkLine => isInk(shape) && !isMarker(shape.props.ink.brush);

/**
 * Handwriting is an answer to a problem of the note. It goes to whoever looks through answers (`Grader`) with the problem, and
 * what comes of it is shown beside the paper, while one goes on writing there. Nothing of this changes the note: the strokes
 * stay as they are, and the marks at the rows to look at again are only drawn over them.
 */
export function useGrading({ grader, canvas, doc, parts, board, scale, ink, takeIn, makeRoom, begin, circle, say }: {
  /** Without one nothing is graded. */
  grader?: Grader;
  canvas: HTMLElement | null; doc: SigmaDocument; parts?: ShownParts; board: boolean; scale: number;
  /** All handwriting which is seen, where it is drawn now. */
  ink(): OverlayShape[];
  /** The same, with the strokes just written, which the note takes in for it. */
  takeIn(): InkLine[];
  makeRoom?(change: () => void): void;
  /** An answer is on its way: what was chosen is let go. */
  begin(): void;
  /** The lasso is taken in hand, for an answer in another place or for a part of a long one. */
  circle(): void;
  /** Tells something in passing. An empty word takes back what was told before. */
  say(message: string): void;
}) {
  const t = useT("editor"), { content } = doc;
  const problems = useMemo<readonly NamedProblem[]>(() => {
    if (!grader || board) return [];
    const numbers = getProblemNumberMap(content);
    return askedProblems(content).map(asked => {
      const number = numbers.get(asked.node.id);
      return { ...asked, name: number === undefined ? t("notebook.grading.problem") : t("pageCanvas.areaPromptShort", { replace: { number: formatProblemNumberLabel(number, asked.node.numbering) } }) };
    });
  }, [grader, board, content, t]);
  const [wrong, setWrong] = useState<readonly WrongRow[]>([]);
  /** Why there was nothing to look at. */
  const [why, setWhy] = useState<string>();
  /** The strokes of the rows of each answer which was given away. */
  const [strokesOf] = useState(() => new WeakMap<HandwrittenAnswer["rows"], readonly (readonly InkLine[])[]>());
  const strideNow = useStableCallback(() => board ? Infinity : canvasSpace(canvas!).stride), blocksNow = useStableCallback(() => parts?.blocks() ?? []);

  /** What is printed on the paper, and which figures lie there. */
  const printed = (): { paper: PrintedPaper; figures: OverlayShape[] } => {
    const figures = (pageViewOf(canvas!)?.shapes ?? []).filter(shape => !isInk(shape) && shape.type !== "inkLayer" && shape.type !== "group" && !parts?.hidden.has(shape.id));
    return { figures, paper: { content, blocks: blocksNow(), figures: figures.filter(({ type }) => PICTURES.has(type)).map(figureArea), stride: strideNow() } };
  };
  /** The rows of an answer, and to which problem it is one as far as its place tells. */
  const rowsOf = (asked: Asked, paper: PrintedPaper): { rows: AnswerRow[]; problem?: NamedProblem } => {
    const strokes = takeIn().filter(isAnswerInk);
    if ("problem" in asked) return { rows: answerTo(asked.problem.node.id, rowsOnPaper(strokes, paper)), problem: asked.problem };
    const { lasso: { ids, others, problems: at, pages }, to } = asked, pageOf = (row: AnswerRow) => { const { top, height } = shapesArea(row.strokes)!; return pageIndexForY(top + height / 2, paper.stride).pageIndex; };
    const rows = rowsOnPaper(strokes.filter(({ id }) => ids.has(id) || !others.has(id)), paper).filter(row => row.strokes.some(({ id }) => ids.has(id))
      // What was written since then goes on with it, there or on the next page.
      || at.has(row.problem) && [0, 1].some(before => pages.has(pageOf(row) - before)));
    if (to) return { rows, problem: to === "none" ? undefined : to };
    const stands = new Set(rows.flatMap(row => row.problem ?? [])), [only] = stands;
    return { rows, problem: stands.size === 1 ? problems.find(({ node }) => node.id === only) : stands.size ? undefined : problems.length === 1 ? problems[0] : undefined };
  };
  /** What a picture has to show besides the rows and the words of the problem. Nothing where those say all. */
  const pictured = (asked: Asked, rows: readonly AnswerRow[], problem: NamedProblem | undefined, { paper, figures }: ReturnType<typeof printed>): Pictured | undefined => {
    if (!problem) {
      const area = joinAreas([...("lasso" in asked && asked.lasso.region ? [asked.lasso.region] : []), shapesArea(rows.flatMap(row => row.strokes))!])!;
      // What was written since then may lie outside of the line.
      const whole = "lasso" in asked && rows.every(row => row.strokes.every(({ id }) => asked.lasso.ids.has(id)));
      return { area, needs: area, figures: [], polygon: whole && "lasso" in asked ? asked.lasso.region?.polygon : undefined };
    }
    const { node, within } = problem, owners = problemsOfFigures(figures.map(shape => ({ area: figureArea(shape), on: shape.anchor?.type === "block" ? shape.anchor.blockId : undefined })), paper);
    const own = figures.filter((_, i) => owners[i] !== undefined && (owners[i] === node.id || owners[i] === within?.id)), over = rows.filter(row => row.over), words = problemArea(node, paper);
    if (!own.length && !over.length && saysSomething([node.lead, node.prompt])) return undefined;
    const pageOf = ({ top, height }: Area) => pageIndexForY(top + height / 2, paper.stride).pageIndex, areas = rows.map(row => shapesArea(row.strokes)!);
    const needs = joinAreas([...own.map(figureArea), ...over.map(row => shapesArea(row.strokes)!)]) ?? words ?? areas[0], page = pageOf(needs);
    return { needs, figures: own.map(({ id }) => id), area: joinAreas([needs, ...(words && pageOf(words) === page ? [words] : []), ...areas.filter(area => pageOf(area) === page)])! };
  };
  /** The answer as it is written now, or why there is none to look at. */
  const answerNow = useStableCallback(async (asked: Asked): Promise<HandwrittenAnswer | string> => {
    const now = printed(), { rows, problem } = rowsOf(asked, now.paper), lasso = "lasso" in asked;
    if (!rows.length) return t(lasso ? "notebook.grading.nothing" : "notebook.grading.blank");
    if (rows.length > MOST_ROWS) return t("notebook.grading.long");
    // Where they have to say first which problem it is, there is time for a picture after that.
    const open = lasso && !asked.to && !problem && problems.length > 0, wanted = open ? undefined : pictured(asked, rows, problem, now);
    const picture = wanted && await pictureOfAnswer(canvas!, wanted);
    const answer: HandwrittenAnswer = { ...(problem && { problem }), ...(lasso && problems.length && { problems }), ...(picture && { picture }), ...(!picture && wanted?.figures.length && { unseen: true }),
      rows: rows.map(({ strokes, below }) => ({ strokes: strokesToRead(strokes), ...(below && { below }) })) };
    strokesOf.set(answer.rows, rows.map(row => row.strokes));
    return answer;
  });

  const show = useStableCallback((strokes: readonly InkLine[] | undefined) => {
    const view = canvas?.closest<HTMLElement>(".editor-canvas");
    if (!canvas || !view || !strokes || isWriting(canvas)) return;
    const ids = new Set(strokes.map(({ id }) => id)), area = shapesArea(ink().filter(shape => ids.has(shape.id)));
    if (!area) return;
    const { left, top, right, bottom } = besideDock(islandsRoom() ?? view.getBoundingClientRect()), box = areaOnScreen(canvasSpace(canvas), area);
    const down = box.top >= top && box.bottom <= bottom, across = box.left < right && box.right > left;
    if (down && across) return;
    // A little below the upper edge, so that one sees from where it comes.
    view.scrollBy({ top: down ? 0 : box.top - top - (bottom - top) / 4, left: across ? 0 : box.left - left - (right - left) / 4, behavior: still() ? "instant" : "smooth" });
  });
  const room = useStableCallback((change: () => void) => { if (makeRoom && !board) makeRoom(change); else change(); });
  const onPaper = (first: Asked): AnswerOnPaper => {
    let asked = first;
    return {
      again: to => { if (to && "lasso" in asked) asked = { ...asked, to }; return answerNow(asked); },
      mark: ({ rows }, which) => setWrong(which.flatMap(row => { const strokes = strokesOf.get(rows)?.[row]; return strokes ? [{ name: t("notebook.grading.row", { replace: { row: row + 1 } }), strokes }] : []; })),
      show: ({ rows }, row) => show(strokesOf.get(rows)?.[row]),
      makeRoom: room,
    };
  };

  const stopper = useRef<AbortController>(undefined);
  useEffect(() => () => stopper.current?.abort(), []);
  const grade = useStableCallback(async (asked: () => Asked) => {
    if (!grader || !canvas) return;
    stopper.current?.abort();
    const { signal } = stopper.current = new AbortController();
    say("");
    setWhy(undefined);
    await untilStill(canvas, signal);
    if (signal.aborted) return;
    const what = asked();
    begin();
    const answer = await answerNow(what);
    if (signal.aborted) return;
    if (typeof answer === "string") { setWhy(answer); return; }
    const paper = onPaper(what);
    paper.makeRoom(() => flushSync(() => grader.grade(answer, paper)));
  });
  /** What the lasso went around is an answer. `ids`: the strokes among it. */
  const gradeLassoed = (ids: ReadonlySet<string>, region?: Lassoed["region"]) => void grade(() => {
    const strokes = takeIn().filter(isAnswerInk), { paper } = printed(), rows = rowsOnPaper(strokes.filter(({ id }) => ids.has(id)), paper);
    return { lasso: { ids, region, others: new Set(strokes.flatMap(({ id }) => ids.has(id) ? [] : id)), problems: new Set(rows.map(row => row.problem)),
      pages: new Set(rows.map(row => { const { top, height } = shapesArea(row.strokes)!; return pageIndexForY(top + height / 2, paper.stride).pageIndex; })) } };
  });
  const gradeProblem = useStableCallback((problem: NamedProblem) => void grade(() => ({ problem })));
  const inkNow = useStableCallback(() => ink().filter(isInk));

  return {
    /** Left out where nobody looks through answers. */
    gradeLassoed: grader && gradeLassoed,
    /** A press on the button beside a problem, which `useHeldMenu` tells of. Answers whether it was one. */
    press(sign: HTMLElement): boolean {
      const problem = problems.find(({ node }) => node.id === sign.dataset.grade);
      if (problem) gradeProblem(problem);
      return !!problem;
    },
    /** What there is to say where nothing was graded. */
    notice: why && <Toast kind="info" onClose={() => setWhy(undefined)}
      action={<Button size="sm" onClick={() => { setWhy(undefined); circle(); }}>{t("notebook.grading.circle")}</Button>}>{why}</Toast>,
    /** What belongs on the paper. `writing`: the pencil writes over it. */
    marks: (writing: boolean): ReactNode => canvas && <>
      {problems.length > 0 && parts?.filter.problem !== false && <GradeMarks canvas={canvas} problems={problems} blocks={blocksNow} stride={strideNow} scale={scale} writing={writing} grade={gradeProblem}/>}
      {wrong.length > 0 && <WrongRows canvas={canvas} rows={wrong} ink={inkNow} doc={doc} scale={scale}/>}
    </>,
  };
}
