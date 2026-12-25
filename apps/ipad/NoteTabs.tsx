import { useEffect, useRef, useState, useSyncExternalStore, type PointerEvent as ReactPointerEvent } from "react";
import { Button, IconButton } from "@/components/ui/Button";
import { ContextMenu, ContextMenuItem } from "@/components/ui/ContextMenu";
import { Icon, useIconName } from "@/components/ui/Icon";
import { sendToTablet } from "@/components/editor/notebook/host";
import { CollaborationRoster } from "@/features/collaboration/renderer/CollaborationRoster";
import { DocumentTitleText } from "@/features/rendering/adapters/react";
import { useT } from "@/lib/i18n/react";
import type { SharedMaterial } from "./shared/material";

/**
 * A note or a shared material which is open in a tab. `session` is its screen, while it has one. A shared material
 * has its id and the account it belongs to.
 */
export interface Tab { id: string; name: string; session?: string; shared?: string; actor?: string }

const send = (operation: "switch" | "close" | "others" | "order", more: { id?: string; ids?: string[] } = {}) =>
  sendToTablet({ action: "tabs", operation, ...more });

/** Who else has the shared material open, in place of its mark. */
function Others({ material }: { material: SharedMaterial }) {
  const renderer = useSyncExternalStore(material.subscribe, () => material.view.renderer);
  return <CollaborationRoster session={renderer} initials><Icon name="shared" size={14}/></CollaborationRoster>;
}

/**
 * The notes and shared materials which are open, one tab each. A single one looks like one of many, and closing it leads
 * back to the library. A tab switches by a press, closes by its ×, moves along the row when it is pulled sideways, and
 * offers to close it or the others when it is held, by finger or pencil. As on the desktop app, tabs narrow before the
 * row scrolls, and the one in front is scrolled into view. The bar places the row (`bar-tabs.ts`). Another note opens
 * from the library, in a tab of its own.
 */
export function NoteTabs({ tabs, front, materials }: { tabs: Tab[]; front: string; materials: SharedMaterial[] }) {
  const row = useRef<HTMLDivElement>(null), nameOf = useIconName(), t = useT("chrome");
  /** The tab being pulled, how far, and where it would go. */
  const [pulled, setPulled] = useState<{ id: string; dx: number; to: number }>();
  const press = useRef<{ id: string; x: number; pointer: number; moved: boolean; held?: boolean; timer?: number; to?: number }>(undefined);
  /** The menu of a held tab, where it was held. */
  const [menu, setMenu] = useState<{ id: string; x: number; y: number }>();
  const frontTab = tabs.find(tab => tab.session && tab.session === front)?.id;
  // At once, and again whenever the row gets another width.
  useEffect(() => {
    const el = row.current!, size = new ResizeObserver(() => el.querySelector("[data-front]")?.scrollIntoView({ block: "nearest", inline: "nearest" }));
    size.observe(el);
    return () => size.disconnect();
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
    held.to = to;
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
    // The last move may not have been drawn yet: `pulled` can still be the place before it.
    order.splice(held.to ?? tabs.findIndex(tab => tab.id === held.id), 0, held.id);
    setPulled(undefined);
    if (order.some((id, i) => id !== tabs[i].id)) send("order", { ids: order });
  };
  const cancel = () => { window.clearTimeout(press.current?.timer); press.current = undefined; setPulled(undefined); };

  return <div ref={row} className="note-tabs" role="tablist" aria-label="開いているノートと教材" data-notebook-control="">
    {tabs.map(tab => {
      const shown = !!tab.session && tab.session === front;
      const material = tab.shared && materials.find(({ id, actorId }) => id === tab.shared && actorId === tab.actor);
      return <div key={tab.id} className="note-tab" data-tab-id={tab.id} data-front={shown || undefined}
        data-pulled={pulled?.id === tab.id || undefined} style={pulled?.id === tab.id ? { transform: `translateX(${pulled.dx}px)` } : undefined}>
        <Button tone="ghost" role="tab" aria-selected={shown} title={tab.name}
          onPointerDown={event => down(tab, event)} onPointerMove={move} onPointerUp={event => up(tab, event)} onPointerCancel={cancel}
          onContextMenu={event => { event.preventDefault(); setMenu({ id: tab.id, x: event.clientX, y: event.clientY }); }}
          onKeyDown={event => { if ((event.key === "Enter" || event.key === " ") && !shown) { event.preventDefault(); send("switch", { id: tab.id }); } }}>
          {material ? <Others material={material}/> : tab.shared && <Icon name="shared" size={14}/>}
          {/* A formula is not read out: who hears the name gets it as it is written. */}
          <span aria-label={tab.name}><DocumentTitleText title={tab.name}/></span>
        </Button>
        <IconButton tone="tab-close" size="sm" label={t("tabs.closeNamed", { title: tab.name })} onClick={() => send("close", { id: tab.id })}><Icon name="close" size={14}/></IconButton>
      </div>;
    })}
    {menu && <ContextMenu className="tablet-menu" aria-label={(tabs.find(tab => tab.id === menu.id)?.name ?? "") + "のメニュー"}
      point={menu} onClose={() => setMenu(undefined)}>
      {/* The name of the note is on its tab only, so the one in front gets another name here. */}
      {menu.id === frontTab && <ContextMenuItem icon={<Icon name="rename"/>} onSelect={() =>
        window.dispatchEvent(new CustomEvent("sigma-rename", { detail: tabs.find(tab => tab.id === menu.id)?.name ?? "" }))}>{nameOf("rename")}</ContextMenuItem>}
      <ContextMenuItem icon={<Icon name="close"/>} onSelect={() => send("close", { id: menu.id })}>{nameOf("close")}</ContextMenuItem>
      {tabs.length > 1 && <ContextMenuItem onSelect={() => send("others", { id: menu.id })}>ほかを閉じる</ContextMenuItem>}
    </ContextMenu>}
  </div>;
}
