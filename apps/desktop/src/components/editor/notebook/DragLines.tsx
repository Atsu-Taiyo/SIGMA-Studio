import { useImperativeHandle, useLayoutEffect, useState, type Ref } from "react";
import type { OverlayShape } from "@/features/document";
import { OverlayShapeReadOnlyView } from "../OverlayCanvasEditorClient";
import { SnapGuides } from "../overlay-canvas/snap-guides";
import { findOverlayShapeElement } from "../page-canvas/comment-geometry";
import type { Guides } from "./snap";

const NO_ASSETS = {};
/** What a drag comes to lie on, and the lines which are joined to what is dragged. The page goes on drawing these where the note has them, which is hidden. */
export function DragLines({ canvas, guides, lines }: { canvas: HTMLElement; guides: Guides; lines: readonly OverlayShape[] }) {
  useLayoutEffect(() => {
    const elements = lines.flatMap(({ id }) => findOverlayShapeElement(canvas, id) ?? []);
    for (const el of elements) el.style.visibility = "hidden";
    return () => { for (const el of elements) el.style.removeProperty("visibility"); };
  }, [canvas, lines]);
  return <>
    {lines.map(line => <div key={line.id} className="notebook-reshaped"><OverlayShapeReadOnlyView shape={{ ...line, id: "following-" + line.id }} assets={NO_ASSETS}/></div>)}
    <SnapGuides guides={guides}/>
  </>;
}

interface Shown { guides: Guides; lines: readonly OverlayShape[] }
const NOTHING: Shown = { guides: [], lines: [] };
export interface MovingView { show(shown?: Shown): void }
/** The same while all that is chosen is moved. It keeps its own state, so that the page is not drawn again on each move. */
export function MovingLines({ ref, canvas }: { ref: Ref<MovingView>; canvas: HTMLElement }) {
  const [shown, set] = useState(NOTHING);
  useImperativeHandle(ref, () => ({ show: next => set(next && (next.guides.length || next.lines.length) ? next : NOTHING) }), []);
  return <DragLines canvas={canvas} {...shown}/>;
}
