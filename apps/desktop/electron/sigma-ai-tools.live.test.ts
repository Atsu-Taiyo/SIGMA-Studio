import fs from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { ensurePageLayout, normalizeOverlaySnapshot, type SigmaDocument } from "@/features/document";
import { createTranslator } from "@/lib/i18n";
import { sampleDocument } from "@/lib/sample-document";
import { LocalAiEditRunContextStore } from "./ai-edit-run-context";
import { DshHarnessClient } from "./dsh-harness-client";
import { LocalMcpEditProposalStore } from "./local-sigma-doc-proposal-store";
import { LocalSigmaDocStore } from "./local-sigma-doc-store";
import { createProposalApprovalCoordinator } from "./proposal-approval";
import { runSigmaEditForIpc } from "./sigma-edit";

// 実際のモデルで、SIGMA AI の主な操作が通るかと、送ったトークン・料金・時間を測る。料金がかかるので、
// OpenRouter の鍵のファイルを渡したときだけ動く。先に electron:build と sigma-ai:runtime を済ませる。
//   SIGMA_AI_TOOLS_LIVE_KEY_FILE  鍵だけを書いたファイル (値は出力しない)
//   SIGMA_AI_TOOLS_LIVE_REPEAT    各操作の回数 (既定 1)
//   SIGMA_AI_TOOLS_LIVE_OUT       結果 (JSON 行) を足すファイル
//   SIGMA_AI_TOOLS_LIVE_DIST      MCP サーバーを束ねた場所 (既定 dist-electron)。直す前の版と比べるときに使う
//   SIGMA_AI_TOOLS_LIVE_ONLY      動かす操作の名前 (カンマ区切り)
const keyFile = process.env.SIGMA_AI_TOOLS_LIVE_KEY_FILE;
const repeat = Number(process.env.SIGMA_AI_TOOLS_LIVE_REPEAT ?? "1");
const only = process.env.SIGMA_AI_TOOLS_LIVE_ONLY?.split(",");
const mcpDist = process.env.SIGMA_AI_TOOLS_LIVE_DIST ?? "dist-electron";
const appRoot = path.resolve(__dirname, "..");
// 配備した中継 (apps/web/ai-gateway/wrangler.jsonc の PROVIDER_ROUTING) と同じ事業者を使う。
const PROVIDER_ROUTING = { order: ["Morph", "InferenceNet"], ignore: ["Reka"], allow_fallbacks: true };

interface Step { prompt: number; cached: number; completion: number; cost: number; firstByteMs: number; tools: number; toolChars: number; provider?: string }

/** 中継の代わり。事業者の指定を足して上流へ送り、使用量を数える。本文は変えずに返す。 */
async function startProxy(key: string) {
  const steps: Step[] = [];
  let messages: Array<{ role?: string; content?: unknown; tool_call_id?: string; tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }> }> = [];
  const server = http.createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { tools?: unknown[]; messages?: typeof messages };
    messages = body.messages ?? [];
    const started = Date.now();
    const upstream = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ ...body, provider: PROVIDER_ROUTING }),
    });
    response.writeHead(upstream.status, { "content-type": upstream.headers.get("content-type") ?? "application/json" });
    let text = "";
    let firstByteMs = 0;
    for await (const chunk of upstream.body as unknown as AsyncIterable<Uint8Array>) {
      const part = Buffer.from(chunk).toString("utf8");
      if (!firstByteMs && part.includes("data: {")) firstByteMs = Date.now() - started;
      text += part;
      response.write(chunk);
    }
    response.end();
    for (const line of text.split("\n")) {
      if (!line.startsWith("data: {") || !line.includes("\"usage\":{")) continue;
      const event = JSON.parse(line.slice(6)) as { provider?: string; usage: Record<string, unknown> };
      steps.push({
        prompt: Number(event.usage.prompt_tokens), completion: Number(event.usage.completion_tokens),
        cached: Number((event.usage.prompt_tokens_details as { cached_tokens?: number } | undefined)?.cached_tokens ?? 0),
        cost: Number(event.usage.cost ?? 0), firstByteMs,
        tools: body.tools?.length ?? 0, toolChars: JSON.stringify(body.tools ?? []).length, provider: event.provider,
      });
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, steps,
    /** 最後の要求に残っている履歴のうち、失敗として返ったツールの呼び出しと結果。 */
    failures: () => messages.flatMap((item) => {
      const result = JSON.stringify(item.content);
      if (item.role !== "tool" || !/\\?"ok\\?":\s*false|unknown tool|validation error/iu.test(result)) return [];
      const call = messages.flatMap(message => message.tool_calls ?? []).find(candidate => candidate.id === item.tool_call_id)?.function;
      return [`${call?.name} ${call?.arguments.slice(0, 300)} => ${result.slice(0, 400)}`];
    }),
    close: () => server.close() };
}

