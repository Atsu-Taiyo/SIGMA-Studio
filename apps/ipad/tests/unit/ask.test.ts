// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { createBlankDocument } from "@/lib/blank-document";
import { insertAnswer, isRuledAt, padBlocks, ruledSpacing } from "@/lib/notebook";
import { parseMarkdownToTextFlowBlocks } from "@/lib/markdown-to-text-flow";
import { Conversation, problemOf, readAccess } from "../../ai/ask";
import { choicesFor } from "../../ai/choices";

// Run from apps/desktop: pnpm exec vitest run --root ../ipad --config "$PWD/vitest.config.ts" tests/unit
const alice = "00000000-0000-4000-8000-0000000000a1";
const signedIn = { ai: true, user: { actorId: alice } };
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

/** What `SigmaAIRelay.swift` does, scripted: answers `aiUsage`, and streams `sigma-ai` events for `aiAsk`. */
function nativeSide(script: { usage?: unknown; refuse?: string; events?: (request: string) => object[] } = {}) {
  const calls: Record<string, unknown>[] = [];
  const channel = {
    async postMessage(message: Record<string, unknown>) {
      calls.push(message);
      if (message.method === "aiUsage") {
        if (script.refuse) throw new Error(script.refuse);
        return script.usage ?? { status: 200, body: JSON.stringify({ plan: "pro", included: true, weekly: { usedRatio: .2, resetsAt: null, reached: false } }) };
      }
      if (message.method === "aiAsk") {
        if (script.refuse) throw new Error(script.refuse);
        const request = message.request as string;
        setTimeout(() => { for (const detail of script.events?.(request) ?? []) window.dispatchEvent(new CustomEvent("sigma-ai", { detail: { request, ...detail } })); }, 0);
      }
      return null;
    },
  };
  return { channel, calls };
}

describe("SIGMA AI access", () => {
  it("tells who may ask", async () => {
    expect(await readAccess({ ai: true, user: null }, nativeSide().channel)).toEqual({ state: "blocked", problem: "signedOut" });
    expect(await readAccess({ ai: false, user: signedIn.user }, nativeSide().channel)).toEqual({ state: "blocked", problem: "unavailable" });
    expect(await readAccess(signedIn, nativeSide().channel)).toEqual({ state: "ready" });
    expect(await readAccess(signedIn, nativeSide({ usage: { status: 200, body: JSON.stringify({ plan: "free", included: false, weekly: null }) } }).channel))
      .toEqual({ state: "blocked", problem: "proRequired" });
    expect(await readAccess(signedIn, nativeSide({ usage: { status: 200, body: JSON.stringify({ plan: "pro", included: true,
      weekly: { usedRatio: 1, resetsAt: "2026-12-29T03:00:00.000Z", reached: true } }) } }).channel))
      .toEqual({ state: "blocked", problem: "limit", resetsAt: Date.parse("2026-12-29T03:00:00.000Z") });
    expect(await readAccess(signedIn, nativeSide({ usage: { status: 401, code: "UNAUTHORIZED" } }).channel)).toEqual({ state: "blocked", problem: "expired" });
    expect(await readAccess(signedIn, nativeSide({ refuse: "NETWORK_UNAVAILABLE" }).channel)).toEqual({ state: "blocked", problem: "offline" });
    expect(problemOf("SOMETHING_ELSE")).toBe("failed");
  });
});

