import { createId } from "@/lib/id";

const PREFIX = "overlay_drag_history";

/**
 * The history group of one drag that changes shapes on its way (resize, rotate, a point, an image crop). The layer
 * saves whenever the pointer rests, and every save of the drag carries this group, so one undo takes the drag back.
 */
export function createOverlayDragHistoryGroup(): string {
  return createId(PREFIX);
}

/**
 * Whether a shared session should join the change to the last step of the same group. Only a drag asks for it: the
 * text editor names a group for every change, and a shared material groups typing by time instead.
 */
export function isOverlayDragHistoryGroup(group: string | undefined): group is string {
  return group?.startsWith(`${PREFIX}_`) ?? false;
}
