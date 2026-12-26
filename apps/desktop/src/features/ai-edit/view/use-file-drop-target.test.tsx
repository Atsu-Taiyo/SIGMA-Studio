// @vitest-environment happy-dom
import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useFileDropTarget } from "./use-file-drop-target";

const onFiles = vi.fn();
let root: Root;
let container: HTMLDivElement;

function Panel() {
  const anchorRef = useRef<HTMLDivElement>(null);
  const active = useFileDropTarget(anchorRef, onFiles);
  return (
    <div className="ai-edit-panel">
      <p>会話</p>
      <div ref={anchorRef} data-active={active} />
    </div>
  );
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  onFiles.mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => root.render(<Panel />));
});
afterEach(() => { act(() => root.unmount()); container.remove(); });

function drag(target: Element, type: string, transfer: { types: string[]; files?: File[] }, relatedTarget: Element | null = null): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, { dataTransfer: { dropEffect: "none", files: [], ...transfer }, relatedTarget });
  act(() => { target.dispatchEvent(event); });
  return event;
}
const isActive = () => container.querySelector("[data-active]")!.getAttribute("data-active") === "true";

it("attaches files dropped anywhere on the AI panel and shows that they can be dropped", () => {
  const conversation = container.querySelector("p")!;
  const pdf = new File(["%PDF"], "練習問題.pdf", { type: "application/pdf" });
  const over = drag(conversation, "dragover", { types: ["Files"] });
  expect(over.defaultPrevented).toBe(true);
  expect(isActive()).toBe(true);
  drag(conversation, "dragleave", { types: ["Files"] }, container.querySelector("[data-active]"));
  expect(isActive()).toBe(true);
  drag(conversation, "dragleave", { types: ["Files"] });
  expect(isActive()).toBe(false);

  drag(conversation, "dragover", { types: ["Files"] });
  const drop = drag(conversation, "drop", { types: ["Files"], files: [pdf] });
  expect(drop.defaultPrevented).toBe(true);
  expect(onFiles).toHaveBeenCalledExactlyOnceWith([pdf]);
  expect(isActive()).toBe(false);
});

it("leaves drags that are not files (blocks, tabs, text) to whoever owns them", () => {
  const conversation = container.querySelector("p")!;
  expect(drag(conversation, "dragover", { types: ["text/plain"] }).defaultPrevented).toBe(false);
  expect(drag(conversation, "drop", { types: ["text/plain"] }).defaultPrevented).toBe(false);
  expect(isActive()).toBe(false);
  expect(onFiles).not.toHaveBeenCalled();
});
