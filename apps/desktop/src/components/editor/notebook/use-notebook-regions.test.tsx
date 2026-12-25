// @vitest-environment happy-dom
import { act } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { getPageMetrics } from "@/features/document";
import { getDefaultPageLayout } from "@/features/document/application/page-layout";
import { createBlankDocument } from "@/lib/blank-document";
import type { RunningRegionKind } from "../page-canvas/types";
import { NotebookPreferences } from "./NotebookPreferences";
import { useNotebookRegions } from "./use-notebook-regions";
import { useTextBoxes } from "./use-text-boxes";

/** What a header and the text tool tell each other. The presses themselves are tried in WebKit (`apps/ipad/tests/browser/regions.spec.ts`). */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const closing: (() => void)[] = [];
afterEach(() => { closing.splice(0).forEach(close => close()); document.body.replaceChildren(); });

it("ends the writing with the header or the footer: the caret goes with it, and nothing tells of that", async () => {
  document.body.innerHTML = `<div class="editor-canvas"><div class="page-canvas"></div></div>`;
  const canvas = document.querySelector<HTMLDivElement>(".page-canvas")!, canvasRef = { current: canvas };
  const layout = getDefaultPageLayout(), metrics = getPageMetrics(layout), doc = createBlankDocument(), ignore = () => {};
  const boxes = { busy: () => false, release: ignore, body: ignore, write: ignore }, chosen = { any: () => false, clear: ignore, take: ignore };
  let writing: string | undefined;
  function Page({ editing }: { editing: RunningRegionKind | null }) {
    useNotebookRegions({ canvasRef, writable: true, metrics, pageCount: 1, layout, editing, edit: ignore, enable: ignore });
    writing = useTextBoxes({ canvas, doc, active: true, finger: false, boxes, chosen, commit: () => true });
    return editing && createPortal(<div key={editing} className="page-running-direct-editor"><div contentEditable suppressContentEditableWarning/></div>, canvas);
  }
  const root = createRoot(document.createElement("div")), told = vi.fn();
  closing.push(() => act(() => root.unmount()));
  const show = async (editing: RunningRegionKind | null) => {
    act(() => root.render(<NotebookPreferences value={() => null}><Page editing={editing}/></NotebookPreferences>));
    await act(() => new Promise<void>(resolve => { setTimeout(resolve); }));
  };
  const write = () => act(() => canvas.querySelector<HTMLElement>("[contenteditable=true]")!.focus());
  window.addEventListener("focusout", told, true);
  closing.push(() => window.removeEventListener("focusout", told, true));

  for (const kind of ["header", "footer"] as const) {
    await show(kind);
    write();
    expect(writing).toBe("body");
    await show(null);
    expect(writing).toBeUndefined();
  }
  // From one to the other at once, which is written in a moment later.
  await show("header");
  write();
  await show("footer");
  expect(writing).toBeUndefined();
  write();
  expect(writing).toBe("body");
  expect(told).not.toHaveBeenCalled();
});
