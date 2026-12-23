import { expect, type Page } from "@playwright/test";
import { button, line, pencil, ready, sample, text } from "./notebook";

/** The page of the iPad app with SIGMA AI answered as the relay would: shared by ask.spec.ts and corpus.spec.ts. */
export const alice = "00000000-0000-4000-8000-0000000000a1";
/** A 1×1 picture: what the native side sends when the lasso is only a dot. */
export const DOT = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";

/**
 * Both native bridges: `notebook` records what the page asks for, and `sigmaShared` answers like
 * `SigmaAIRelay.swift` over a gateway that is signed in and on Pro. Each answer arrives in pieces.
 */
export const PRO = { plan: "pro", included: true, weekly: { usedRatio: .1, resetsAt: null, reached: false } };
/** Answers that make a part for the note: a few words, then one tool call. */
export const CALLS: Record<string, { text: string; name: string; arguments: object }> = {
  graph: { text: "読み取った式: $y=x^2-2x$。グラフにします。", name: "insert_graph",
    arguments: { curves: [{ id: "f", expr: "x^2-2*x" }], graphViewBox: { xMin: "-1", xMax: "3", yMin: "-2", yMax: "4" } } },
  figure: { text: "直角三角形 ABC を図にします。", name: "insert_shape",
    arguments: { kind: "polyline", closed: true, points: [{ x: 0, y: 0 }, { x: 0, y: 114 }, { x: 152, y: 114 }],
      vertexLabels: ["A", "B", "C"], sideLabels: ["3cm", "4cm", null], angleLabels: [null, "90°", null] } },
  table: { text: "増減表にします。", name: "insert_table",
    arguments: { kind: "variation", criticalPoints: ["1"], intervalSigns: ["-", "+"], trends: ["down", "up"], criticalValues: ["-1"] } },
  formula: { text: "数式にします。", name: "insert_content", arguments: { markdown: "$$x=\\frac{-b\\pm\\sqrt{b^2-4ac}}{2a}$$" } },
};
export type Call = { text: string; name: string; arguments: object };
export async function open(page: Page, usage: object = PRO, { ruled = false, tool }: { ruled?: boolean; tool?: string | Call } = {}) {
  await page.addInitScript(([actorId, usageBody, call]) => {
    const sent: Record<string, unknown>[] = [];
    const answer = ["この式は $x^2-5x+6=0$ の形なので、", "因数分解します。\n\n$$x^2-5x+6=(x-2)(x-3)$$\n\n$$x=\\frac{5\\pm 1}{2}$$\n\n", "**答え** $x=2,\\ 3$\n"];
    Object.assign(window, { sent, webkit: { messageHandlers: {
      notebook: { postMessage: (message: Record<string, unknown>) => sent.push(message) },
      sigmaShared: { postMessage: async (message: Record<string, unknown>) => {
        sent.push(message);
        if (message.method === "account") return { configured: true, ai: true, user: { actorId, email: "alice@example.test", displayName: "alice" } };
        if (message.method === "journalList") return [];
        if (message.method === "aiUsage") return { status: 200, body: usageBody };
        if (message.method === "aiAsk" && call && !(message.turns as { calls?: unknown }[]).some(turn => turn.calls)) {
          const request = message.request, made = JSON.parse(call) as { text: string; name: string; arguments: object };
          const send = (detail: object, at: number) => setTimeout(() => window.dispatchEvent(new CustomEvent("sigma-ai", { detail: { request, ...detail } })), at);
          send({ text: made.text }, 200);
          send({ building: true }, 400);
          send({ calls: [{ id: "call_1", name: made.name, arguments: JSON.stringify(made.arguments) }] }, 900);
          send({ end: "done" }, 950);
          return null;
        }
        if (message.method === "aiAsk") {
          const request = message.request;
          answer.forEach((piece, index) => setTimeout(() => window.dispatchEvent(new CustomEvent("sigma-ai", { detail: { request, text: piece } })), 300 + index * 700));
          setTimeout(() => window.dispatchEvent(new CustomEvent("sigma-ai", { detail: { request, end: "done" } })), 300 + answer.length * 700);
        }
        return null;
      } },
    } } });
  }, [alice, JSON.stringify(usage), tool ? JSON.stringify(typeof tool === "string" ? CALLS[tool] : tool) : ""] as const);
  await page.goto("/");
  await page.waitForFunction(() => (window as unknown as { sent: { action: string }[] }).sent.some(m => m.action === "ready"));
  await page.evaluate(detail => window.dispatchEvent(new CustomEvent("sigma-open", { detail })),
    { json: JSON.stringify(paper(sample([text("p_a", "二次方程式を解く。")], [], "2.1"), ruled)), name: "ノート", session: "s" });
  await ready(page);
}
/** A4 paper, ruled or plain. */
function paper(doc: ReturnType<typeof sample>, ruled: boolean) {
  return { ...doc, pageLayout: { preset: "A4", orientation: "portrait", pageSize: { widthMm: 210, heightMm: 297 },
    marginsMm: { top: 18, right: 17, bottom: 18, left: 17 }, flow: { type: "columns", columnCount: 1, columnGapMm: 8 },
    ...(ruled && { background: "lines" }) } };
}
export const sent = (page: Page, key: "action" | "method", value: string) => page.evaluate(([k, v]) =>
  (window as unknown as { sent: Record<string, unknown>[] }).sent.filter(m => m[k] === v), [key, value] as const);

