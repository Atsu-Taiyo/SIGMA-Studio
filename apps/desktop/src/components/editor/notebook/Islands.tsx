import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type Ref } from "react";
import { Button } from "@/components/ui/Button";
import { Icon, useIconName } from "@/components/ui/Icon";
import type { NamedIcon } from "@/components/ui/icons";
import { Menu, MenuContent, MenuRadioGroup, MenuRadioItem } from "@/components/ui/Menu";
import { useT } from "@/lib/i18n/react";
import { useBottomSheet } from "./bottom-room";
import { DOCKS, INWARD, isUpright, Opens, type Dock, type Region } from "./island-dock";
import { inTheWay, islandRoom } from "./island-room";
import { isLeftHanded } from "./PencilPalette";
import { useIslandPull } from "./use-island-pull";

/** From the edges of the screen, from the bar and from one island to the next. */
const GAP = 8;
/** An island which gave way comes back when the pencil has been elsewhere for this long, not between two strokes. */
const BACK_MS = 500;
const PLACES = { top: "dockTop", bottom: "dockBottom", left: "dockLeft", right: "dockRight" } as const satisfies Record<Dock, NamedIcon>;

export interface IslandsControl {
  /** Where the pencil draws on the screen. Without a place it has left the paper. */
  draws(at?: { x: number; y: number }): void;
}

/**
 * What floats over the paper below the bar of the iPad: undo and redo at the left, with a sign beside them while a
 * finger writes, and the settings of the tool in hand in the middle of an edge of the screen: in a row at the top and at
 * the bottom, one below the other at the sides. They are pulled to another edge by any of their buttons, or go there from
 * the menu of their grip, and can be folded. The page is drawn again only where another edge leaves it more or less room.
 *
 * While the pencil writes, no island takes a touch, and one which is in the way turns faint until it has gone on.
 */
