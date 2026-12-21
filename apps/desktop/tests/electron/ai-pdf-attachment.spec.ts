import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { _electron as electron, expect, test, type ElectronApplication } from "@playwright/test";
import { createCanvas } from "@napi-rs/canvas";
import { PDFDocument, rgb, StandardFonts } from "pdf-lib";
import { createBlankDocument } from "@/lib/blank-document";

const APP_ROOT = path.resolve(__dirname, "../..");

/**
 * AI のチャットに PDF を添付して Codex で送ったとき、アプリが別プロセスで最初の 4 ページを文字と画像にして
 * 依頼に付け、続きを Codex が起動した MCP サーバーから読めるまでを、本物の main・preload・子プロセス・
 * MCP サーバーで通す。
 *
 * 偽の Codex (app-server) は、本物と同じく CODEX_HOME/config.toml の [mcp_servers] から MCP サーバーを
 * 起動し、get_attached_media を呼ぶ。Windows でこの操作の直後に窓ごと消えた報告 (0.2026.919) の再現用。
 */
async function buildPdf(pageCount: number): Promise<string> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let index = 1; index <= pageCount; index += 1) {
    const page = pdf.addPage([595, 842]);
    page.drawText(`Exercise ${index}: find x when x^2 - 5x + 6 = 0`, { x: 60, y: 760, size: 16, font });
    page.drawRectangle({ x: 60, y: 420, width: 300, height: 220, borderColor: rgb(0.1, 0.2, 0.6), borderWidth: 2 });
    page.drawCircle({ x: 210, y: 530, size: 80, borderColor: rgb(0.7, 0.1, 0.1), borderWidth: 2 });
  }
  return Buffer.from(await pdf.save()).toString("base64");
}

/** 文字の層が無い、画像だけのスキャン。 */
async function buildScan(pageCount: number): Promise<string> {
  const pdf = await PDFDocument.create();
  for (let index = 1; index <= pageCount; index += 1) {
    const canvas = createCanvas(1240, 1754);
    const context = canvas.getContext("2d");
    context.fillStyle = "#f4f1ea";
    context.fillRect(0, 0, 1240, 1754);
    context.fillStyle = "#222222";
    context.font = "64px sans-serif";
    context.fillText(`Scan ${index}`, 120, 180);
    const image = await pdf.embedJpg(canvas.toBuffer("image/jpeg", 90));
    pdf.addPage([595, 842]).drawImage(image, { x: 0, y: 0, width: 595, height: 842 });
  }
  return Buffer.from(await pdf.save()).toString("base64");
}

const FAKE_CODEX = (capture: string) => `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const { spawn } = require('node:child_process');
if (process.argv.includes('--version')) { console.log('codex-cli 0.177.4'); process.exit(0); }
const record = value => fs.appendFileSync(${JSON.stringify(capture)}, JSON.stringify(value) + '\\n');
const send = value => process.stdout.write(JSON.stringify(value) + '\\n');

// config.toml の [mcp_servers.sigma-studio-local] と、その env 表を読む (本物の Codex と同じ起動の仕方)。
function readMcpServer() {
  const toml = fs.readFileSync(path.join(process.env.CODEX_HOME, 'config.toml'), 'utf8');
  const section = name => {
    const start = toml.indexOf('[' + name + ']');
    if (start < 0) return '';
    const rest = toml.slice(start + name.length + 2);
    const next = rest.search(/^\\[/m);
    return next < 0 ? rest : rest.slice(0, next);
  };
  const server = section('mcp_servers.sigma-studio-local');
  const env = {};
  for (const line of section('mcp_servers.sigma-studio-local.env').split('\\n')) {
    const match = /^("?[^"=]+"?)\\s*=\\s*(".*")\\s*$/.exec(line.trim());
    if (match) env[match[1].trim().replace(/^"|"$/g, '')] = JSON.parse(match[2]);
  }
  return {
    command: JSON.parse(/^command = (.*)$/m.exec(server)[1]),
    args: JSON.parse(/^args = (.*)$/m.exec(server)[1]),
    env,
  };
}

function callAttachedMedia(runId, attachmentId, pageStart) {
  return new Promise((resolve) => {
    const config = readMcpServer();
    const child = spawn(config.command, config.args, { env: { ...process.env, ...config.env }, stdio: ['pipe', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', data => { stderr += data; });
    child.on('exit', (code, signal) => resolve({ exited: true, code, signal, stderr: stderr.slice(-2000) }));
    const rl = readline.createInterface({ input: child.stdout });
    const write = value => child.stdin.write(JSON.stringify(value) + '\\n');
    rl.on('line', line => {
      let message; try { message = JSON.parse(line); } catch { return; }
      if (message.id === 1) {
        write({ jsonrpc: '2.0', method: 'notifications/initialized' });
        write({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_attached_media', arguments: { runId, attachmentId, pageStart } } });
      } else if (message.id === 2) {
        resolve({ result: message.result ?? null, error: message.error ?? null });
        child.kill();
      }
    });
    write({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fake-codex', version: '0' } } });
  });
}

let thread = 0, turn = 0;
readline.createInterface({ input: process.stdin }).on('line', line => {
  const m = JSON.parse(line);
  if (!m.id) return;
  let result = {};
  if (m.method === 'account/read') result = { account: { type: 'chatgpt', email: 'test@example.invalid', planType: 'plus' } };
  if (m.method === 'model/list') result = { data: [], nextCursor: null };
  if (m.method === 'thread/start') result = { thread: { id: 'thread_' + (++thread) } };
  if (m.method === 'thread/resume') result = { thread: { id: m.params.threadId } };
  if (m.method === 'turn/start') {
    const id = 'turn_' + (++turn);
    send({ id: m.id, result: { turn: { id } } });
    const prompt = m.params.input.map(item => item.text || '').join('\\n');
    // UI の言語でプロンプトが変わる (ja: runIdは「…」、en: Your runId is '…')。CI の Runner は英語。
    const runId = /runIdは「([^」]+)」/.exec(prompt)?.[1] ?? /runId is '([^']+)'/.exec(prompt)?.[1];
    const attachmentId = /attachmentId[「 "]+([^」",]+)/.exec(prompt)?.[1];
    const pageStart = Number(/pageStart=(\\d+)/.exec(prompt)?.[1] ?? 1);
    const pages = m.params.input.filter(item => item.type === 'localImage')
      .map(item => fs.readFileSync(item.path).subarray(0, 4).toString('hex'));
    callAttachedMedia(runId, attachmentId, pageStart).then(outcome => {
      record({ runId, threadId: m.params.threadId, prompt, pageStart, pages, outcome });
      send({ method: 'item/completed', params: { turnId: id, item: { type: 'agentMessage', text: 'Read the attachment.' } } });
      send({ method: 'turn/completed', params: { threadId: m.params.threadId, turn: { id, status: 'completed' } } });
    });
    return;
  }
  send({ id: m.id, result });
});
`;

