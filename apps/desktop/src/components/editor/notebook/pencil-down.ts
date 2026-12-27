/** A hand resting on the glass after the pencil has left it does nothing for this long. */
const PALM_MS = 500;

/** The app tells when the pencil is on the glass (`sigma-writing`). */
let down = false, at = -Infinity;
if (typeof window !== "undefined") window.addEventListener("sigma-writing", event => {
  down = (event as CustomEvent<boolean>).detail;
  at = performance.now();
});

/** A finger which touches now is the hand beside the pencil. */
export const besidePencil = () => down || performance.now() - at < PALM_MS;
/** A stroke is being drawn, or waits to be taken into the note. What takes long waits until then, but not for the mark under a hovering pencil. */
export const isWriting = (canvas: HTMLElement) => down || !!canvas.querySelector(".notebook-live:not([data-hover])");
/** What is on the paper does not change under the pencil, nor while it is being moved or pulled larger. */
export async function untilStill(canvas: HTMLElement, stop: AbortSignal) {
  const busy = () => isWriting(canvas) || canvas.hasAttribute("data-notebook-moving") || !!canvas.querySelector(".notebook-selection[data-changing]");
  while (!stop.aborted && busy()) await new Promise(later => window.setTimeout(later, 100));
}
