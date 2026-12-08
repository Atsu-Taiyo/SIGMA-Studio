import { describe, expect, it, vi } from "vitest";

import {
  COMPOSITION_POLL_MS,
  COMPOSITION_SETTLE_MS,
  COMPOSITION_WAIT_LIMIT_MS,
  createDocumentReplacementGate,
  type DocumentReplacementReason,
} from "./document-replacement-gate";
import { documentReplacementLockExtensions } from "./use-document-replacement-gate";

function harness(options: { composing?: () => boolean } = {}) {
  const events: string[] = [];
  const delays: number[] = [];
  let composing = options.composing ?? (() => false);
  const gate = createDocumentReplacementGate<string>({
    isComposing: () => composing(),
    flushPendingEdits: () => { events.push("flush"); },
    onLockChange: (reason) => { events.push(`lock:${reason ?? "none"}`); },
    announceRefusedInput: (reason) => { events.push(`announce:${reason}`); },
    delay: async (milliseconds) => {
      delays.push(milliseconds);
      events.push(`wait:${milliseconds}`);
    },
  });
  const capture = {
    save: vi.fn(async () => { events.push("save"); return true; }),
    setAside: vi.fn(async () => { events.push("set-aside"); return { fileId: "backup" }; }),
    replace: vi.fn((document: string) => { events.push(`replace:${document}`); }),
  };
  return {
    gate, events, delays, capture,
    setComposing: (next: () => boolean) => { composing = next; },
  };
}

describe("document replacement gate", () => {
  it("flushes the delayed edits, refuses input, captures the unsaved edit, and accepts input again as soon as the new document is in", async () => {
    const h = harness();
    let lockDuringCapture: DocumentReplacementReason | null = null;
    await h.gate.run("open", h.capture, async ({ save, replace }) => {
      lockDuringCapture = h.gate.lockReason();
      expect(await save()).toBe(true);
      replace("次の教材");
      expect(h.gate.lockReason()).toBeNull();
      h.events.push("cleanup");
    });
    expect(lockDuringCapture).toBe("open");
    expect(h.events).toEqual(["flush", "lock:open", "save", "replace:次の教材", "lock:none", "cleanup"]);
  });

  it("lets go when the work fails, and when it ends without replacing", async () => {
    const h = harness();
    await expect(h.gate.run("outsideChange", h.capture, async () => { throw new Error("読み込めません"); }))
      .rejects.toThrow("読み込めません");
    expect(h.gate.lockReason()).toBeNull();
    await h.gate.run("open", h.capture, async ({ save }) => save());
    expect(h.gate.lockReason()).toBeNull();
    expect(h.events).toEqual(["flush", "lock:outsideChange", "lock:none", "flush", "lock:open", "save", "lock:none"]);
  });

  it("waits for the IME conversion to be confirmed, and for the editor to take the confirmed text, before refusing input", async () => {
    let polls = 0;
    const h = harness({ composing: () => { polls += 1; return polls < 4; } });
    await h.gate.run("deletedMaterial", h.capture, async ({ setAside, replace }) => {
      await setAside();
      replace("別の教材");
    });
    expect(h.events).toEqual([
      `wait:${COMPOSITION_POLL_MS}`, `wait:${COMPOSITION_POLL_MS}`,
      `wait:${COMPOSITION_SETTLE_MS}`,
      "flush", "lock:deletedMaterial", "set-aside", "replace:別の教材", "lock:none",
    ]);
  });

  it("stops waiting for a conversion that never ends, so the replacement is not held forever", async () => {
    const h = harness({ composing: () => true });
    await h.gate.settle();
    const polled = h.delays.filter((milliseconds) => milliseconds === COMPOSITION_POLL_MS).length;
    expect(polled).toBe(COMPOSITION_WAIT_LIMIT_MS / COMPOSITION_POLL_MS);
    expect(h.events.at(-1)).toBe("flush");
    expect(h.gate.lockReason()).toBeNull();
  });

  it("announces refused input after the replacement, once, in the words of the replacement that refused it", async () => {
    const h = harness();
    await h.gate.run("outsideChange", h.capture, async ({ replace }) => {
      h.gate.noteRefusedInput();
      h.gate.noteRefusedInput();
      replace("外部で書き換えた本文");
      h.events.push("cleanup");
    });
    expect(h.events).toEqual(["flush", "lock:outsideChange", "replace:外部で書き換えた本文", "lock:none", "cleanup", "announce:outsideChange"]);

    const quiet = harness();
    await quiet.gate.run("open", quiet.capture, async ({ replace }) => { replace("次の教材"); });
    expect(quiet.events.some((event) => event.startsWith("announce:"))).toBe(false);
  });

  it("keeps refusing while any overlapping replacement still holds, and announces to each one that saw the refusal", async () => {
    const h = harness();
    const closing = await h.gate.enter("open");
    const outside = await h.gate.enter("outsideChange");
    expect(h.gate.lockReason()).toBe("outsideChange");
    h.gate.noteRefusedInput();
    outside.landed();
    expect(h.gate.lockReason()).toBe("open");
    outside.finish();
    closing.landed();
    expect(h.gate.lockReason()).toBeNull();
    closing.finish();
    closing.finish();
    expect(h.events).toEqual([
      "flush", "lock:open", "flush", "lock:outsideChange",
      "lock:open", "announce:outsideChange", "lock:none", "announce:open",
    ]);
  });

  it("settles without refusing input, for decisions made before choosing to replace", async () => {
    let polls = 0;
    const h = harness({ composing: () => { polls += 1; return polls < 3; } });
    await h.gate.settle();
    expect(h.events).toEqual([`wait:${COMPOSITION_POLL_MS}`, `wait:${COMPOSITION_SETTLE_MS}`, "flush"]);
    expect(h.gate.lockReason()).toBeNull();
  });
});

describe("document replacement lock extension", () => {
  it("refuses input in every block in place, with the replacement's message, and reports each refusal to the gate", () => {
    const onRefused = vi.fn();
    const extensions = documentReplacementLockExtensions("教材を開いている間の入力は取り込まれませんでした。", onRefused);
    expect(extensions.textFlowEditPolicy?.guards).toEqual([]);
    expect(extensions.textFlowEditPolicy?.lockAll).toMatchObject({
      guardId: "document-replacement-in-progress",
      blockedMessage: "教材を開いている間の入力は取り込まれませんでした。",
      highlight: false,
      refusesInputInPlace: true,
    });
    extensions.textFlowEditPolicy?.lockAll?.onRefused?.();
    expect(onRefused).toHaveBeenCalledTimes(1);
    expect(extensions.auxiliarySurfaceExtensions?.textFlowEditPolicy?.lockAll?.guardId).toBe("document-replacement-in-progress");
  });
});
