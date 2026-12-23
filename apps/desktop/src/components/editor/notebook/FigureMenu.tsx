import type { ReactNode } from "react";
import type { OverlayPoint } from "@/features/document";
import { OverlayShapeContextMenu } from "../overlay-canvas/context-menu";
import { OverlayFormatControls, OverlayMenuExtras } from "../overlay-canvas/menu-slots";
import type { ShapeMenuEntry, ShapeMenuItemId } from "../overlay-canvas/shape-action-menu";
import type { ShapeTypeChangeCommand } from "../overlay-canvas/shape-type-change";

/** The widest the menu is (`.overlay-shape-context-menu`), and its distance from the grips. */
const MENU_PX = 260, GAP_PX = 16;

/** Beside what is chosen, which stays in sight. Where no side has the room, at `otherwise`. */
export function menuPlace(chosen: { left: number; right: number; top: number }, width: number, otherwise: OverlayPoint): OverlayPoint {
  if (chosen.right + GAP_PX + MENU_PX <= width) return { x: chosen.right + GAP_PX, y: chosen.top };
  if (chosen.left - GAP_PX - MENU_PX >= 0) return { x: chosen.left - GAP_PX - MENU_PX, y: chosen.top };
  return otherwise;
}

/**
 * Everything that can be done with what is chosen: the menu of the editor of the material, with what only a note has
 * before and after it. The dots of the bar and a long press open the same one.
 */
export function FigureMenu({ at, entries, before, after, select, changeKind, close }: {
  at: OverlayPoint; entries: readonly ShapeMenuEntry[]; before: ReactNode; after: ReactNode;
  select(id: Exclude<ShapeMenuItemId, "changeShapeType">): void; changeKind(command: ShapeTypeChangeCommand): void; close(): void;
}) {
  return <OverlayFormatControls.Provider value={() => before}>
    <OverlayMenuExtras.Provider value={after}>
      <OverlayShapeContextMenu {...at} onSelect={select} onChangeShapeType={changeKind} onImageOpacityChange={() => {}} onClose={close}
        entries={[{ kind: "format", controls: [], disabled: false }, ...(entries.length ? [{ kind: "separator" } as const, ...entries] : [])]}/>
    </OverlayMenuExtras.Provider>
  </OverlayFormatControls.Provider>;
}
