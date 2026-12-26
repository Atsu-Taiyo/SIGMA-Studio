import { sigmaUsageFromGateway, type AiAccountUsage } from "@/lib/ai/ai-usage";
import { callNative, sharedChannel, type AccountState } from "../shared/native";
import type { ToolCall, ToolDefinition, ToolResult } from "./insert";

/**
 * Questions to SIGMA AI about a lasso selection, or about some strokes of the note. The page holds the words of the
 * conversation only: the native side makes the picture they are about, adds the model and the sign-in
 * (`SigmaAIRelay.swift`), and sends the answer back as `sigma-ai` events while it arrives. Nothing is kept once the
 * conversation is closed.
 */
type Channel = NonNullable<ReturnType<typeof sharedChannel>>;

/** Why SIGMA AI cannot answer now. Each has its own line in the panel (`workspace.ipadAi`). */
export type Problem = "signedOut" | "proRequired" | "unavailable" | "limit" | "offline" | "expired" | "rateLimited"
  | "failed" | "selectionGone";
export type Access = { state: "checking" } | { state: "ready" } | { state: "blocked"; problem: Problem; resetsAt?: number };

export interface Turn {
  role: "user" | "assistant";
  text: string;
  status?: "streaming" | "done" | "interrupted" | "stopped";
  /** The answer is making a part for the note (a tool call is arriving). */
  building?: boolean;
  /** Permission at the time the question was sent. Never taken from the response. */
  autoInsert?: boolean;
  /** The tools the answer called, whole, and what came of each (sent back with the next question). */
  calls?: ToolCall[];
  results?: ToolResult[];
}
const said = (turn: Turn) => turn.text.trim() !== "" || !!turn.calls?.length;
interface Refusal { code?: string; resetsAt?: string }

export function problemOf(code: string | undefined): Problem {
  switch (code) {
    case "USAGE_LIMIT_REACHED": return "limit";
    case "PRO_REQUIRED": return "proRequired";
    case "UNAUTHORIZED": case "AUTH_REQUIRED": case "AUTH_FAILED": case "AUTH_EXPIRED": case "ACCOUNT_CHANGED": return "expired";
    case "RATE_LIMITED": return "rateLimited";
    case "NETWORK_UNAVAILABLE": return "offline";
    case "SELECTION_GONE": return "selectionGone";
    case "AI_NOT_CONFIGURED": case "COLLABORATION_NOT_CONFIGURED": return "unavailable";
    default: return "failed";
  }
}
function blocked(refusal: Refusal): Access {
  const problem = problemOf(refusal.code);
  const resetsAt = refusal.resetsAt ? Date.parse(refusal.resetsAt) : NaN;
  return { state: "blocked", problem, ...(problem === "limit" && Number.isFinite(resetsAt) ? { resetsAt } : {}) };
}
const codeOf = (error: unknown) => error instanceof Error ? error.message : undefined;

/** Whether this person can ask now: signed in, on a plan with an allowance, and not used up (`GET /v1/usage`). */
export async function readAccess(account: { ai?: boolean; user: { actorId: string } | null }, channel: Channel | undefined = sharedChannel(), observe?: (usage: AiAccountUsage) => void): Promise<Access> {
  if (!account.ai || !channel) return { state: "blocked", problem: "unavailable" };
  if (!account.user) return { state: "blocked", problem: "signedOut" };
  try {
    const reply = await callNative<{ status: number; body?: string } & Refusal>("aiUsage", { actorId: account.user.actorId }, channel);
    if (reply.status < 200 || reply.status > 299) return blocked(reply);
    const usage = sigmaUsageFromGateway(JSON.parse(reply.body ?? "{}"), Date.now());
    if (!usage) return { state: "blocked", problem: "unavailable" };
    observe?.(usage);
    if (usage.state === "notIncluded") return { state: "blocked", problem: "proRequired" };
    if (usage.limitReached) return { state: "blocked", problem: "limit", resetsAt: usage.windows[0]?.resetsAt ?? undefined };
    return { state: "ready" };
  } catch (error) {
    return blocked({ code: codeOf(error) });
  }
}

/** What is asked about: the selection the app has a picture of, strokes it makes one of (a `Handwriting`, as JSON), or both. */
export type About = { selection: string; writing?: string } | { selection?: string; writing: string };
interface Asking { actorId: string; about: About; system: string; channel?: Channel;
  /** The answer may be a long one, as where it goes through many rows. */
  long?: boolean }
interface AiEvent { request: string; text?: string; building?: boolean; calls?: ToolCall[]; end?: "done" | "interrupted" | "stopped" | "failed" | "refused" }

/**
 * One conversation about one picture. `changed` is called after every change, with the turns and the problem
 * the last question ran into. Only finished words are sent again: an answer that failed before it said anything
 * is left out, so the conversation still alternates.
 */
