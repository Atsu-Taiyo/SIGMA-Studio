// A stand-in for SIGMA AI's gateway (apps/web/ai-gateway) on this Mac, for the simulator only. It answers like
// the gateway does and never reaches a model. The scenario is the first argument or the file `scenario` beside the
// log (written by the runner between questions): answer, slow, cut, limit (used up
// before asking), limit-late (used up by this question), pro, expired.
//   node apps/ipad/tests/ai-gateway-mock.mjs [port] [state-dir]
// Point a Debug build at it with SIGMA_AI_GATEWAY_URL=http://127.0.0.1:<port>/v1.
import { createServer } from "node:http";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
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
    const picture = Array.isArray(first?.content) ? first.content.find(part => part.type === "image_url")?.image_url?.url ?? "" : "";
    log({ route: "chat", mode, bytes: size, model: body.model, stream: body.stream, turns: body.messages?.length,
      system: body.messages?.[0]?.role === "system", picture: picture.startsWith("data:image/png;base64,") ? picture.length : 0,
      question: Array.isArray(first?.content) ? first.content.find(part => part.type === "text")?.text : first?.content,
      last: typeof body.messages?.at(-1)?.content === "string" ? body.messages.at(-1).content : "(the first question)" });
    if (mode === "pro") return fail(response, 403, "PRO_REQUIRED");
    if (mode === "limit" || mode === "limit-late") return fail(response, 402, "USAGE_LIMIT_REACHED", { resetsAt: resetsAt() });
    response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    response.write(": OPENROUTER PROCESSING\n\n");
    const parts = mode === "cut" ? ANSWER.slice(0, 2) : ANSWER;
    let index = 0;
    const next = () => {
      if (response.destroyed) return;
      if (index < parts.length) {
        for (const piece of parts[index].match(/[\s\S]{1,6}/g)) {
          response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: piece }, finish_reason: null }] })}\n\n`);
        }
        index += 1;
        return setTimeout(next, mode === "slow" ? 8000 : 350);
      }
      if (mode === "cut") return response.destroy();
      response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { cost: 0.0004 } })}\n\n`);
      response.end("data: [DONE]\n\n");
    };
    setTimeout(next, 500);
  });
}).listen(port, "127.0.0.1", () => console.log(`ai-gateway-mock on http://127.0.0.1:${port}/v1 (${dir})`));
