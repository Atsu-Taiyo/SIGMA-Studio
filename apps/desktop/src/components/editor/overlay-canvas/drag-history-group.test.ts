import { describe, expect, it } from "vitest";
import { createMixedClipboardHistoryGroup } from "../text-flow/clipboard-history-group";
import { createOverlayDragHistoryGroup, isOverlayDragHistoryGroup } from "./drag-history-group";

describe("the history group of a drag", () => {
  it("is new for every drag, and only a drag's group asks a shared material to join its last step", () => {
    const group = createOverlayDragHistoryGroup();
    expect(createOverlayDragHistoryGroup()).not.toBe(group);
    expect(isOverlayDragHistoryGroup(group)).toBe(true);
    // The text editor names a group for every change; a shared material groups typing by time.
    for (const other of [undefined, createMixedClipboardHistoryGroup(), "text_history_1:typing", "overlay_drag_historyX"]) {
      expect(isOverlayDragHistoryGroup(other)).toBe(false);
    }
  });
});