const text = (value: unknown) => JSON.stringify(value);
const shapes = (document: SigmaDocument) => normalizeOverlaySnapshot(document.pageLayout?.overlay?.overlaySnapshot).shapes;
const hasMath = (document: SigmaDocument, tex: RegExp) => {
  let found = false;
  JSON.stringify(document.content, (key, value) => {
    if (key === "tex" && typeof value === "string" && tex.test(value.replace(/\s/gu, ""))) found = true;
    return value;
  });
  return found;
};

interface Operation {
  name: string;
  requests: string[];
  /** 依頼ごとにアプリを起動し直した状態にする (前に読み込んだツールを、アプリが忘れている)。 */
  restart?: boolean;
  /** 承認して保存した教材と、最後の返答で、頼んだことが済んだかを決める。 */
  done: (document: SigmaDocument, answer: string) => boolean;
}

const OPERATIONS: Operation[] = [
  { name: "add-text", requests: ["冒頭の段落のすぐ下に「答えは解答欄に書きなさい。」という段落を1つ足して。"],
    done: document => text(document.content).includes("答えは解答欄に書きなさい") },
  { name: "rewrite-text", requests: ["冒頭の段落を「次の各問いに答えよ。」に書き換えて。"],
    done: document => text(document.content[0]).includes("次の各問いに答えよ") },
  { name: "formula", requests: ["2つ目の段落の後に「2次方程式 x^2-5x+6=0 を解け。」という段落を、式は数式にして足して。"],
    done: document => hasMath(document, /x\^\{?2\}?-5x\+6=0/u) },
  { name: "svg-figure", requests: ["冒頭の段落の下に、直角三角形ABC（角Cが直角、AB=5, BC=3, CA=4）の図を入れて。"],
    done: document => shapes(document).some(shape => shape.type === "image") },
  { name: "shape", requests: ["冒頭の段落の右に、「重要」と書いた吹き出しの図形を1つ、SVGではなく図形として置いて。"],
    done: document => shapes(document).some(shape => shape.type !== "image" && text(shape).includes("重要")) },
  { name: "graph", requests: ["冒頭の段落の下に y = x^2 - 2x のグラフを入れて。"],
    done: document => shapes(document).some(shape => shape.type === "graph2dShape") },
  { name: "table", requests: ["冒頭の段落の下に、xが1,2,3のときのy=2xの値の表を入れて。"],
    done: document => shapes(document).some(shape => shape.type === "tableShape") || text(document.content).includes("\"table\"") },
  { name: "problem", requests: ["最後に問題を1つ足して。問題文は「1から10までの和を求めよ。」、解答は「55」。"],
    done: document => document.content.some(block => block.type === "problem" && text(block).includes("和を求めよ") && text(block).includes("55")) },
  { name: "search", requests: ["前に作った教材の中から、円周角の定理を扱っているものを探して、教材の名前を教えて。編集はしないで。"],
    done: (_document, answer) => answer.includes("図形プリント7") },
  { name: "solid", requests: ["冒頭の段落の下に、1辺が2の立方体の立体図を、3Dの図として入れて。"],
    done: document => shapes(document).some(shape => shape.type === "graph3dShape") },
  { name: "chemistry", requests: ["冒頭の段落の下に、エタノールの構造式を、構造式の図として入れて。"],
    done: document => shapes(document).some(shape => shape.type === "chemicalStructureShape" || shape.type === "image") },
  { name: "page-layout", requests: ["この教材の用紙をB5にして。"],
    done: document => /B5/iu.test(text(document.pageLayout)) },
  { name: "follow-up", requests: [
    "冒頭の段落の下に y = x^2 のグラフを入れて。",
    "さっきのグラフを y = x^2 + 1 に直して。",
  ], done: document => shapes(document).some(shape => shape.type === "graph2dShape" && /\+1/u.test(text(shape).replace(/\s/gu, ""))) },
  { name: "follow-up-after-restart", restart: true, requests: [
    "冒頭の段落の下に y = x^2 のグラフを入れて。",
    "さっきのグラフを y = x^2 + 1 に直して。",
  ], done: document => shapes(document).some(shape => shape.type === "graph2dShape" && /\+1/u.test(text(shape).replace(/\s/gu, ""))) },
];