export class Conversation {
  turns: Turn[] = [];
  problem?: Access & { state: "blocked" };
  private request?: string;
  private readonly receive = (event: Event) => this.received((event as CustomEvent<AiEvent & Refusal>).detail);

  constructor(private readonly options: Asking & { changed(): void;
    /** The tools the answer may call; none, where nothing can be added (a whiteboard). */
    tools?: ToolDefinition[];
    settings?: () => { system: string; history: boolean; insert: "never" | "confirm" | "auto" } }) {
    window.addEventListener("sigma-ai", this.receive);
  }
  get busy() { return this.request !== undefined; }

  async ask(text: string) {
    const question = text.trim();
    if (!question || this.busy) return;
    this.problem = undefined;
    const settings = this.options.settings?.();
    const history = this.turns.filter((turn, index, all) => turn.role === "user"
      ? all[index + 1]?.role === "assistant" && said(all[index + 1]) : said(turn));
    this.turns = [...history, { role: "user", text: question }, { role: "assistant", text: "", status: "streaming", ...(settings?.insert === "auto" && { autoInsert: true }) }];
    const request = crypto.randomUUID();
    this.request = request;
    this.options.changed();
    try {
      await callNative("aiAsk", { actorId: this.options.actorId, ...this.options.about, request, system: settings?.system ?? this.options.system,
        turns: [...(settings?.history === false ? [] : history.slice(-22)), { role: "user", text: question } as Turn].map(({ role, text, calls, results }) =>
          ({ role, text, ...(calls?.length && { calls, results: results ?? [] }) })), ...(this.options.long && { long: true }),
        ...(settings?.insert !== "never" && this.options.tools?.length && { tools: this.options.tools }) },
      this.options.channel ?? sharedChannel());
    } catch (error) {
      if (this.request === request) this.finish({ request, end: "refused" }, { code: codeOf(error) });
    }
  }

  /** The words already shown stay. */
  stop() {
    const request = this.request;
    if (!request) return;
    void callNative("aiStop", { request }, this.options.channel ?? sharedChannel()).catch(() => {});
    this.finish({ request, end: "stopped" }, {});
  }

  /** The last question again, after an answer that was cut off or never came. */
  retry() {
    const last = this.turns.findLast(turn => turn.role === "user");
    if (!last || this.busy) return;
    this.turns = this.turns.slice(0, this.turns.lastIndexOf(last));
    void this.ask(last.text);
  }

  close() {
    this.stop();
    window.removeEventListener("sigma-ai", this.receive);
  }

  private received(detail: AiEvent & Refusal) {
    if (!detail || detail.request !== this.request) return;
    const answer = this.turns.at(-1);
    if (answer?.role === "assistant") {
      if (detail.text) answer.text += detail.text;
      if (detail.building) answer.building = true;
      if (detail.calls?.length) { answer.calls = detail.calls; delete answer.building; }
    }
    if (detail.end) this.finish(detail, detail);
    else this.options.changed();
  }

  private finish(detail: AiEvent, refusal: Refusal) {
    this.request = undefined;
    const answer = this.turns.at(-1);
    if (answer?.role === "assistant") {
      answer.status = detail.end === "done" ? "done" : detail.end === "stopped" ? "stopped" : "interrupted";
      delete answer.building;
      if (detail.end === "failed" || detail.end === "refused") this.problem = blocked(refusal) as Access & { state: "blocked" };
      // Nothing came: the question stays in the box to send again, not in the conversation.
      if (!said(answer) && detail.end !== "stopped") this.turns = this.turns.slice(0, -1);
      if (!said(answer) && detail.end === "stopped") this.turns = this.turns.slice(0, -2);
    }
    this.options.changed();
  }
}

/**
 * One question and its whole answer, or why there is none. Nothing comes back once it is stopped, or its account has gone: the app
 * answers that no more. `said` hears what has come of the answer so far.
 */
export function askOnce(question: string, asking: Asking, stop: AbortSignal, said?: (text: string) => void): Promise<{ answer: string } | Access & { state: "blocked" } | undefined> {
  return new Promise(resolve => {
    if (stop.aborted) { resolve(undefined); return; }
    let stopped = false;
    const conversation = new Conversation({ ...asking, changed() {
      const last = conversation.turns.at(-1);
      if (conversation.busy) { if (last?.role === "assistant" && last.text) said?.(last.text); return; }
      stop.removeEventListener("abort", end);
      window.removeEventListener("sigma-account", account);
      conversation.close();
      resolve(stopped ? undefined : conversation.problem ?? (last?.status === "done" ? { answer: last.text } : { state: "blocked", problem: "failed" }));
    } });
    const end = () => { stopped = true; conversation.stop(); };
    const account = (event: Event) => { if ((event as CustomEvent<AccountState>).detail.user?.actorId !== asking.actorId) end(); };
    stop.addEventListener("abort", end);
    window.addEventListener("sigma-account", account);
    void conversation.ask(question);
  });
}
