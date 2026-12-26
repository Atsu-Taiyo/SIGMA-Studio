import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { Toast } from "@/components/ui/Toast";
import type { SigmaDocument } from "@/features/document";
import type { InkLine } from "@/features/drawing";
import { measureTexBoxEm } from "@/features/rendering/adapters";
import { useMathRenderEnvironment } from "@/features/rendering/adapters/react";
import { useT } from "@/lib/i18n/react";
import { useStableCallback } from "@/lib/react/use-stable-callback";
import { measureSvgOverlayText, prepareSvgTextFonts } from "../overlay-canvas/svg-text-measurement";
import type { FormulaRead, FormulaReader, NotRead } from "./handwriting";
import { isWriting } from "./pencil-down";
import { formulaInPlaceOf, saysTheSame, strokesToRead, withFormula } from "./written-formula";

/** What is on the paper does not change under the pencil, nor while it is being moved or pulled larger. */
async function untilStill(canvas: HTMLElement, stop: AbortSignal) {
  const busy = () => isWriting(canvas) || canvas.hasAttribute("data-notebook-moving") || !!canvas.querySelector(".notebook-selection[data-changing]");
  while (!stop.aborted && busy()) await new Promise(later => window.setTimeout(later, 100));
}

/**
 * Handwriting which was chosen becomes a formula, which can be written in like any other: it is read (`FormulaReader`), and
 * then goes out of the note for a box in its place, in one step of undo. Nothing in the note changes before that, so one can
 * go on writing meanwhile, and leaving the note or stopping it leaves the handwriting as it is.
 */
export function useWrittenFormulas({ reader, canvas, allInk, commit, became, say }: {
  /** Without one nothing is read. */
  reader?: FormulaReader;
  canvas: HTMLElement | null;
  /** All the ink there is, where it is drawn now. */
  allInk(): InkLine[];
  commit(change: (doc: SigmaDocument) => SigmaDocument): boolean;
  /** The box is in the note, in place of these strokes. */
  became(box: string, strokes: ReadonlySet<string>): void;
  /** Tells something in passing. An empty word takes back what was told before. */
  say(message: string): void;
}) {
  const t = useT("editor"), common = useT("common"), math = useMathRenderEnvironment();
  /** The strokes of each formula which is being read. */
  const [reading, setReading] = useState<readonly ReadonlySet<string>[]>([]);
  const [failed, fail] = useState<{ strokes: ReadonlySet<string>; why: NotRead | { unreadable: true } }>();
  /** Stops all of them. */
  const stopper = useRef<AbortController>(undefined);
  const stop = () => { stopper.current?.abort(); stopper.current = undefined; setReading([]); };
  useEffect(() => () => { stopper.current?.abort(); stopper.current = undefined; }, []);

  const inkOf = useStableCallback((strokes: ReadonlySet<string>) => allInk().filter(stroke => strokes.has(stroke.id)));
  /** Puts the formula in, or says that the handwriting is another one now. `false`: the note took no change, as a shared one does not while it is being connected. */
  const put = useStableCallback((before: readonly InkLine[], tex: string): boolean => {
    const ids = new Set(before.map(stroke => stroke.id)), strokes = inkOf(ids);
    if (!saysTheSame(before, strokes)) { say(t("notebook.converting.changed")); return true; }
    const box = formulaInPlaceOf(strokes, tex, {
      letters: tex => measureTexBoxEm(tex, math),
      box: shape => measureSvgOverlayText(shape, math)!,
    });
    const taken = commit(doc => withFormula(doc, strokes, box));
    if (taken) became(box.id, ids);
    return taken;
  });

  const convert = useStableCallback(async (chosen: ReadonlySet<string>) => {
    if (!reader || !canvas) return;
    fail(undefined);
    say("");
    const { signal } = stopper.current ??= new AbortController();
    if (!await reader.allowed() || signal.aborted) return;
    const strokes = inkOf(chosen), ids = new Set(strokes.map(stroke => stroke.id));
    if (!strokes.length) return;
    setReading(all => [...all, ids]);
    let read: FormulaRead | undefined;
    try {
      read = await reader.read(strokesToRead(strokes), signal);
      if (read && "tex" in read) {
        await prepareSvgTextFonts();
        await untilStill(canvas, signal);
        if (!signal.aborted && !put(strokes, read.tex)) read = { problem: undefined };
      }
    } catch { read = { problem: undefined }; }
    if (signal.aborted) return;
    setReading(all => all.filter(one => one !== ids));
    if (read && !("tex" in read)) { say(""); fail({ strokes: ids, why: read }); }
  });
  /** Does what helps, and then reads them again. */
  const again = async ({ strokes, why }: NonNullable<typeof failed>) => {
    const still = "help" in why && await why.help?.act();
    if (still) fail({ strokes, why: still }); else await convert(strokes);
  };

  let notice: ReactNode;
  if (failed) {
    const { why } = failed, unreadable = "unreadable" in why;
    notice = <Toast kind="error" onClose={() => fail(undefined)}
      action={(unreadable || !why.final) && <Button size="sm" onClick={() => void again(failed)}>{!unreadable && why.help?.label || t("notebook.converting.again")}</Button>}>
      {unreadable ? t("notebook.converting.unreadable") : why.problem ?? t("notebook.converting.failed")}</Toast>;
  } else if (reading.length) {
    notice = <Toast kind="progress" action={<Button size="sm" onClick={stop}>{common("actions.cancel")}</Button>}>{t("notebook.converting.doing")}</Toast>;
  }
  return {
    /** Left out where no app reads formulas. */
    convert: reader && ((chosen: ReadonlySet<string>) => void convert(chosen)),
    /** Whether one of these strokes is being read. */
    reads: (strokes: readonly { id: string }[]) => reading.some(one => strokes.some(({ id }) => one.has(id))),
    /** What there is to say about it now. */
    notice,
  };
}
