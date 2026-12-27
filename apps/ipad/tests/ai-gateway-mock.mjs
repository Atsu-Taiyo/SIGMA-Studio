// A stand-in for SIGMA AI's gateway (apps/web/ai-gateway) on this Mac, for the simulator only. It answers like
// the gateway does and never reaches a model. The scenario is the first argument or the file `scenario` beside the
// log (written by the runner between questions): answer, slow, cut, limit (used up
// before asking), limit-late (used up by this question), pro, expired, and answers that make a part for the note
// with the tools (graph, figure, table, formula) or ask first because the writing cannot be read (unreadable). `convert`
// writes down a formula, as 「数式に変換」 asks for it, and `grade` finds the first row of an answer wrong, as 「採点」 does.
// The pictures of the last question are kept as `picture.png`, `picture-2.png` and so on.
//   node apps/ipad/tests/ai-gateway-mock.mjs [port] [state-dir]
// Point a Debug build at it with SIGMA_AI_GATEWAY_URL=http://127.0.0.1:<port>/v1.
import { createServer } from "node:http";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const port = Number(process.argv[2] ?? 8799);
const dir = process.argv[3] ?? join(process.cwd(), "tmp", "ai-gateway-mock");
mkdirSync(dir, { recursive: true });
const scenario = () => existsSync(join(dir, "scenario")) ? readFileSync(join(dir, "scenario"), "utf8").trim() : "answer";
const log = entry => appendFileSync(join(dir, "requests.jsonl"), JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n");
const resetsAt = () => new Date(Date.now() + 3 * 86_400_000).toISOString();
const fail = (response, status, code, extra = {}) => {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify({ error: { code, message: code, ...extra } }));
};
const ANSWER = [
  "この式は $x^2-5x+6=0$ の形なので、因数分解します。\n\n",
  "$$x^2-5x+6=(x-2)(x-3)$$\n\n",
  "したがって $x-2=0$ または $x-3=0$ で、\n\n",
  "**答え** $x=2,\\ 3$\n",
];

/** The TeX of a formula alone. */
const COPIED = ["x=\\frac{-b\\pm", "\\sqrt{b^2-4ac}}{2a}"];

/** What is told of an answer to $2x+1=7$ in two rows, in the form `grade.ts` asks for. */
const GRADED = [
  "READ\n1: $2x=8$\n2: $x=4$\n",
  "SOLVE\n$2x=6$ より $x=3$\n",
  "CHECK\n1 NG\n2 CARRIED\nRESULT wrong\n",
  "SUMMARY 移項の考え方は合っています。移項したときの符号だけが違います。\nFINDING 1 sign\n",
  "WHAT 左辺の $+1$ を移項して $2x=7+1=8$ としています。\nWHY 移項すると符号が変わるので、右辺は $7-1$ になります。\n",
  "HINT 両辺から $1$ を引くと、右辺はいくつになりますか。\nFIX $2x=6$\nEND\n",
];

/** Answers that call a tool: the words first, then the call, sent in pieces as a model sends it. */
const TOOL_ANSWERS = {
  graph: ["読み取った式: $y=x^2-2x$、範囲は $-1 \\le x \\le 3$ です。グラフにします。\n", { name: "insert_graph", arguments: {
    curves: [{ id: "f", expr: "x^2-2*x" }], graphViewBox: { xMin: "-1", xMax: "3", yMin: "-2", yMax: "4" }, axes: { xLabel: "x", yLabel: "y" } } }],
  figure: ["読み取った内容: 直角三角形 ABC、$AB=3$cm、$BC=4$cm、$\\angle B=90^\\circ$ です。図にします。\n", { name: "insert_shape", arguments: {
    kind: "polyline", closed: true, points: [{ x: 0, y: 0 }, { x: 0, y: 114 }, { x: 152, y: 114 }],
    vertexLabels: ["A", "B", "C"], sideLabels: ["3cm", "4cm", null], angleLabels: [null, "90°", null] } }],
  table: ["増減表にします。\n", { name: "insert_table", arguments: {
    kind: "variation", criticalPoints: ["1"], intervalSigns: ["-", "+"], trends: ["down", "up"], criticalValues: ["-1"] } }],
  formula: ["読み取った式を数式にします。\n", { name: "insert_content", arguments: { markdown: "$$x=\\frac{-b\\pm\\sqrt{b^2-4ac}}{2a}$$" } }],
  unreadable: ["2行目の式が $y=x^2-2x$ か $y=x^2-2$ か読み取れません。読み取った式は $y=x^2-2x$ です。これで合っていますか。\n"],
};

