import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useT } from "@/lib/i18n/react";

/**
 * The second row of the pen screen on the PC: undo and redo with the tools (`children`), and beside them the settings of
 * the tool in hand, in the room which is left. `spare` is as for `Islands`, which has the same settings on the iPad.
 */
export function PenBar({ children, settings, spare }: { children: ReactNode; settings(room: number): ReactNode; spare?(room: number): number }) {
  const t = useT("editor"), bar = useRef<HTMLDivElement>(null), tools = useRef<HTMLDivElement>(null), [room, setRoom] = useState(0);
  useLayoutEffect(() => {
    const measure = () => {
      const { paddingLeft, paddingRight, columnGap } = getComputedStyle(bar.current!);
      setRoom(bar.current!.clientWidth - tools.current!.offsetWidth - parseFloat(paddingLeft) - parseFloat(paddingRight) - parseFloat(columnGap));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(bar.current!);
    observer.observe(tools.current!);
    return () => observer.disconnect();
  }, []);
  return <div ref={bar} className="notebook-pens">
    <div ref={tools}>{children}</div>
    <div role="group" aria-label={t("notebook.palette")} style={{ marginRight: spare?.(room) || undefined }}>{settings(room)}</div>
  </div>;
}
