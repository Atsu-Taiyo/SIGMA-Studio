import { useState, type ContextType, type ReactNode } from "react";
import type { OverlayPoint } from "@/features/document";
import { useOpacitySlider } from "../editor-shell/selection-toolbar/StyleRows";
import { MenuOpacityRow, OverlayShapeContextMenu, type ShapeMenuPart } from "../overlay-canvas/context-menu";
import { OverlayFormatControls, OverlayMenuExtras } from "../overlay-canvas/menu-slots";
import type { ShapeMenuEntry, ShapeMenuItemId } from "../overlay-canvas/shape-action-menu";
import type { ShapeTypeChangeCommand } from "../overlay-canvas/shape-type-change";
import type { OverlaySelectionStylePatch } from "../page-overlay-types";
import { tabletMenu } from "./figure-format";

/** The widest the menu is (`.overlay-shape-context-menu`), and its distance from the grips. */
const MENU_PX = 260, GAP_PX = 16;

/** Beside what is chosen, which stays in sight. Where no side has the room, at `otherwise`. */
export function menuPlace(chosen: { left: number; right: number; top: number }, width: number, otherwise: OverlayPoint): OverlayPoint {
  if (chosen.right + GAP_PX + MENU_PX <= width) return { x: chosen.right + GAP_PX, y: chosen.top };
  if (chosen.left - GAP_PX - MENU_PX >= 0) return { x: chosen.left - GAP_PX - MENU_PX, y: chosen.top };
  return otherwise;
}

/** How much is seen of a picture. While the slider is pulled the paper shows it, and it is kept when it is let go, as from the bar. */
function PictureOpacity({ value, disabled, apply }: { value: number; disabled: boolean; apply(style: OverlaySelectionStylePatch): void }) {
  return <MenuOpacityRow {...useOpacitySlider({ opacity: value, disabled, apply, axis: "opacity" })}/>;
}

const LINE = { kind: "separator" } as const;
/**
 * Everything that can be done with what is chosen: the menu of the editor of the material, which begins with its row of
 * pictures for the line and the inside (`looks`). What only a note has stands after that row, and at the end. The dots
 * of the bar and a long press open the same one.
 */
export function FigureMenu({ at, entries, looks, style, before, after, select, changeKind, close }: {
  /** Where it opens. It stays there, also while what is chosen is given a wider line in it. */
  at(): OverlayPoint;
  /** What `buildShapeActionMenu` says of the figures. Handwriting has nothing of it. */
  entries: readonly ShapeMenuEntry[]; looks: ContextType<typeof OverlayFormatControls>; style(patch: OverlaySelectionStylePatch): void; before: ReactNode; after: ReactNode;
  select(id: Exclude<ShapeMenuItemId, "changeShapeType">): void; changeKind(command: ShapeTypeChangeCommand): void; close(): void;
}) {
  const [place] = useState(at), first = entries.filter(entry => entry.kind === "format");
  const others = tabletMenu(entries).map((entry): ShapeMenuPart => entry.kind === "opacity" ? { kind: "rows", rows: <PictureOpacity value={entry.value} disabled={entry.disabled} apply={style}/> } : entry);
  return <OverlayFormatControls.Provider value={looks}>
    <OverlayMenuExtras.Provider value={after}>
      <OverlayShapeContextMenu {...place} onSelect={select} onChangeShapeType={changeKind} onImageOpacityChange={() => {}} onClose={close}
        entries={[...first.flatMap(entry => [entry, LINE]), { kind: "rows", rows: before }, ...(others.length ? [LINE, ...others] : [])]}/>
    </OverlayMenuExtras.Provider>
  </OverlayFormatControls.Provider>;
}
