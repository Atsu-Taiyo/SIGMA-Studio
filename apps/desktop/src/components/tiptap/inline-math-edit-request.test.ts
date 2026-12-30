// @vitest-environment happy-dom
import type { Editor } from "@tiptap/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { registerEditorInputRouting } from "./editor-input-target";
import { registerInlineMathInput, requestInlineMathEdit } from "./inline-math-edit-request";

const cleanups: Array<() => void> = [];
beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  window.dispatchEvent(new PointerEvent("pointerdown"));
  cleanups.splice(0).forEach(dispose => dispose());
  vi.useRealTimers();
});
function input(id = "m1") {
  const dom = document.createElement("div");
  document.body.append(dom);
  dom.tabIndex = -1;
  const editor = { isDestroyed: false, view: { dom, composing: false, focus: () => dom.focus() } } as unknown as Editor;
  const edit = vi.fn();
  let position = 1;
  const unregister = registerInlineMathInput(editor, { id: () => id, position: () => position, edit });
  cleanups.push(unregister, () => dom.remove());
  return { editor, edit, unregister, move: (value: number) => { position = value; } };
}

it("opens only the requested editor when formula IDs are duplicated", async () => {
  const source = input();
  const replica = input();
  const otherDocument = input();
  requestInlineMathEdit(source.editor, "m1", "start");
  await vi.advanceTimersByTimeAsync(400);
  expect(source.edit).toHaveBeenCalledExactlyOnceWith({ cursorPosition: "start", pendingLatexCommandTrigger: undefined });
  expect(replica.edit).not.toHaveBeenCalled();
  expect(otherDocument.edit).not.toHaveBeenCalled();
});

it("asks the caret router for the visible surface using the formula's latest position", async () => {
  const source = input();
  const replica = input();
  const resolve = vi.fn(position => ({ editor: replica.editor, position }));
  cleanups.push(registerEditorInputRouting(source.editor, { resolve, focus: () => true }));
  requestInlineMathEdit(source.editor, "m1");
  source.move(9); // A peer inserted text before the formula before the frame ran.
  await vi.advanceTimersByTimeAsync(400);
  expect(resolve).toHaveBeenCalledExactlyOnceWith(9);
  expect(source.edit).not.toHaveBeenCalled();
  expect(replica.edit).toHaveBeenCalledOnce();
});

it.each(["pointer", "focus", "destroy"])("cancels stale opening after a %s change", async reason => {
  const source = input();
  const other = input();
  requestInlineMathEdit(source.editor, "m1");
  if (reason === "pointer") window.dispatchEvent(new PointerEvent("pointerdown"));
  if (reason === "focus") other.editor.view.dom.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
  if (reason === "destroy") source.unregister();
  await vi.advanceTimersByTimeAsync(400);
  expect(source.edit).not.toHaveBeenCalled();
  expect(other.edit).not.toHaveBeenCalled();
});

it("opens the formula chosen in a menu, whichever comes first: the next frame or the menu closing", async () => {
  const source = input();
  const menuButton = document.body.appendChild(document.createElement("button"));
  const menu = document.body.appendChild(document.createElement("div"));
  cleanups.push(() => { menuButton.remove(); menu.remove(); });
  menu.tabIndex = -1;
  menu.focus();

  requestInlineMathEdit(source.editor, "m1");
  // A closing menu gives the focus back to its button, unless the chosen item has moved it.
  if (menu.contains(document.activeElement)) menuButton.focus();
  await vi.advanceTimersByTimeAsync(400);

  expect(source.edit).toHaveBeenCalledOnce();
});

it.each([16, 120, 900])("opens only after the text has taken its focus, also when the next frame is %i ms away", async wait => {
  const source = input();
  const order: string[] = [];
  source.edit.mockImplementation(() => order.push("field"));
  const frames = [
    vi.spyOn(window, "requestAnimationFrame").mockImplementation(run => Number(setTimeout(() => run(wait), wait))),
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(id => clearTimeout(id)),
  ];
  cleanups.push(() => frames.forEach(spy => spy.mockRestore()));

  // Tiptap's own focus(), asked for in the same step. A field which is open before it loses the focus to it, and closes.
  window.requestAnimationFrame(() => order.push("text"));
  requestInlineMathEdit(source.editor, "m1");
  await vi.advanceTimersByTimeAsync(wait + 400);

  expect(order).toEqual(["text", "field"]);
});

it("goes on trying while the text is not there yet, and gives up after a while", async () => {
  const soon = input();
  let there = false;
  requestInlineMathEdit(() => there ? soon.editor : null, "m1");
  await vi.advanceTimersByTimeAsync(100);
  there = true;
  await vi.advanceTimersByTimeAsync(300);
  expect(soon.edit).toHaveBeenCalledOnce();

  const never = input("m2");
  there = false;
  requestInlineMathEdit(() => there ? never.editor : null, "m2");
  await vi.advanceTimersByTimeAsync(400);
  there = true;
  await vi.advanceTimersByTimeAsync(2000);
  expect(never.edit).not.toHaveBeenCalled();
});

it("an older request cannot open later or cancel a newer request", async () => {
  const first = input("old");
  const second = input("new");
  requestInlineMathEdit(first.editor, "old");
  requestInlineMathEdit(second.editor, "new");
  await vi.advanceTimersByTimeAsync(400);
  expect(first.edit).not.toHaveBeenCalled();
  expect(second.edit).toHaveBeenCalledOnce();
});

it("does not steal IME focus or fall back to an unowned copy", async () => {
  const source = input();
  const replica = input();
  cleanups.push(registerEditorInputRouting(source.editor, { resolve: () => null, focus: () => false }));
  requestInlineMathEdit(source.editor, "m1");
  await vi.advanceTimersByTimeAsync(400);
  expect(source.edit).not.toHaveBeenCalled();
  expect(replica.edit).not.toHaveBeenCalled();
});
