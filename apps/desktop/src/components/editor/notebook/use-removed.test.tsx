// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SigmaDocument } from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";
import { useRemoved } from "./use-removed";

/** A note on the screen, and the number of the step an undo would take back, as `EditorShell` counts it. */
let root: Root, step = 0, hook: ReturnType<typeof useRemoved>;
const undoStep = () => step, tell = (next: typeof hook) => { hook = next; };
function Tools({ doc, tell }: { doc: SigmaDocument; tell(hook: ReturnType<typeof useRemoved>): void }) {
  const removed = useRemoved(doc, undoStep);
  useEffect(() => tell(removed));
  return <p>{removed.removed?.said}</p>;
}
const draw = () => act(() => root.render(<Tools doc={{ ...createBlankDocument("ノート") }} tell={tell}/>));
const pass = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const said = () => document.querySelector("p")!.textContent;

beforeEach(() => {
  vi.useFakeTimers();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  step = 0;
  root = createRoot(document.body.appendChild(document.createElement("div")));
  draw();
});
afterEach(() => { act(() => root.unmount()); vi.useRealTimers(); document.body.replaceChildren(); });

describe("bringing back what is gone", () => {
  const replaceAll = () => { step++; act(() => hook.canComeBack("3200件を置き換えました", "置き換える前に戻す")); };

  it("is offered while the paper needs seconds to draw the change, and after the app wrote what follows from it", () => {
    replaceAll();
    pass(2800);
    draw();
    expect(said()).toBe("3200件を置き換えました");
    // The new heights of the boxes, or what somebody else wrote: an undo still takes back the same.
    for (let i = 0; i < 3; i++) { pass(700); draw(); }
    expect(hook.removed).toMatchObject({ said: "3200件を置き換えました", back: "置き換える前に戻す" });
  });

  it("goes as soon as an undo would take back something else", () => {
    replaceAll();
    draw();
    step++;
    draw();
    expect(said()).toBe("");
    // It does not come again with a later step, and the next change has its own.
    draw();
    expect(said()).toBe("");
    replaceAll();
    draw();
    expect(said()).toBe("3200件を置き換えました");
  });

  it("goes by itself after eight seconds, or once it is used", () => {
    replaceAll();
    draw();
    pass(7900);
    expect(said()).not.toBe("");
    pass(200);
    expect(said()).toBe("");
    replaceAll();
    act(() => hook.letGo());
    expect(said()).toBe("");
  });

  it("counts as no step only what follows from an edit by itself, and what others wrote", () => {
    // Anything else counts: a message which goes too early does no harm, one which takes back something else does.
    const shell = readFileSync(join(import.meta.dirname, "../EditorShell.tsx"), "utf8");
    expect(shell.match(/.*followingChangesRef\.current \+= .*/g)?.map(line => line.trim())).toEqual([
      "if (received) followingChangesRef.current += 1;",
      "if (options?.coalesce) followingChangesRef.current += 1;",
    ]);
    expect(shell).toContain("return documentSession.subscribe(() => apply(true));");
  });
});