async function runOperation(operation: Operation, key: string) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "sigma-ai-tools-live-"));
  const proxy = await startProxy(key);
  const cwd = path.join(directory, "workspace");
  try {
    await fs.cp(path.join(appRoot, "electron/official-skills"), path.join(cwd, ".agents/skills"), { recursive: true });
    const store = new LocalSigmaDocStore(directory);
    const proposals = new LocalMcpEditProposalStore(directory);
    const base = (docId: string, title: string, lines: string[]): SigmaDocument => ensurePageLayout({
      ...sampleDocument, docId, metadata: { title },
      content: lines.map((line, index) => ({ type: "paragraph" as const, id: `${docId}_${index}`, children: [{ type: "text" as const, text: line }] })),
    });
    await store.initializeWorkspace({ initialDocument: base("live", "確認用の教材", ["次の問いに答えなさい。", "計算の途中も書くこと。"]) });
    const fileId = (await store.listFiles())[0]!.fileId;
    await store.createFileFromDocument({ document: base("other", "図形プリント7", ["円周角の定理を使って、角の大きさを求めなさい。"]) });
    const approval = createProposalApprovalCoordinator({
      localSigmaDocStore: store, localMcpProposalStore: proposals, broadcastLocalStoreChange: () => {},
      runPostSaveHooks: async () => {}, translate: createTranslator("ja", "error"),
    });
    const createClient = () => new DshHarnessClient({
      dshHome: path.join(directory, "dsh-home"), patchDir: path.join(directory, "patches"),
      runtimeDirCandidates: () => [path.join(appRoot, "dsh-runtime")],
      env: { ...process.env, SIGMA_AI_GATEWAY_URL: proxy.url, SIGMA_AI_GATEWAY_TOKEN: "local", SIGMA_STUDIO_NODE_BIN: process.execPath },
    });
    let sigma = createClient();
    const calls: string[] = [];
    let answer = "";
    let error: string | null = null;
    let agentThreadId: string | undefined;
    const started = Date.now();
    for (const [index, instruction] of operation.requests.entries()) {
      if (operation.restart && index > 0) sigma = createClient();
      const runId = `live_${index}`;
      const file = (await store.listFiles()).find(item => item.fileId === fileId)!;
      const document = (await store.loadDocument(fileId))!;
      const context = new LocalAiEditRunContextStore(directory, "sigma", { runId });
      await context.write({
        version: 1, runId, provider: "sigma", fileId, fileRevision: file.revision, createdAt: new Date().toISOString(),
        selectedId: null, references: [], attachments: [], mentionedDocuments: [], roomId: "live", turnId: runId,
      });
      const result = await runSigmaEditForIpc({
        sigma, runId, cwd, userDataPath: directory, locale: "ja",
        payload: { document, fileId, selectedId: null, instruction, ...(agentThreadId ? { agentThreadId } : {}) },
        mcp: {
          uiLocale: "ja", execPath: process.execPath, scriptPath: path.join(appRoot, mcpDist, "sigma-doc-mcp-server.cjs"),
          userDataDir: directory, runContextFile: context.getRunContextFilePath(),
          renderBridgeFile: path.join(directory, "unused-render-bridge.json"), provider: "sigma",
        },
        onEvent: (event) => {
          if (event.itemType !== "mcpToolCall") return;
          if (event.itemStatus === "started") calls.push(event.message);
        },
      });
      agentThreadId = result.agentThreadId ?? undefined;
      answer = result.draft.summary;
      if (result.status !== "draft" && result.status !== "answer") error = `${result.status}: ${answer}`;
      for (const proposal of await proposals.listProposals({ status: "pending" })) {
        const accepted = await approval.approveSingleProposal(proposal.proposalId);
        if (!accepted.ok) error = `approve: ${JSON.stringify(accepted).slice(0, 300)}`;
      }
    }
    const document = (await store.loadDocument(fileId))!;
    const sum = (pick: (step: Step) => number) => proxy.steps.reduce((total, step) => total + pick(step), 0);
    return {
      operation: operation.name, ok: operation.done(document, answer) && !error, error, answer: answer.slice(0, 300),
      seconds: Math.round((Date.now() - started) / 100) / 10, steps: proxy.steps.length,
      prompt: sum(step => step.prompt), cached: sum(step => step.cached), completion: sum(step => step.completion),
      costUsd: sum(step => step.cost), firstPrompt: proxy.steps[0]?.prompt ?? 0,
      failures: proxy.failures(), calls, detail: proxy.steps,
    };
  } finally {
    proxy.close();
    await fs.rm(directory, { recursive: true, force: true });
  }
}

describe.skipIf(!keyFile)("SIGMA AI operations with the real model", () => {
  for (const operation of OPERATIONS.filter(item => !only || only.includes(item.name))) {
    for (let round = 1; round <= repeat; round += 1) {
      it(`${operation.name} #${round}`, async () => {
        const result = await runOperation(operation, (await fs.readFile(keyFile!, "utf8")).trim());
        const line = JSON.stringify(result);
        if (process.env.SIGMA_AI_TOOLS_LIVE_OUT) await fs.appendFile(process.env.SIGMA_AI_TOOLS_LIVE_OUT, `${line}\n`);
        expect(result.ok, line.slice(0, 2_000)).toBe(true);
      }, 600_000);
    }
  }
});
