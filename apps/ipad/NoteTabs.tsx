import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Pencil, Plus, Users, X } from "lucide-react";
import { Button, IconButton } from "@/components/ui/Button";
import { ContextMenu, ContextMenuItem } from "@/components/ui/ContextMenu";
import { sendToTablet } from "@/components/editor/notebook/host";

/**
 * A note or a shared material which is open in a tab. `session` is its screen, while it has one. A shared material
 * has its id and the account it belongs to.
 */
export interface Tab { id: string; name: string; session?: string; shared?: string; actor?: string }

const send = (operation: "switch" | "close" | "others" | "order" | "new", more: { id?: string; ids?: string[] } = {}) =>
  sendToTablet({ action: "tabs", operation, ...more });

/**
 * The notes and shared materials which are open, one tab each, shown only while there is more than one. A tab switches
 * by a press, closes by its ×, moves along the row when it is pulled sideways, and offers to close it or the others
 * when it is held, by finger or pencil. As on the desktop app, tabs narrow before the row scrolls, and the one in front
 * is scrolled into view. The bar places it (`bar-tabs.ts`): among its own buttons (`bar`), or in a row above (`row`).
 */
export function NoteTabs({ tabs, front, placement = "row" }: { tabs: Tab[]; front: string; placement?: "row" | "bar" }) {
  const row = useRef<HTMLDivElement>(null);
  /** The tab being pulled, how far, and where it would go. */
  const [pulled, setPulled] = useState<{ id: string; dx: number; to: number }>();
  const press = useRef<{ id: string; x: number; pointer: number; moved: boolean; held?: boolean; timer?: number }>(undefined);
  /** The menu of a held tab, where it was held. */
  const [menu, setMenu] = useState<{ id: string; x: number; y: number }>();
  const frontTab = tabs.find(tab => tab.session && tab.session === front)?.id;
  useEffect(() => {
    row.current?.querySelector("[data-front]")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [frontTab]);

  const down = (tab: Tab, event: ReactPointerEvent) => {
    if (event.button !== 0) return;
    const { clientX: x, clientY: y } = event;
    const held = { id: tab.id, x, pointer: event.pointerId, moved: false } as NonNullable<typeof press.current>;
    // Held still for a moment: the menu of the tab, instead of a press.
    held.timer = window.setTimeout(() => { if (!held.moved) { held.held = true; setMenu({ id: tab.id, x, y }); } }, 500);
    press.current = held;
  };
  const move = (event: ReactPointerEvent) => {
    const held = press.current;
    if (!held || held.pointer !== event.pointerId) return;
    const dx = event.clientX - held.x;
    if (!held.moved && Math.abs(dx) < 10) return;
    if (!held.moved) {
      held.moved = true;
      window.clearTimeout(held.timer);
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
    window.clearTimeout(held.timer);
    if (held.held) return;
    if (!held.moved) {
      if (tab.session !== front) send("switch", { id: tab.id });
      return;
    }
    const order = tabs.map(tab => tab.id).filter(id => id !== held.id);
    order.splice(pulled?.to ?? tabs.findIndex(tab => tab.id === held.id), 0, held.id);
    setPulled(undefined);
    if (order.some((id, i) => id !== tabs[i].id)) send("order", { ids: order });
  };
  const cancel = () => { window.clearTimeout(press.current?.timer); press.current = undefined; setPulled(undefined); };

  return <div ref={row} className="note-tabs" role="tablist" aria-label="開いているノートと教材" data-placement={placement} data-notebook-control="">
    {tabs.map(tab => {
      const shown = !!tab.session && tab.session === front;
      return <div key={tab.id} className="note-tab" data-tab-id={tab.id} data-front={shown || undefined}
        data-pulled={pulled?.id === tab.id || undefined} style={pulled?.id === tab.id ? { transform: `translateX(${pulled.dx}px)` } : undefined}>
        <Button tone="ghost" role="tab" aria-selected={shown} title={tab.name}
          onPointerDown={event => down(tab, event)} onPointerMove={move} onPointerUp={event => up(tab, event)} onPointerCancel={cancel}
          onContextMenu={event => { event.preventDefault(); setMenu({ id: tab.id, x: event.clientX, y: event.clientY }); }}
          onKeyDown={event => { if ((event.key === "Enter" || event.key === " ") && !shown) { event.preventDefault(); send("switch", { id: tab.id }); } }}>
          {tab.shared && <Users size={14} aria-hidden/>}
          <span>{tab.name}</span>
        </Button>
        {/* On the bar there is room for the names only: a tab which is not in front closes from its menu. */}
        {(placement === "row" || shown) && <IconButton tone="tab-close" size="sm" label={tab.name + "を閉じる"} onClick={() => send("close", { id: tab.id })}><X size={15}/></IconButton>}
      </div>;
    })}
    <IconButton tone="ghost" size="sm" label="ノートをタブで開く" onClick={() => send("new")}><Plus size={18}/></IconButton>
    {menu && <ContextMenu className="tablet-menu" aria-label={(tabs.find(tab => tab.id === menu.id)?.name ?? "") + "のメニュー"}
      point={menu} onClose={() => setMenu(undefined)}>
      {/* The bar shows the tabs in the place of the name, so the note in front gets another name here. */}
      {menu.id === frontTab && <ContextMenuItem icon={<Pencil size={16}/>} onSelect={() =>
        window.dispatchEvent(new CustomEvent("sigma-rename", { detail: tabs.find(tab => tab.id === menu.id)?.name ?? "" }))}>名前を変える</ContextMenuItem>}
      <ContextMenuItem icon={<X size={16}/>} onSelect={() => send("close", { id: menu.id })}>閉じる</ContextMenuItem>
      <ContextMenuItem onSelect={() => send("others", { id: menu.id })}>ほかのタブを閉じる</ContextMenuItem>
    </ContextMenu>}
  </div>;
}
