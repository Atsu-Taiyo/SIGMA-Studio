import { memo, useLayoutEffect, useState, type CSSProperties, type MouseEvent } from "react";
import { Button, IconButton } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { pageIndexForY, type InkLine, type MeasuredBlock } from "@/features/drawing";
import { useT } from "@/lib/i18n/react";
import { useStableCallback } from "@/lib/react/use-stable-callback";
import { shapesArea, type Area } from "./figures";
import type { NamedProblem } from "./grading";
import { canvasSpace } from "./ink-geometry";
import { onPageView } from "./page-view";
import { saysTheSame } from "./written-formula";

/** So much of the screen it takes beside its problem with its word. Where there is less, as between two columns, it is its icon alone, in the middle of what there is. */
const WORD_PX = 58, ICON_PX = 24;
/** Between it and the text, on the screen. */
const GAP_PX = 4;
/** On a paper drawn smaller than that nobody writes, and the buttons would lie over each other. */
const SMALLEST = .4;

export interface GradePlace { problem: NamedProblem; left: number; top: number; form: "word" | "icon" }

/** The nearest place to `top` for something so high which is clear of all that stands there. */
function clearOf(taken: readonly Area[], top: number, height: number): number {
  const ends = [top, ...taken.flatMap(one => [one.top - height, one.top + one.height])].filter(at => taken.every(one => at + height <= one.top || at >= one.top + one.height));
  return ends.sort((a, b) => Math.abs(a - top) - Math.abs(b - top))[0] ?? top;
}

/**
 * Where the button of each problem lies: beside its first line, in the margin or in the gap before the next column, where nothing is
 * printed. `names` are those which the editor shows in such a gap. A problem which is not drawn has no button.
 */
export function gradePlaces(problems: readonly NamedProblem[], blocks: readonly MeasuredBlock[], { width, stride, scale, names = [] }: { width: number; stride: number; scale: number; names?: readonly Area[] }): GradePlace[] {
  if (scale < SMALLEST) return [];
  const pages = new Map<number, MeasuredBlock[]>(), heads = new Map<string, MeasuredBlock>(), pageOf = ({ top }: MeasuredBlock) => pageIndexForY(top, stride).pageIndex;
  for (const block of blocks) if (!block.undrawn && block.width) {
    const page = pages.get(pageOf(block));
    if (page) page.push(block); else pages.set(pageOf(block), [block]);
    heads.set(block.id, block);
  }
  return problems.flatMap((problem): GradePlace[] => {
    const head = heads.get(problem.node.id);
    if (!head) return [];
    const { top } = head, right = (head.left ?? 0) + head.width!, end = Math.min(width, ...pages.get(pageOf(head))!.flatMap(({ left = 0 }) => left >= right ? [left] : []));
    if ((end - right) * scale >= WORD_PX) return [{ problem, left: right + GAP_PX / scale, top, form: "word" }];
    return [{ problem, left: (right + end) / 2, top: clearOf(names.filter(({ left, width }) => left < end && left + width > right), top, ICON_PX / scale), form: "icon" }];
  });
}
const same = (a: readonly GradePlace[], b: readonly GradePlace[]) => a.length === b.length && a.every((one, i) => one.problem === b[i].problem && one.left === b[i].left && one.top === b[i].top && one.form === b[i].form);

/** Told once in a frame when what is on the paper may lie in another place. */
function usePlaces(canvas: HTMLElement, place: () => void, by: readonly unknown[]) {
  const placeNow = useStableCallback(place);
  useLayoutEffect(() => {
    let frame = requestAnimationFrame(placeNow);
    const again = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(placeNow); };
    const size = new ResizeObserver(again), forget = onPageView(canvas, again);
    size.observe(canvas);
    return () => { cancelAnimationFrame(frame); size.disconnect(); forget(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `by` is what each of them goes by
  }, [canvas, placeNow, ...by]);
}

/**
 * A button beside each problem, which has the answer to it graded. It is as large on the screen at every zoom, and never
 * covers the text. While the pencil writes, it writes over it; a tap still presses it, by the hands of `useHeldMenu`.
 */
export const GradeMarks = memo(function GradeMarks({ canvas, problems, blocks, stride, scale, writing, grade }: {
  canvas: HTMLElement; problems: readonly NamedProblem[];
  /** Where the text lies on the paper. */
  blocks(): readonly MeasuredBlock[];
  stride(): number; scale: number; writing: boolean; grade(problem: NamedProblem): void;
}) {
  const t = useT("editor"), [places, setPlaces] = useState<readonly GradePlace[]>([]);
  usePlaces(canvas, () => {
    const { box } = canvasSpace(canvas), names = Array.from(canvas.querySelectorAll('[data-side-note="column-gap"] > :is(.problem-area-side-note, .layout-section-side-note) > span'), name => { const { x, y, w, h } = box(name.getBoundingClientRect()); return { left: x, top: y, width: w, height: h }; });
    const next = gradePlaces(problems, blocks(), { width: canvas.offsetWidth, stride: stride(), scale, names });
    setPlaces(before => same(before, next) ? before : next);
  }, [problems, scale]);
  return <>{places.map(({ problem, left, top, form }) => {
    const id = problem.node.id, label = t("notebook.grading.of", { replace: { name: problem.name } }), mark = {
      className: "notebook-grade-mark", "data-grade": id, "data-notebook-control": writing ? undefined : "",
      style: { left, top, transform: `scale(${1 / scale})${form === "icon" ? " translateX(-50%)" : ""}` },
      // While the pencil writes, what presses it is told from a stroke by those who hear all of the paper. Only a keyboard or a screen reader presses it here then.
      onClick: (event: MouseEvent) => { if (!writing || event.detail === 0) grade(problem); },
    };
    return form === "word" ? <Button key={id} size="sm" aria-label={label} {...mark}>{t("notebook.grading.mark")}</Button>
      : <IconButton key={id} tone="secondary" size="xs" label={label} {...mark}><Icon name="grade" size={14}/></IconButton>;
  })}</>;
});

/** A row to look at again, as it was written when that was found. */
export interface WrongRow { name: string; strokes: readonly InkLine[] }
/** The room its name needs after a row, on the screen. Where the paper ends before that, it stands below its end. */
const NAME_PX = 56;

/** A line under each row to look at again, with its name, until something else is written there. It is no part of the note. */
export function WrongRows({ canvas, rows, ink, doc, scale }: { canvas: HTMLElement; rows: readonly WrongRow[]; /** All handwriting, where it is drawn now. */ ink(): readonly InkLine[]; doc: unknown; scale: number }) {
  const [places, setPlaces] = useState<readonly { name: string; area: Area }[]>([]);
  usePlaces(canvas, () => {
    const all = new Map(ink().map(stroke => [stroke.id, stroke]));
    setPlaces(rows.flatMap(({ name, strokes }) => {
      const now = strokes.flatMap(({ id }) => all.get(id) ?? []), area = saysTheSame(strokes, now) && shapesArea(now);
      return area ? [{ name, area }] : [];
    }));
  }, [rows, doc, scale]);
  return <>{places.map(({ name, area: { left, top, width, height } }) => <div key={name} className="notebook-wrong-row" data-below={(canvas.offsetWidth - left - width) * scale < NAME_PX || undefined}
    style={{ left, top: top + height, width, "--mark-scale": 1 / scale } as CSSProperties}><span>{name}</span></div>)}</>;
}