/** Writes on the page, circles it with the lasso and asks: the app answers with the selection's picture. */
/** Writes two lines and goes around them with the lasso. */
export async function lassoLines(page: Page) {
  await pencil(page, line(200, 420, 360, 420));
  await pencil(page, line(200, 450, 330, 450));
  await button(page, "なげなわ").click();
  await page.evaluate(points => {
    const target = document.elementFromPoint(points[0][0], points[0][1])!;
    Element.prototype.setPointerCapture = () => {};
    const send = (name: string, [clientX, clientY]: number[]) => target.dispatchEvent(new PointerEvent(name,
      { pointerId: 31, pointerType: "pen", clientX, clientY, bubbles: true, cancelable: true, isPrimary: true, button: 0, buttons: 1, pressure: .5 }));
    send("pointerdown", points[0]);
    for (const p of points.slice(1)) send("pointermove", p);
    send("pointerup", points.at(-1)!);
  }, [[180, 390], [390, 390], [390, 480], [180, 480], [180, 392]]);
}
/** Asks about what is chosen: the app hands over its picture, and the panel opens. */
export async function askChosen(page: Page, picture?: string) {
  await button(page, "SIGMA AI に質問").click();
  await expect.poll(async () => (await sent(page, "action", "question")).length).toBe(1);
  await page.evaluate(image => {
    if (!image) {
      // Like the native picture of the selection: the two strokes on white, at the screen's scale.
      const canvas = Object.assign(document.createElement("canvas"), { width: 420, height: 180 });
      const g = canvas.getContext("2d")!;
      g.fillStyle = "#fff"; g.fillRect(0, 0, 420, 180);
      g.strokeStyle = "#1e293b"; g.lineWidth = 6; g.lineCap = "round";
      g.beginPath(); g.moveTo(40, 60); g.lineTo(360, 60); g.moveTo(40, 120); g.lineTo(300, 120); g.stroke();
      image = canvas.toDataURL("image/png");
    }
    // Like the app: the page shows its bars again once the picture is taken, then the question opens.
    window.dispatchEvent(new CustomEvent("sigma-picture-taken", { detail: {} }));
    window.dispatchEvent(new CustomEvent("sigma-question", { detail: { id: "selection-1", image, available: false } }));
  }, picture);
  return page.getByRole("dialog", { name: "SIGMA AI に質問" });
}
export async function ask(page: Page, picture?: string) {
  await lassoLines(page);
  return askChosen(page, picture);
}

