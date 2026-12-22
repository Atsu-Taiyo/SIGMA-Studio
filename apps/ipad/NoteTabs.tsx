import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Plus, X } from "lucide-react";
import { Button, IconButton } from "@/components/ui/Button";
import { sendToTablet } from "@/components/editor/notebook/host";

/** A note which is open in a tab. `session` is its screen, while it has one. */
export interface Tab { id: string; name: string; session?: string }

const send = (operation: "switch" | "close" | "order" | "new", more: { id?: string; ids?: string[] } = {}) =>
  sendToTablet({ action: "tabs", operation, ...more });

/**
 * The notes which are open, one tab each, shown only while there is more than one. A tab switches by a press, closes
 * by its ×, and moves along the row when it is pulled sideways, by finger or pencil. The look is kept plain, so that
 * the top bar can place and draw the row its own way (`.note-tabs`, `data-placement`).
 */
export function NoteTabs({ tabs, front, placement = "row" }: { tabs: Tab[]; front: string; placement?: "row" | "bar" }) {
  const row = useRef<HTMLDivElement>(null);
  /** The tab being pulled, how far, and where it would go. */
  const [pulled, setPulled] = useState<{ id: string; dx: number; to: number }>();
  const press = useRef<{ id: string; x: number; pointer: number; moved: boolean }>(undefined);

  const down = (tab: Tab, event: ReactPointerEvent) => {
    if (event.button !== 0) return;
    press.current = { id: tab.id, x: event.clientX, pointer: event.pointerId, moved: false };
  };
  const move = (event: ReactPointerEvent) => {
    const held = press.current;
    if (!held || held.pointer !== event.pointerId) return;
    const dx = event.clientX - held.x;
    if (!held.moved && Math.abs(dx) < 10) return;
    if (!held.moved) {
      held.moved = true;
      (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    }
    // The place among the others where the middle of the pulled tab is now.
    const boxes = [...row.current!.querySelectorAll<HTMLElement>("[data-tab-id]")].map(el => el.getBoundingClientRect());
    const from = tabs.findIndex(tab => tab.id === held.id), box = boxes[from];
    const middle = box.left + box.width / 2 + dx;
    const to = boxes.filter((other, i) => i !== from && other.left + other.width / 2 < middle).length;
    setPulled({ id: held.id, dx, to });
  };
  const up = (tab: Tab, event: ReactPointerEvent) => {
    const held = press.current;
    if (!held || held.pointer !== event.pointerId) return;
    press.current = undefined;
    if (!held.moved) {
      if (tab.session !== front) send("switch", { id: tab.id });
      return;
    }
    const order = tabs.map(tab => tab.id).filter(id => id !== held.id);
    order.splice(pulled?.to ?? tabs.findIndex(tab => tab.id === held.id), 0, held.id);
    setPulled(undefined);
    if (order.some((id, i) => id !== tabs[i].id)) send("order", { ids: order });
  };
  const cancel = () => { press.current = undefined; setPulled(undefined); };

  return <div ref={row} className="note-tabs" role="tablist" aria-label="開いているノート" data-placement={placement} data-notebook-control="">
    {tabs.map(tab => {
      const shown = !!tab.session && tab.session === front;
      return <div key={tab.id} className="note-tab" data-tab-id={tab.id} data-front={shown || undefined}
        data-pulled={pulled?.id === tab.id || undefined} style={pulled?.id === tab.id ? { transform: `translateX(${pulled.dx}px)` } : undefined}>
        <Button tone="ghost" role="tab" aria-selected={shown} title={tab.name}
          onPointerDown={event => down(tab, event)} onPointerMove={move} onPointerUp={event => up(tab, event)} onPointerCancel={cancel}
          onKeyDown={event => { if ((event.key === "Enter" || event.key === " ") && !shown) { event.preventDefault(); send("switch", { id: tab.id }); } }}>
          <span>{tab.name}</span>
        </Button>
        <IconButton tone="tab-close" size="sm" label={tab.name + "を閉じる"} onClick={() => send("close", { id: tab.id })}><X size={15}/></IconButton>
      </div>;
    })}
    <IconButton tone="ghost" size="sm" label="ノートをタブで開く" onClick={() => send("new")}><Plus size={18}/></IconButton>
  </div>;
}
