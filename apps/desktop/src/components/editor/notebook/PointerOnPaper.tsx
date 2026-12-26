import { useLayoutEffect, useRef, type CSSProperties } from "react";
import { canvasSpace } from "./ink-geometry";
import type { RedPointer } from "./red-pointer";

/**
 * Where the light of the red pointer lies on the paper. `scale`: how large the paper is on the screen, where the light is as large at every zoom.
 * `inHand`: only with the pointer the point has a surface of its own. With another tool the paper is drawn as if it was not there.
 * On something which is no part of the paper and covers the screen, it goes along with the paper: `above`.
 */
export function PointerOnPaper({ pointer, scale, inHand, above }: { pointer: RedPointer; scale: number; inHand: boolean; above?: HTMLElement }) {
  const paper = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => pointer.attach(paper.current!), [pointer]);
  useLayoutEffect(() => {
    const { style } = paper.current!;
    let frame = 0;
    const follow = () => {
      const { rect, scale } = canvasSpace(above!);
      style.transform = `translate(${rect.left}px, ${rect.top}px) scale(${scale})`;
      frame = requestAnimationFrame(follow);
    };
    if (above) follow();
    return () => cancelAnimationFrame(frame);
  }, [above]);
  return <div ref={paper} className="notebook-pointer" data-in-hand={inHand || undefined} aria-hidden="true" style={{ "--pointer-scale": scale } as CSSProperties}/>;
}