test("a 21-page PDF attached in the AI chat reaches Codex's MCP server without taking the app down", async ({}, testInfo) => {
  const profile = await mkdtemp(path.join(os.tmpdir(), "sigma-pdf-attach-"));
  let app: ElectronApplication | undefined;
  const capture = path.join(profile, "codex-turns.jsonl");
  try {
    const fakeCodexScript = path.join(profile, "codex.cjs");
    await writeFile(fakeCodexScript, FAKE_CODEX(capture));
    await chmod(fakeCodexScript, 0o755);
    // Windows は shebang で起動できないので、npm のシムと同じ形の .cmd から node で動かす。
    const fakeCodex = process.platform === "win32" ? path.join(profile, "codex.cmd") : fakeCodexScript;
    if (process.platform === "win32") {
      await writeFile(fakeCodex, `@echo off\r\n"${process.execPath}" "%~dp0codex.cjs" %*\r\n`);
    }
    const source = createBlankDocument("添付の確認");
    source.content = [{ type: "paragraph", id: "p1", children: [{ type: "text", text: "練習問題を読み取る。" }] }];
    const sourcePath = path.join(profile, "添付の確認.sigma");
    await writeFile(sourcePath, JSON.stringify(source));

    const env = Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined));
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.SIGMA_STUDIO_DEV_SERVER_URL;
    env.SIGMA_STUDIO_USER_DATA_DIR = profile;
    env.SIGMA_STUDIO_CODEX_BIN = fakeCodex;
    env.HOME = path.join(profile, "home");
    env.USERPROFILE = env.HOME;
    await mkdir(env.HOME, { recursive: true });

    app = await electron.launch({ args: [APP_ROOT, sourcePath], cwd: APP_ROOT, env });
    const page = await app.firstWindow();
    await page.waitForFunction(() => Boolean(window.desktopAPI));
    await expect(page.locator(".startup-splash")).toBeHidden({ timeout: 60_000 });
    await expect(page.getByText("練習問題を読み取る。", { exact: true }).first()).toBeVisible({ timeout: 60_000 });
    const file = (await page.evaluate(() => window.desktopAPI!.storage.listFiles())).find(f => f.title === "添付の確認")!;
    expect(file).toBeDefined();

    const pdfBase64 = await buildPdf(21);
    const run = (instruction: string, options: { agentThreadId?: string; dataUrl?: string; name?: string; roomId?: string; stopWhileReading?: boolean } = {}) => page.evaluate(async ({ fileId, instruction, options }) => {
      const document = await window.desktopAPI!.storage.loadDocument(fileId);
      const events: string[] = [];
      let runId = "";
      const result = await window.desktopAPI!.aiEdit.run({
        provider: "codex",
        fileId,
        roomId: options.roomId ?? "room_pdf",
        agentThreadId: options.agentThreadId,
        document,
        instruction,
        attachments: options.dataUrl ? [{ id: "media_pdf_1", name: options.name ?? "練習問題1.pdf", mimeType: "application/pdf", dataUrl: options.dataUrl }] : [],
      }, (event) => {
        events.push((event as { message: string }).message);
        // PDF を読み始めた知らせが届いたら、画面の停止ボタンと同じ口で止める。
        if (options.stopWhileReading && events.length === 1) void window.desktopAPI!.aiEdit.cancel?.(runId);
      }, (id) => { runId = id; }) as { status?: string; agentThreadId?: string };
      return { status: result.status, agentThreadId: result.agentThreadId, events };
    }, { fileId: file.fileId, instruction, options });
    const dataUrl = `data:application/pdf;base64,${pdfBase64}`;
    const turns = async () => (await readFile(capture, "utf8")).trim().split("\n").map(line => JSON.parse(line) as {
      threadId: string;
      prompt: string;
      pageStart: number;
      pages: string[];
      outcome: { result?: { content?: Array<{ type: string; text?: string }> }; exited?: boolean; stderr?: string };
    });

    const first = await run("添付ファイルをよみとって", { dataUrl });
    expect(first.events.some((message) => message.includes("練習問題1.pdf"))).toBe(true);
    const [turn] = await turns();
    // 最初の 4 ページは、文字と PNG の画像で依頼に付いている。
    expect(turn.pages).toEqual(Array(4).fill("89504e47"));
    expect(turn.prompt).toContain("Exercise 1: find x");
    expect(turn.prompt).toContain("Exercise 4: find x");
    expect(turn.prompt).not.toContain("Exercise 5: find x");
    expect(turn.pageStart).toBe(5);
    // 続きは、プロンプトが伝えた attachmentId と pageStart で道具から読める。
    expect(turn.outcome.exited, turn.outcome.stderr).toBeFalsy();
    const payloadText = turn.outcome.result?.content?.find(item => item.type === "text")?.text ?? "";
    const payload = JSON.parse(payloadText) as { data?: { data?: { attachments?: Array<{ name: string; pdf?: { pageCount: number; pages: Array<{ pageNumber: number }> }; error?: string }> } } };
    const attachment = payload.data?.data?.attachments?.[0];
    expect(attachment, payloadText.slice(0, 2000)).toBeDefined();
    if (!attachment) return;
    expect(attachment.error).toBeUndefined();
    expect(attachment.name).toBe("練習問題1.pdf");
    expect(attachment.pdf?.pageCount).toBe(21);
    expect(attachment.pdf?.pages.map(item => item.pageNumber)).toEqual([5, 6, 7, 8]);

    // 会話の続き: 同じ PDF をもう一度添付しても付け直さない。添付が無くても道具では読める。
    await run("続き", { dataUrl, agentThreadId: first.agentThreadId });
    await run("5ページ目は?", { agentThreadId: first.agentThreadId });
    for (const followUp of (await turns()).slice(1)) {
      expect(followUp.pages).toEqual([]);
      expect(followUp.prompt).toContain("練習問題1.pdf");
      expect(followUp.outcome.result?.content?.[0].text).toContain("Exercise 1: find x");
    }

    // 文字の取れないスキャンも、ページの画像が付き、文字が無いことを伝える。
    const scanUrl = `data:application/pdf;base64,${await buildScan(6)}`;
    await run("読んで", { dataUrl: scanUrl, name: "スキャン（手書き）.pdf", roomId: "room_scan" });
    const scan = (await turns()).at(-1)!;
    expect(scan.pages).toHaveLength(4);
    expect(scan.prompt).toContain("スキャン（手書き）.pdf");
    expect(scan.prompt).not.toContain("Scan 1");
    expect(scan.pageStart).toBe(5);

    // 読み取り中に止めると、AI には何も送らない。
    const sent = (await turns()).length;
    const stopped = await run("読んで", { dataUrl, roomId: "room_stopped", stopWhileReading: true });
    expect(stopped.status).toBe("cancelled");
    expect(await turns()).toHaveLength(sent);

    // 壊れた PDF は、AI に送る前に理由を出す。
    const before = (await turns()).length;
    await expect(run("読んで", { dataUrl: `data:application/pdf;base64,${Buffer.from("not a pdf").toString("base64")}`, name: "壊れた添付.pdf" })).rejects.toThrow("壊れた添付.pdf");
    expect(await turns()).toHaveLength(before);

    // 失敗した添付は次の依頼に現れず、前に渡した PDF は引き続き読める。
    await run("続き", { agentThreadId: first.agentThreadId });
    const afterRejection = (await turns()).at(-1)!;
    expect(afterRejection.prompt).not.toContain("壊れた添付.pdf");
    expect(afterRejection.prompt).toContain("練習問題1.pdf");
    expect(afterRejection.outcome.result?.content?.[0].text).toContain("Exercise 1: find x");

    // 窓もアプリも残っている。
    expect(await page.evaluate(() => document.visibilityState.length > 0)).toBe(true);
    expect(app.windows().length).toBeGreaterThan(0);
    await page.screenshot({ path: testInfo.outputPath("after-pdf-attachment.png") });
  } finally {
    await app?.close().catch(() => undefined);
    await rm(profile, { recursive: true, force: true });
  }
});