describe("a conversation about a selection", () => {
  const start = (script: Parameters<typeof nativeSide>[0]) => {
    const side = nativeSide(script);
    const changes: string[] = [];
    const conversation = new Conversation({ actorId: alice, selection: "selection-1", system: "system", channel: side.channel,
      changed: () => changes.push(conversation.turns.map(turn => `${turn.role}:${turn.text}:${turn.status ?? ""}`).join("|")) });
    return { conversation, side, changes };
  };

  it("shows the answer as it arrives, then asks again with the history", async () => {
    const { conversation, side, changes } = start({ events: () => [{ text: "$x" }, { text: "=2$" }, { end: "done" }] });
    await conversation.ask("  解き方を教えて ");
    expect(conversation.busy).toBe(true);
    await tick(); await tick();
    expect(changes).toContain("user:解き方を教えて:|assistant:$x:streaming");
    expect(conversation.turns).toEqual([{ role: "user", text: "解き方を教えて" }, { role: "assistant", text: "$x=2$", status: "done" }]);
    expect(conversation.busy).toBe(false);
    await conversation.ask("なぜ？");
    expect(side.calls.at(-1)).toMatchObject({ method: "aiAsk", actorId: alice, selection: "selection-1", system: "system",
      turns: [{ role: "user", text: "解き方を教えて" }, { role: "assistant", text: "$x=2$" }, { role: "user", text: "なぜ？" }] });
    // The page sends words only: no picture, model, address or sign-in.
    expect(JSON.stringify(side.calls)).not.toMatch(/image|model|http|Bearer|token/i);
    conversation.close();
  });

  it("keeps the tools an answer called, and sends them back with what came of them", async () => {
    const call = { id: "call_1", name: "insert_graph", arguments: "{\"curves\":[]}" };
    const { conversation, side } = start({ events: () => [{ building: true }, { calls: [call] }, { end: "done" }] });
    const tools = [{ type: "function" as const, function: { name: "insert_graph" as const, description: "d", parameters: {} } }];
    (conversation as unknown as { options: { tools: unknown } }).options.tools = tools;
    await conversation.ask("グラフにする");
    expect(side.calls.at(-1)).toMatchObject({ tools });
    await tick(); await tick();
    // An answer of a call alone, without words, is an answer.
    expect(conversation.turns.at(-1)).toEqual({ role: "assistant", text: "", status: "done", calls: [call] });
    conversation.turns.at(-1)!.results = [{ id: "call_1", text: "Added to the note by the person." }];
    await conversation.ask("頂点は？");
    expect((side.calls.at(-1) as { turns: unknown[] }).turns[1]).toEqual({ role: "assistant", text: "", calls: [call],
      results: [{ id: "call_1", text: "Added to the note by the person." }] });
    conversation.close();
  });

  it("keeps a cut-off answer and offers it again", async () => {
    const { conversation, side } = start({ events: () => [{ text: "途中まで" }, { end: "interrupted" }] });
    await conversation.ask("解き方を教えて");
    await tick(); await tick();
    expect(conversation.turns.at(-1)).toEqual({ role: "assistant", text: "途中まで", status: "interrupted" });
    expect(conversation.problem).toBeUndefined();
    conversation.retry();
    await tick();
    expect(side.calls.filter(call => call.method === "aiAsk").at(-1)).toMatchObject({ turns: [{ role: "user", text: "解き方を教えて" }] });
    conversation.close();
  });

  it("says why nothing came, and leaves the question out of the next one", async () => {
    const { conversation, side } = start({ events: () => [{ end: "refused", status: 402, code: "USAGE_LIMIT_REACHED", resetsAt: "2026-12-29T03:00:00.000Z" }] });
    await conversation.ask("解き方を教えて");
    await tick(); await tick();
    expect(conversation.problem).toEqual({ state: "blocked", problem: "limit", resetsAt: Date.parse("2026-12-29T03:00:00.000Z") });
    expect(conversation.turns).toEqual([{ role: "user", text: "解き方を教えて" }]);
    await conversation.ask("ヒントだけ");
    expect(side.calls.at(-1)).toMatchObject({ turns: [{ role: "user", text: "ヒントだけ" }] });
    conversation.close();
  });

  it("reports a refusal from this side (offline, signed out, selection gone)", async () => {
    for (const [code, problem] of [["NETWORK_UNAVAILABLE", "offline"], ["AUTH_REQUIRED", "expired"], ["SELECTION_GONE", "selectionGone"]] as const) {
      const { conversation } = start({ refuse: code });
      await conversation.ask("質問");
      expect(conversation.problem).toMatchObject({ problem });
      expect(conversation.busy).toBe(false);
      conversation.close();
    }
  });

  it("stops: the words already shown stay, later ones are dropped", async () => {
    const { conversation, side } = start({ events: () => [{ text: "はじめ" }] });
    await conversation.ask("解き方を教えて");
    await tick(); await tick();
    conversation.stop();
    expect(side.calls.at(-1)).toMatchObject({ method: "aiStop" });
    window.dispatchEvent(new CustomEvent("sigma-ai", { detail: { request: side.calls[0].request, text: "あと" } }));
    expect(conversation.turns.at(-1)).toEqual({ role: "assistant", text: "はじめ", status: "stopped" });
    conversation.close();
  });
});