export function Islands({ control, history, back, settings, spare, open, setOpen, dock, setDock, pulled }: {
  control: Ref<IslandsControl>; history: ReactNode;
  /** Back to where a reference was followed from, for as long as there is a way back: an island of its own below undo and redo. */
  back?: ReactNode;
  /** The settings of the tool in the room there is along its edge, if it has any. */
  settings?(room: number): ReactNode;
  /** How much longer they get with another kind of the same tool. What they begin with then stays in its place. */
  spare?(room: number): number;
  open: boolean; setOpen(open: boolean): void;
  dock: Dock;
  /** Puts them at another edge, at once. */
  setDock(dock: Dock): void;
  /** They are on their way to another edge. */
  pulled?(): void;
}) {
  const t = useT("editor"), nameOf = useIconName(), sheet = useBottomSheet();
  const root = useRef<HTMLDivElement>(null), undo = useRef<HTMLDivElement>(null), way = useRef<HTMLDivElement>(null), grip = useRef<HTMLButtonElement>(null);
  /** How long the settings can be at each edge. */
  const [spaces, setSpaces] = useState<Readonly<Record<Dock, number>>>({ top: 0, bottom: 0, left: 0, right: 0 });
  /** The menu with the four edges is open. */
  const [choosing, setChoosing] = useState(false);

  const region = (): Region => {
    const { left, top, right, bottom } = root.current!.getBoundingClientRect(), { paddingBottom } = getComputedStyle(root.current!);
    return { left: left + GAP, top: top + GAP, right: right - GAP, bottom: bottom - parseFloat(paddingBottom) };
  };
  const { berth, island, pull, land, handlers, letGoOfHand } = useIslandPull({ region, spaces, dock, setDock, begins: () => { setChoosing(false); pulled?.(); } });
  /** Where they are shown. While they are pulled they keep what they had room for where they were taken. */
  const edge = pull?.to ?? dock, upright = isUpright(edge), { grip: gripped, room } = islandRoom(pull?.space ?? spaces[dock]);
  // In a window which got too narrow for the grip its menu has nothing to be beside.
  if (choosing && !gripped) setChoosing(false);

  const shown = !!settings, returns = !!back;
  useLayoutEffect(() => {
    const measure = () => {
      const { left, top, right, bottom } = region(), corner = undo.current!, below = way.current ? way.current.offsetHeight + GAP : 0;
      const next: typeof spaces = { top: right - left - corner.offsetWidth - GAP, bottom: right - left, left: bottom - top - corner.offsetHeight - below - GAP, right: bottom - top };
      setSpaces(now => DOCKS.every(dock => now[dock] === next[dock]) ? now : next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    for (const el of [root, undo, way]) if (el.current) observer.observe(el.current);
    window.addEventListener("resize", measure);
    return () => { observer.disconnect(); window.removeEventListener("resize", measure); };
  }, [shown, returns]);

  /** Only while the pencil is on the paper: where the islands are, and the hand which writes. */
  const writing = useRef<{ islands: { el: Element; box: DOMRect }[]; leftHanded: boolean }>(undefined);
  const waiting = useRef(new Map<Element, number>());
  const comeBack = (el: Element) => {
    if (!el.hasAttribute("data-away") || waiting.current.has(el)) return;
    waiting.current.set(el, window.setTimeout(() => { waiting.current.delete(el); el.removeAttribute("data-away"); }, BACK_MS));
  };
  useImperativeHandle(control, () => ({
    draws(at) {
      const el = root.current;
      if (!el) return;
      const islands = () => Array.from(el.querySelectorAll(".notebook-island"));
      if (!at) {
        writing.current = undefined;
        el.removeAttribute("data-writing");
        for (const one of islands()) comeBack(one);
        return;
      }
      if (!writing.current) {
        letGoOfHand();
        el.setAttribute("data-writing", "");
        writing.current = { islands: islands().map(one => ({ el: one, box: one.getBoundingClientRect() })), leftHanded: isLeftHanded() };
      }
      for (const { el: one, box } of writing.current.islands) {
        if (!inTheWay(box, at, writing.current.leftHanded)) { comeBack(one); continue; }
        window.clearTimeout(waiting.current.get(one));
        waiting.current.delete(one);
        one.setAttribute("data-away", "");
      }
    },
  }));
  useEffect(() => {
    const timers = waiting.current;
    return () => { for (const timer of timers.values()) window.clearTimeout(timer); };
  }, []);

  const foldLabel = t(open ? "notebook.foldSettings" : "notebook.unfoldSettings");
  const beyond = open && spare?.(room) || undefined;
  return <div ref={root} className="notebook-islands" data-dock={edge} style={{ paddingBottom: sheet ? sheet + GAP : undefined }}>
    <div ref={undo} className="notebook-island" data-island="history" role="group" aria-label={t("notebook.history")}>{history}</div>
    {back && <div ref={way} className="notebook-island" data-island="back">{back}</div>}
    {settings && <div ref={berth} className="notebook-berth" data-upright={upright ? "" : undefined} data-pulled={pull && ""}
      style={{ [upright ? "marginBottom" : "marginRight"]: beyond, ...(pull && { "--longest": spaces[edge] + "px" }) } as CSSProperties}>
      <div ref={island} className="notebook-island" data-island="tool" data-folded={open ? undefined : ""} role="group" aria-label={t("notebook.palette")} {...handlers}>
        <Opens value={INWARD[edge]}>
          {open && gripped && <Button ref={grip} iconOnly tone="ghost" className="notebook-grip" aria-label={t("notebook.movePalette")} title={t("notebook.movePalette")}
            aria-haspopup="menu" aria-expanded={choosing} onClick={() => setChoosing(!choosing)}><Icon name="grip" size={18}/></Button>}
          {open && settings(room)}
          <Button iconOnly tone="ghost" className="notebook-fold" aria-label={foldLabel} title={foldLabel} aria-expanded={open}
            onClick={() => setOpen(!open)}><Icon name={open ? "openUp" : "openDown"} size={18}/></Button>
        </Opens>
      </div>
    </div>}
    {choosing && <Menu open onOpenChange={setChoosing} anchorRef={grip}>
      <MenuContent aria-label={t("notebook.movePalette")} side={INWARD[dock]} align="start" className="notebook-menu" data-notebook-control="">
        <MenuRadioGroup value={dock} onValueChange={to => land(() => setDock(to as Dock))}>
          {DOCKS.map(to => <MenuRadioItem key={to} value={to} icon={<Icon name={PLACES[to]}/>}>{nameOf(PLACES[to])}</MenuRadioItem>)}
        </MenuRadioGroup>
      </MenuContent>
    </Menu>}
  </div>;
}
