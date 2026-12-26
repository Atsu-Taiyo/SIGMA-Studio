import { describe, expect, it, vi } from "vitest";

import { backToBackCompositions, createCompositionClock, type ScheduledComposition } from "../../../../tests/helpers/composition-clock";
import {
  COMPOSITION_POLL_MS,
  COMPOSITION_SETTLE_MS,
  COMPOSITION_WAIT_LIMIT_MS,
  createDocumentReplacementGate,
  type DocumentReplacementReason,
} from "./document-replacement-gate";
import { documentReplacementLockExtensions } from "./use-document-replacement-gate";

/** 入口を、時刻を制御した時計で動かす。記録は「何を@時刻」で、変換中なら「(変換中)」が付く。 */
function harness(compositions: readonly ScheduledComposition[] = []) {
  const clock = createCompositionClock(compositions);
  const events: string[] = [];
  const record = (event: string) => { events.push(clock.stamp(event)); };
  const gate = createDocumentReplacementGate<string>({
    isComposing: clock.isComposing,
    flushPendingEdits: () => record("flush"),
    onLockChange: (reason) => record(`lock:${reason ?? "none"}`),
    announceRefusedInput: (reason) => record(`announce:${reason}`),
    announceAbandoned: (reason) => record(`abandoned:${reason}`),
    delay: clock.delay,
  });
  const capture = {
    save: vi.fn(async () => { record("save"); return true; }),
    setAside: vi.fn(async () => { record("set-aside"); return { fileId: "backup" }; }),
    replace: vi.fn((document: string) => { record(`replace:${document}`); }),
  };
  return { gate, events, capture, clock };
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
    expect(h.events).toEqual(["flush@0", "lock:open@0", "save@0", "replace:次の教材@0", "lock:none@0", "cleanup"]);
  });

  it("lets go when the work fails, and when it ends without replacing", async () => {
    const h = harness();
    await expect(h.gate.run("outsideChange", h.capture, async () => { throw new Error("読み込めません"); }))
      .rejects.toThrow("読み込めません");
    expect(h.gate.lockReason()).toBeNull();
    await h.gate.run("open", h.capture, async ({ save }) => save());
    expect(h.gate.lockReason()).toBeNull();
    expect(h.events).toEqual(["flush@0", "lock:outsideChange@0", "lock:none@0", "flush@0", "lock:open@0", "save@0", "lock:none@0"]);
  });

  it("checks for a conversion once input is refused, and waits for it to be confirmed with input accepted, so the confirmed text is captured", async () => {
    const h = harness([{ from: 0, to: 100 }]);
    await h.gate.run("deletedMaterial", h.capture, async ({ setAside, replace }) => {
      await setAside();
      replace("別の教材");
    });
    // 断った直後に変換中と分かったので断るのを解き、変換が終わって確定した文字が文書に入るのを待ってから断り直す。
    expect(h.events).toEqual([
      "flush@0(変換中)", "lock:deletedMaterial@0(変換中)", "lock:none@0(変換中)",
      `flush@${100 + COMPOSITION_SETTLE_MS}`, `lock:deletedMaterial@${100 + COMPOSITION_SETTLE_MS}`,
      `set-aside@${100 + COMPOSITION_SETTLE_MS}`, `replace:別の教材@${100 + COMPOSITION_SETTLE_MS}`, `lock:none@${100 + COMPOSITION_SETTLE_MS}`,
    ]);
  });

  it("does not replace while a conversion that started during the wait for the previous one is still going, and waits again (MISS.md R36)", async () => {
    // 1 つ目の変換が 100ms で終わり、確定した文字を待つ 60ms の間 (130ms) に次の変換が始まって 400ms まで続く。
    const h = harness([{ from: 0, to: 100 }, { from: 130, to: 400 }]);
    await h.gate.run("open", h.capture, async ({ save, replace }) => {
      await save();
      replace("次の教材");
    });
    const settledAfterSecond = Math.ceil((400 - 160) / COMPOSITION_POLL_MS) * COMPOSITION_POLL_MS + 160 + COMPOSITION_SETTLE_MS;
    expect(h.events.filter((event) => !event.startsWith("flush"))).toEqual([
      "lock:open@0(変換中)", "lock:none@0(変換中)",
      "lock:open@160(変換中)", "lock:none@160(変換中)",
      `lock:open@${settledAfterSecond}`, `save@${settledAfterSecond}`, `replace:次の教材@${settledAfterSecond}`, `lock:none@${settledAfterSecond}`,
    ]);
    expect(h.events.filter((event) => event.endsWith("(変換中)") && !event.startsWith("lock:") && !event.startsWith("flush"))).toEqual([]);
  });

  it("gives up without replacing, and says so, when a conversion goes on past the limit", async () => {
    const h = harness([{ from: 0, to: Infinity }]);
    const work = vi.fn(async () => "差し替えた");
    await expect(h.gate.run("open", h.capture, work)).resolves.toBeUndefined();
    expect(work).not.toHaveBeenCalled();
    expect(h.capture.save).not.toHaveBeenCalled();
    expect(h.capture.replace).not.toHaveBeenCalled();
    expect(h.gate.lockReason()).toBeNull();
    expect(h.events.at(-1)).toBe(`abandoned:open@${COMPOSITION_WAIT_LIMIT_MS}(変換中)`);
    expect(h.events.filter((event) => event.startsWith("lock:"))).toEqual(["lock:open@0(変換中)", "lock:none@0(変換中)"]);

    // AI の承認・取り消しの入口も、同じようにあきらめて知らせる。
    const ai = harness([{ from: 0, to: Infinity }]);
    await expect(ai.gate.enter("aiEdit")).resolves.toBeNull();
    expect(ai.gate.lockReason()).toBeNull();
    expect(ai.events.at(-1)).toBe(`abandoned:aiEdit@${COMPOSITION_WAIT_LIMIT_MS}(変換中)`);
  });

  it("bounds the waiting again, giving up when each wait for confirmed text is caught by the next conversion", async () => {
    const h = harness(backToBackCompositions(1_000));
    const work = vi.fn(async () => undefined);
    await h.gate.run("outsideChange", h.capture, work);
    expect(work).not.toHaveBeenCalled();
    expect(h.capture.replace).not.toHaveBeenCalled();
    expect(h.gate.lockReason()).toBeNull();
    expect(h.events.at(-1)).toMatch(/^abandoned:outsideChange@\d+\(変換中\)$/u);
    expect(h.clock.now()).toBeGreaterThanOrEqual(COMPOSITION_WAIT_LIMIT_MS);
    expect(h.clock.now()).toBeLessThan(COMPOSITION_WAIT_LIMIT_MS + COMPOSITION_POLL_MS + COMPOSITION_SETTLE_MS);
  });

  it("announces refused input after the replacement, once, in the words of the replacement that refused it", async () => {
    const h = harness();
    await h.gate.run("outsideChange", h.capture, async ({ replace }) => {
      h.gate.noteRefusedInput();
      h.gate.noteRefusedInput();
      replace("外部で書き換えた本文");
      h.events.push("cleanup");
    });
    expect(h.events).toEqual(["flush@0", "lock:outsideChange@0", "replace:外部で書き換えた本文@0", "lock:none@0", "cleanup", "announce:outsideChange@0"]);

    const quiet = harness();
    await quiet.gate.run("open", quiet.capture, async ({ replace }) => { replace("次の教材"); });
    expect(quiet.events.some((event) => event.startsWith("announce:"))).toBe(false);
  });

  it("keeps refusing while any overlapping replacement still holds, and announces to each one that saw the refusal", async () => {
    const h = harness();
    const closing = await h.gate.enter("open");
    const outside = await h.gate.enter("outsideChange");
    if (!closing || !outside) throw new Error("入口に入れませんでした");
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
      "flush@0", "lock:open@0", "flush@0", "lock:outsideChange@0",
      "lock:open@0", "announce:outsideChange@0", "lock:none@0", "announce:open@0",
    ]);
  });

  it("keeps strokes instead of refusing them, and writes them in order once the new document is in (MISS.md R41)", async () => {
    const h = harness();
    const stroke = (name: string) => h.gate.keepUntilAccepting(() => { h.events.push(`${name}:${h.gate.lockReason() ?? "none"}`); });
    await h.gate.run("outsideChange", h.capture, async ({ setAside, replace }) => {
      stroke("1本目");
      await setAside();
      stroke("2本目");
      replace("外で書き換えた教材");
      h.events.push("cleanup");
    });
    expect(h.events).toEqual([
      "flush@0", "lock:outsideChange@0", "set-aside@0", "replace:外で書き換えた教材@0", "lock:none@0", "1本目:none", "2本目:none", "cleanup",
    ]);
  });

  it("writes the kept strokes when nothing was replaced after all, and only after every overlapping replacement", async () => {
    const h = harness();
    const write = vi.fn();
    await expect(h.gate.run("outsideChange", h.capture, async () => {
      h.gate.keepUntilAccepting(write);
      throw new Error("読み込めません");
    })).rejects.toThrow("読み込めません");
    expect(write).toHaveBeenCalledTimes(1);

    const first = await h.gate.enter("outsideChange"), second = await h.gate.enter("outsideChange");
    h.gate.keepUntilAccepting(write);
    first!.finish();
    expect(write).toHaveBeenCalledTimes(1);
    second!.landed();
    expect(write).toHaveBeenCalledTimes(2);
    second!.finish();
    expect(write).toHaveBeenCalledTimes(2);
  });

  it("takes over a stop that the material has made already: at once, also during a conversion, with refused input told and strokes kept (MISS.md R44)", () => {
    const h = harness([{ from: 0, to: Infinity }]);
    const hold = h.gate.hold("outsideChange");
    expect(h.gate.lockReason()).toBe("outsideChange");
    h.gate.noteRefusedInput();
    h.gate.keepUntilAccepting(() => { h.events.push(`1本目:${h.gate.lockReason() ?? "none"}`); });
    // 続けて止まったら、新しいほうが終わるまで断る。
    const next = h.gate.hold("outsideChange");
    hold.landed();
    hold.finish();
    expect(h.gate.lockReason()).toBe("outsideChange");
    next.landed();
    next.finish();
    expect(h.gate.lockReason()).toBeNull();
    expect(h.events).toEqual(["lock:outsideChange@0(変換中)", "announce:outsideChange@0(変換中)", "lock:none@0(変換中)", "1本目:none"]);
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