describe("pasting an answer into the note", () => {
  it("adds editable text and math under the selection", () => {
    const doc = createBlankDocument("note");
    const first = doc.content[0].id;
    const blocks = parseMarkdownToTextFlowBlocks("因数分解して $x=2,\\ 3$\n\n$$x^2-5x+6=(x-2)(x-3)$$", { requireMarkdownSyntax: false }) ?? [];
    const next = insertAnswer(doc, first, blocks, 120);
    expect(next.content[0].id).toBe(first);
    expect(next.content[1]).toMatchObject({ type: "paragraph", children: [], spaceAfterPx: 120 });
    const json = JSON.stringify(next.content.slice(2));
    expect(json).toContain("因数分解して");
    expect(json).toMatch(/"type":"mathInline"/);
    expect(json).toContain("x^2-5x+6=(x-2)(x-3)");
    expect(insertAnswer(doc, first, blocks).content).toHaveLength(doc.content.length + blocks.length);
    expect(insertAnswer(doc, "missing", blocks)).toBe(doc);
    expect(insertAnswer(doc, first, [])).toBe(doc);
  });

  it("keeps an empty line above the answer on ruled paper, to move it onto the rules", () => {
    const doc = createBlankDocument("note");
    const next = insertAnswer(doc, doc.content[0].id, [{ id: "p_answer", type: "paragraph", children: [] }], 0, { spacer: true, spacerId: "p_space" });
    expect(next.content.slice(1).map(b => b.id)).toEqual(["p_space", "p_answer"]);
    expect(next.content[1]).toMatchObject({ spaceAfterPx: 0 });
  });

  it("knows ruled paper, sheet by sheet", () => {
    const doc = createBlankDocument("note");
    const first = doc.content[0].id;
    const ruled = { ...doc, pageLayout: { ...doc.pageLayout!, background: "lines" as const } };
    expect(isRuledAt(doc, first)).toBe(false);
    expect(isRuledAt(ruled, first)).toBe(true);
    const content = [...doc.content, { id: "p_two", type: "paragraph" as const, children: [] }];
    const mixed = { ...ruled, content, pageLayout: { ...ruled.pageLayout, sections: [
      { id: "s1", startBlockId: first }, { id: "s2", startBlockId: "p_two", background: "grid" as const }] } };
    expect(isRuledAt(mixed, first)).toBe(true);
    expect(isRuledAt(mixed, "p_two")).toBe(false);
  });

  it("starts every block on a rule, and gives a fraction two rules with itself in their middle", () => {
    // Rules every 32px; sheets every 1000px. An empty line from 300, then two lines of one rule each.
    expect(ruledSpacing([{ top: 300 }, { top: 330 }, { top: 362 }], 394, 1000, 32)).toEqual([22, 0, 0]);
    // Off by a pixel or two is left as it is.
    expect(ruledSpacing([{ top: 0 }, { top: 33 }], 66, 1000, 32)).toEqual([0, 0]);
    // A fraction (28px of math in a 32px line): two rules, the space above going under the block before.
    const extra = ruledSpacing([{ top: 0 }, { top: 32, math: { top: 34, bottom: 62 } }], 64, 1000, 32);
    expect(extra).toEqual([16, 16]);
    // The next sheet starts its rules again from its own top.
    expect(ruledSpacing([{ top: 980 }], 1010, 1000, 32)).toEqual([22]);
  });

  it("pads only the blocks it names", () => {
    const doc = createBlankDocument("note");
    const id = doc.content[0].id;
    expect(padBlocks(doc, new Map([[id, 0]]))).toBe(doc);
    expect(padBlocks(doc, new Map([[id, 12]])).content[0]).toMatchObject({ spaceAfterPx: 12 });
    expect(padBlocks(doc, new Map([[id, 999]])).content[0]).toMatchObject({ spaceAfterPx: 400 });
  });
});

describe("the requests offered first", () => {
  it("fit what the selection seems to hold, four at most", () => {
    expect(choicesFor(undefined)).toEqual(["solve", "hint", "mistakes"]);
    expect(choicesFor("y=x²-2x")).toEqual(["solve", "graph", "formula", "hint"]);
    expect(choicesFor("AB=3cm, ∠B=90°")).toEqual(["solve", "figure", "formula", "hint"]);
    expect(choicesFor("x²-5x+6=0")).toEqual(["solve", "formula", "hint", "mistakes"]);
    expect(choicesFor("今日のまとめ")).toEqual(["solve", "hint", "mistakes"]);
    // Nothing that cannot go into the note.
    expect(choicesFor("y=x²-2x", { insert: false })).toEqual(["solve", "hint", "mistakes"]);
  });
});
