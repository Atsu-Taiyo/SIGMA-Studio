// @vitest-environment happy-dom
import { act, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SigmaDocument } from "@/features/document";
import { createDocumentReplacementGate } from "./document-replacement-gate";
import { SESSION_REPLACEMENT_LIMIT_MS, useSessionReplacementHold } from "./use-document-replacement-gate";

/** 共有教材の記録を切り替える間 (MISS.md R44) に、編集画面が何を見せ、預かった線をいつ書くか。 */
describe("the hold while a shared material goes on to another record", () => {
  let root: Root;
  let drawn: string[] = [];
  let addStroke: () => void;
  const announced: string[] = [];
  const gate = createDocumentReplacementGate<SigmaDocument>({
    isComposing: () => false, flushPendingEdits: () => {}, onLockChange: () => {},
    announceRefusedInput: (reason) => { announced.push(reason); }, announceAbandoned: () => {},
  });
  const Shell = ({ writable }: { writable: boolean }) => {
    const [strokes, setStrokes] = useState(0);
    // 共有のセッションは、書いた変更をその場で描く。
    addStroke = () => flushSync(() => setStrokes((count) => count + 1));
    const held = useSessionReplacementHold(gate, !writable);
    drawn.push(`${writable || held ? "editable" : "read only"}, ${strokes} strokes`);
    return null;
  };
  const show = async (writable: boolean) => {
    drawn = [];
    await act(async () => root.render(<Shell writable={writable} />));
    return drawn;
  };

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => {});
    announced.length = 0;
    root = createRoot(document.createElement("div"));
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    // 描画の途中で描き直すと、React が断る。
    expect(console.error).not.toHaveBeenCalled();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("goes on showing the material as one that is edited, and writes the kept strokes once it takes input again", async () => {
    await show(true);
    expect(gate.lockReason()).toBeNull();
    expect(new Set(await show(false))).toEqual(new Set(["editable, 0 strokes"]));
    expect(gate.lockReason()).toBe("outsideChange");
    gate.keepUntilAccepting(() => { expect(gate.lockReason()).toBeNull(); addStroke(); });
    expect((await show(true)).at(-1)).toBe("editable, 1 strokes");
    expect([gate.lockReason(), announced]).toEqual([null, []]);
    // 預かったのに入れられなかった線 (もう書けない教材など) は、断った入力として知らせる。
    await show(false);
    gate.keepUntilAccepting(() => gate.noteRefusedInput());
    await show(true);
    expect(announced).toEqual(["outsideChange"]);
  });

  it("shows it as one to read only when that lasts, says what was refused, and starts over the next time", async () => {
    await show(false);
    gate.noteRefusedInput();
    await act(async () => vi.advanceTimersByTime(SESSION_REPLACEMENT_LIMIT_MS - 1));
    expect([drawn.at(-1), gate.lockReason(), announced]).toEqual(["editable, 0 strokes", "outsideChange", []]);
    await act(async () => vi.advanceTimersByTime(1));
    expect([drawn.at(-1), gate.lockReason(), announced]).toEqual(["read only, 0 strokes", null, ["outsideChange"]]);
    await show(true);
    expect(new Set(await show(false))).toEqual(new Set(["editable, 0 strokes"]));
    expect(gate.lockReason()).toBe("outsideChange");
    await show(true);
    expect(gate.lockReason()).toBeNull();
  });
});
