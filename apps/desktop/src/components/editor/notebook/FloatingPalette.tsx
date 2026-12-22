import { useLayoutEffect, useRef, type ReactNode } from "react";
import { GripVertical } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { useT } from "@/lib/i18n/react";

export const paletteMoved = "sigma-toolbar-moved";
/** Dropped this close to the bar, the palette returns to its place below the bar. */
const DOCKED_PX = 72;

// Keep the position out of the document and avoid re-rendering the page on each move.
// A tool without choices hides the palette. It comes back where it was left.
export function FloatingPalette({ children, hidden }: { children: ReactNode; hidden: boolean }) {
  const t = useT("editor");
  const palette = useRef<HTMLDivElement>(null);
  const drag = useRef<{id:number; dx:number; dy:number; x:number; y:number} | undefined>(undefined);
  const moved = useRef(false);

  useLayoutEffect(() => {
    const panel = palette.current!;
    function fit() {
      if (panel.hidden) return;
      if (panel.style.left) position(panel.offsetLeft, panel.offsetTop);
      else window.dispatchEvent(new Event(paletteMoved));
    }
    const observer = new ResizeObserver(fit);
    observer.observe(panel);
    const dock = () => position();
    window.addEventListener("sigma-dock-palette", dock);
    window.addEventListener("resize", fit);
    return () => {
      observer.disconnect();
      window.removeEventListener("sigma-dock-palette", dock);
      window.removeEventListener("resize", fit);
    };
  }, []);

  function position(left?:number, top?:number) {
    const panel = palette.current!;
    const floating = left !== undefined && top !== undefined && top > DOCKED_PX;
    panel.style.left = floating ? Math.max(8, Math.min(innerWidth - panel.offsetWidth - 8,left)) + "px" : "";
    panel.style.top = floating ? Math.min(innerHeight - panel.offsetHeight - 12, Math.max(DOCKED_PX,top)) + "px" : "";
    panel.toggleAttribute("data-moved", floating);
    window.dispatchEvent(new Event(paletteMoved));
  }

  return <div ref={palette} hidden={hidden} className="notebook-pens notebook-palette" data-notebook-control=""
    role="group" aria-label={t("notebook.palette")}>
    <Button iconOnly tone="ghost" className="notebook-grip" aria-label={t("notebook.movePalette")}
      onPointerDown={e=>{
        if (!e.isPrimary || e.button !== 0) return;
        const panel = palette.current!;
        moved.current = false;
        drag.current = {id:e.pointerId, dx:e.clientX-panel.offsetLeft,dy:e.clientY-panel.offsetTop,x:e.clientX,y:e.clientY};
        if (e.isTrusted) e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={e=>{
        const origin = drag.current;
        if (!origin || e.pointerId !== origin.id) return;
        if (!moved.current && Math.hypot(e.clientX-origin.x,e.clientY-origin.y)<4) return;
        moved.current = true;
        position(e.clientX-origin.dx, e.clientY-origin.dy);
      }}
      onLostPointerCapture={()=>{drag.current=undefined;}}
      onPointerUp={()=>{drag.current=undefined;}}
      onPointerCancel={()=>{drag.current=undefined;}}
      onClick={e=>{if (!moved.current || e.detail === 0) position();}}>
      <GripVertical size={18}/>
    </Button>
    {children}
  </div>;
}
