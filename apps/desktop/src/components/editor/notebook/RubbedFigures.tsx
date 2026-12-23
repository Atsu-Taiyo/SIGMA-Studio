import { useImperativeHandle, useState, type Ref } from "react";
import { createPortal, flushSync } from "react-dom";
import type { OverlayShape } from "@/features/document";
import { OverlayShapeReadOnlyView } from "../OverlayCanvasEditorClient";
import type { FigureRest } from "./cut-figure";

export interface RubbedFiguresView {
  /** What the eraser has left of these figures. */
  show(cuts: Iterable<FigureRest>): void;
  /** The material says the same now. It stays until the page draws it. */
  handOver(): void;
  /** The figures are as they were. */
  restore(): void;
}
interface Shown { figure: HTMLElement; host: HTMLElement; rest: FigureRest }
const NO_ASSETS = {};

/**
 * Figures while the eraser goes over them. What is left of the line is drawn in the place of the figure, between what
 * lies under it and over it, the way the page draws it afterwards. The figure itself is hidden, or only its line while
 * its surface stays. It keeps its own state, so that the page is not drawn again on each move.
 */
export function RubbedFigures({ ref, canvas }: { ref: Ref<RubbedFiguresView>; canvas: HTMLElement }) {
  const [shown, set] = useState<readonly { host: HTMLElement; pieces: readonly OverlayShape[] }[]>([]);
  useImperativeHandle(ref, () => {
    const now = new Map<string, Shown>();
    let stop: (() => void) | undefined;
    /** The figure as the page draws it, and not a piece which is shown here. */
    const drawn = (id: string) => canvas.querySelector<HTMLElement>(`[data-overlay-shape-id="${CSS.escape(id)}"]:not(.notebook-rubbed > *)`);
    const restore = () => {
      stop?.();
      stop = undefined;
      for (const { figure, host } of now.values()) { host.remove(); figure.removeAttribute("data-rubbed"); }
      now.clear();
      set([]);
    };
    return {
      show(cuts) {
        if (stop) restore();
        for (const rest of cuts) {
          const { id } = rest.figure, before = now.get(id), figure = before?.figure ?? drawn(id);
          if (!figure) continue;
          const host = before?.host ?? document.createElement("div");
          if (!before) { host.className = "notebook-rubbed"; figure.after(host); }
          figure.dataset.rubbed = rest.base ? "line" : "whole";
          now.set(id, { figure, host, rest });
        }
        flushSync(() => set(Array.from(now.values(), ({ host, rest: { pieces } }) => ({ host, pieces }))));
      },
      handOver() {
        const there = ({ figure, rest: { base, pieces } }: Shown) =>
          pieces.length ? pieces.some(piece => drawn(piece.id)) : base ? !!figure.querySelector('[stroke-opacity="0"]') : !figure.isConnected;
        const look = () => { if (Array.from(now.values()).every(there)) restore(); };
        // An observer runs before the next picture, so nothing blinks or doubles. What is out of sight never appears.
        const observer = new MutationObserver(look), timer = window.setTimeout(restore, 2000);
        stop = () => { observer.disconnect(); window.clearTimeout(timer); };
        observer.observe(canvas, { childList: true, subtree: true, attributeFilter: ["stroke-opacity"] });
        look();
      },
      restore,
    };
  }, [canvas]);
  return shown.map(({ host, pieces }, i) => createPortal(pieces.map(piece => <OverlayShapeReadOnlyView key={piece.id} shape={piece} assets={NO_ASSETS}/>), host, String(i)));
}
