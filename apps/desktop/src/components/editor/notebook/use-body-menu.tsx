import { useLayoutEffect, useRef } from "react";
import { ContextMenuItem, ContextMenuSeparator, ContextMenuSub, ContextMenuSubContent, ContextMenuSubTrigger } from "@/components/ui/ContextMenu";
import { Icon, useIconName } from "@/components/ui/Icon";
import { useT } from "@/lib/i18n/react";
import { requestPageMenu } from "../page-canvas/page-menu-request";
import { getClosestBlockId } from "../page-canvas/popover-anchors";
import type { ScreenPoint } from "./views";

/** What the ribbon of the editor of the material puts in the body. */
const BLOCKS = ["paragraph", "heading", "problem"] as const;
export type BodyBlock = (typeof BLOCKS)[number];

interface BodyActions {
  /** Opens the settings of the letters at the point. */
  format(at: ScreenPoint): void;
  /** Puts a block below the one at the point, whose menu is open, to be written in. */
  add(block: BodyBlock, at: ScreenPoint): void;
}

function BodyMenuExtras({ format, add }: { format(): void; add(block: BodyBlock): void }) {
  const t = useT("editor"), nameOf = useIconName();
  return <>
    <ContextMenuItem icon={<Icon name="format"/>} onSelect={format}>{nameOf("format")}</ContextMenuItem>
    <ContextMenuSub>
      <ContextMenuSubTrigger icon={<Icon name="insert"/>}>{t("notebook.addBelow")}</ContextMenuSubTrigger>
      <ContextMenuSubContent className="page-context-menu-submenu-panel" aria-labelledby={undefined} aria-label={t("notebook.addBelow")}>
        {BLOCKS.map(block => <ContextMenuItem key={block} icon={<Icon name={block}/>} onSelect={() => add(block)}>{nameOf(block)}</ContextMenuItem>)}
      </ContextMenuSubContent>
    </ContextMenuSub>
    <ContextMenuSeparator/>
  </>;
}

/** The menu stands this far from the line it is of. */
const LINE_GAP_PX = 6;
/** The place under the line which was pressed: what the menu is of stays in sight, as far as the screen has room. */
function belowLine(element: Element, { x, y }: ScreenPoint): ScreenPoint {
  const range = document.createRange();
  range.selectNodeContents(element.closest("p, h1, h2, h3, h4, h5, h6, li") ?? element);
  const off = (rect: DOMRect) => Math.max(rect.top - y, y - rect.bottom, 0);
  const parts = Array.from(range.getClientRects()), nearest = Math.min(...parts.map(off));
  return { x, y: Math.max(y, ...parts.filter(rect => off(rect) === nearest).map(rect => rect.bottom)) + LINE_GAP_PX };
}

/**
 * The menu of a part of the body, for a finger: the one the editor of the material has under the second button of a
 * mouse, with what its ribbon does above. Returns what opens it for a point, under its line or at another place of the
 * screen, and tells whether a part of the body is there.
 */
export function useBodyMenu(canvas: HTMLElement | null, actions: BodyActions) {
  const latest = useRef(actions);
  // The menu is open while the block is being selected: what is done then goes by that.
  useLayoutEffect(() => { latest.current = actions; });
  return (at: ScreenPoint, place?: ScreenPoint): boolean => {
    const under = canvas ? document.elementsFromPoint(at.x, at.y).filter(el => canvas.contains(el)) : [];
    // On the frame of a problem and between it and its text there is no block, but the problem.
    const element = canvas && (under.find(el => getClosestBlockId(el, canvas)) ?? under.find(el => el.closest("[data-problem-area]")));
    return !!element && requestPageMenu(element, place ?? belowLine(element, at), <BodyMenuExtras format={() => latest.current.format(at)} add={block => latest.current.add(block, at)}/>);
  };
}
