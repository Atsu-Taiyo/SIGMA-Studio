// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { createTextShapeFromBlocks } from "@/components/editor/overlay-canvas/clipboard-overlay-payload";
import { parseMarkdownToTextFlowBlocks } from "@/lib/markdown-to-text-flow";
import { askOnce, Conversation, problemOf, readAccess } from "../../ai/ask";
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
    const conversation = new Conversation({ actorId: alice, about: { selection: "selection-1" }, system: "system", channel: side.channel,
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

describe("one question about some strokes of the note", () => {
  const writing = JSON.stringify({ strokes: [{ id: "stroke-1", data: "AAAA" }] }), system = "system";
  const start = (script: Parameters<typeof nativeSide>[0]) => {
    const side = nativeSide(script), stopper = new AbortController();
    return { side, stop: () => stopper.abort(), answer: askOnce("書き写して", { actorId: alice, about: { writing }, system, channel: side.channel }, stopper.signal),
      methods: () => side.calls.map(call => call.method) };
  };
  const account = (actorId: string | null) => window.dispatchEvent(new CustomEvent("sigma-account", { detail: { configured: true, user: actorId && { actorId } } }));

  it("sends the strokes and the words, and gives back the whole answer", async () => {
    const { side, answer } = start({ events: () => [{ text: "x" }, { text: "=2" }, { end: "done" }] });
    expect(await answer).toEqual({ answer: "x=2" });
    // Nothing else goes along: no picture, model or address, which only the app knows.
    expect(side.calls).toEqual([{ method: "aiAsk", actorId: alice, writing, request: expect.any(String), system, turns: [{ role: "user", text: "書き写して" }] }]);
  });

  it("tells how far a long answer has come, as one about a picture of the paper and the strokes together", async () => {
    const side = nativeSide({ events: () => [{ text: "READ" }, { text: "\n1: $x=2$" }, { end: "done" }] }), said: string[] = [], about = { selection: "picture-1", writing };
    expect(await askOnce("採点して", { actorId: alice, about, system, channel: side.channel, long: true }, new AbortController().signal, text => said.push(text))).toEqual({ answer: "READ\n1: $x=2$" });
    expect(said).toEqual(["READ", "READ\n1: $x=2$"]);
    expect(side.calls).toEqual([expect.objectContaining({ ...about, long: true })]);
  });

  it.each([
    ["the allowance is used up", { end: "refused", code: "USAGE_LIMIT_REACHED", resetsAt: "2026-12-29T03:00:00.000Z" }, { problem: "limit", resetsAt: Date.parse("2026-12-29T03:00:00.000Z") }],
    ["there is no network", { end: "failed", code: "NETWORK_UNAVAILABLE" }, { problem: "offline" }],
    ["the answer breaks off", { end: "interrupted" }, { problem: "failed" }],
  ])("tells why there is none when %s, and takes no part of one", async (_when, end, why) => {
    expect(await start({ events: () => [{ text: "x=" }, end] }).answer).toEqual({ state: "blocked", ...why });
  });
  it("tells why there is none when the app does not even send it", async () => {
    expect(await start({ refuse: "NETWORK_UNAVAILABLE" }).answer).toEqual({ state: "blocked", problem: "offline" });
  });

  it("ends without a word when it is stopped, and tells the app so", async () => {
    const { answer, stop, methods } = start({ events: () => [{ text: "x" }] });
    await tick();
    stop();
    expect(await answer).toBeUndefined();
    expect(methods()).toEqual(["aiAsk", "aiStop"]);
  });
  it("asks nothing when it is stopped already", async () => {
    const side = nativeSide();
    expect(await askOnce("書き写して", { actorId: alice, about: { writing }, system, channel: side.channel }, AbortSignal.abort())).toBeUndefined();
    expect(side.calls).toEqual([]);
  });

  it("ends when somebody else signs in, or nobody is signed in any more: the app sends no answer then", async () => {
    for (const other of ["00000000-0000-4000-8000-0000000000b2", null]) {
      const { answer, methods } = start({});
      account(alice);
      await tick();
      expect(methods()).toEqual(["aiAsk"]);
      account(other);
      expect(await answer).toBeUndefined();
      expect(methods()).toEqual(["aiAsk", "aiStop"]);
    }
  });
});

describe("pasting an answer into the note", () => {
  it("makes one box of editable text and math, as wide as asked, and tall enough for its lines", () => {
    const blocks = parseMarkdownToTextFlowBlocks("因数分解して $x=2,\\ 3$\n\n$$x^2-5x+6=(x-2)(x-3)$$", { requireMarkdownSyntax: false }) ?? [];
    const box = createTextShapeFromBlocks(blocks, 300)!;
    expect(box).toMatchObject({ type: "text", props: { w: 300 } });
    const json = JSON.stringify(box.props.blocks);
    expect(json).toContain("因数分解して");
    expect(json).toMatch(/"type":"mathInline"/);
    expect(json).toContain("x^2-5x+6=(x-2)(x-3)");
    const long = createTextShapeFromBlocks(parseMarkdownToTextFlowBlocks("あ".repeat(200), { requireMarkdownSyntax: false }) ?? [], 300)!;
    expect(long.props.h).toBeGreaterThan(box.props.h);
    expect(createTextShapeFromBlocks([], 300)).toBeNull();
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
