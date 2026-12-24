import { Icon } from "@/components/ui/Icon";

/**
 * The small mark under the last page while it is pulled up: it grows with the pull, and is filled once letting go
 * adds a page. `progress` is the share of the pull which is done.
 */
export function PullMark({ canvas, progress }: { canvas: HTMLElement; progress: number }) {
  const view = canvas.closest(".editor-canvas")?.getBoundingClientRect();
  if (!view || progress <= 0) return null;
  const armed = progress >= 1, share = Math.min(1, progress);
  return <div className="notebook-pull" aria-hidden data-armed={armed ? "" : undefined}
    style={{ left: view.left + view.width / 2, top: view.bottom, opacity: .3 + .7 * share, transform: `translate(-50%, -100%) scale(${.6 + .4 * share})` }}>
    <Icon name="plus" size={18}/>
  </div>;
}