createServer((request, response) => {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  const signedIn = /^Bearer \S{20,}$/.test(request.headers.authorization ?? "");
  const mode = scenario();
  if (!signedIn || mode === "expired") { log({ route: url.pathname, refused: 401 }); return fail(response, 401, "UNAUTHORIZED"); }
  if (request.method === "GET" && url.pathname === "/v1/usage") {
    log({ route: "usage", mode });
    response.writeHead(200, { "content-type": "application/json" });
    return response.end(JSON.stringify(mode === "pro" ? { plan: "free", included: false, weekly: null }
      : { plan: "pro", included: true, weekly: { usedRatio: mode === "limit" ? 1 : 0.1, resetsAt: resetsAt(), reached: mode === "limit" } }));
  }
  if (request.method !== "POST" || url.pathname !== "/v1/chat/completions") return fail(response, 404, "NOT_FOUND");
  let size = 0;
  const chunks = [];
  request.on("data", chunk => { size += chunk.length; chunks.push(chunk); });
  request.on("end", () => {
    let body;
    try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { return fail(response, 400, "INVALID_JSON"); }
    const first = body.messages?.[1];
    const pictures = (Array.isArray(first?.content) ? first.content : []).map(part => part.image_url?.url ?? "").filter(url => url.startsWith("data:image/png;base64,"));
    pictures.forEach((url, i) => writeFileSync(join(dir, i ? `picture-${i + 1}.png` : "picture.png"), Buffer.from(url.slice(url.indexOf(",") + 1), "base64")));
    log({ route: "chat", mode, bytes: size, model: body.model, stream: body.stream, turns: body.messages?.length,
      system: body.messages?.[0]?.role === "system", pictures: pictures.map(url => url.length),
      tools: (body.tools ?? []).map(tool => tool.function?.name), toolResults: (body.messages ?? []).filter(m => m.role === "tool").map(m => m.content),
      question: Array.isArray(first?.content) ? first.content.find(part => part.type === "text")?.text : first?.content,
      last: typeof body.messages?.at(-1)?.content === "string" ? body.messages.at(-1).content : "(the first question)" });
    if (mode === "pro") return fail(response, 403, "PRO_REQUIRED");
    if (mode === "limit" || mode === "limit-late") return fail(response, 402, "USAGE_LIMIT_REACHED", { resetsAt: resetsAt() });
    response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    response.write(": OPENROUTER PROCESSING\n\n");
    // A tool answer is given to the first question; a follow-up is answered in words.
    const tooled = TOOL_ANSWERS[mode] && !body.messages?.some(m => m.role === "tool") ? TOOL_ANSWERS[mode] : undefined;
    const parts = tooled ?? (mode === "convert" ? COPIED : mode === "grade" ? GRADED : mode === "cut" ? ANSWER.slice(0, 2) : ANSWER);
    let index = 0;
    const next = () => {
      if (response.destroyed) return;
      if (index < parts.length && typeof parts[index] === "object") {
        const { name, arguments: args } = parts[index];
        const text = JSON.stringify(args);
        response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "call_mock_1", type: "function", function: { name, arguments: "" } }] } }] })}\n\n`);
        for (const piece of text.match(/[\s\S]{1,40}/g)) {
          response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: piece } }] } }] })}\n\n`);
        }
        index += 1;
        return setTimeout(next, 350);
      }
      if (index < parts.length) {
        for (const piece of parts[index].match(/[\s\S]{1,6}/g)) {
          response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: piece }, finish_reason: null }] })}\n\n`);
        }
        index += 1;
        return setTimeout(next, mode === "slow" ? 8000 : 350);
      }
      if (mode === "cut") return response.destroy();
      const reason = parts.some(part => typeof part === "object") ? "tool_calls" : "stop";
      response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: reason }], usage: { cost: 0.0004 } })}\n\n`);
      response.end("data: [DONE]\n\n");
    };
    setTimeout(next, 500);
  });
}).listen(port, "127.0.0.1", () => console.log(`ai-gateway-mock on http://127.0.0.1:${port}/v1 (${dir})`));
