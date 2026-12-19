import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { _electron as electron, expect, test, type ElectronApplication } from "@playwright/test";
import { PDFDocument, rgb, StandardFonts } from "pdf-lib";
import { createBlankDocument } from "@/lib/blank-document";

const APP_ROOT = path.resolve(__dirname, "../..");

/**
 * AI のチャットに PDF を添付して Codex で送ったとき、送ってからターンが始まり、Codex が起動した
 * MCP サーバーが添付の PDF をページ画像にするまでを、本物の main・preload・MCP サーバーで通す。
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

function callAttachedMedia(runId) {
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
        write({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_attached_media', arguments: { runId } } });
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
    callAttachedMedia(runId).then(outcome => {
      record({ runId, imageInputs: m.params.input.filter(item => item.type === 'image').length, outcome });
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
    const result = await page.evaluate(async ({ fileId, pdf }) => {
      const document = await window.desktopAPI!.storage.loadDocument(fileId);
      return window.desktopAPI!.aiEdit.run({
        provider: "codex",
        fileId,
        document,
        instruction: "添付ファイルをよみとって",
        attachments: [{
          id: "media_pdf_1",
          name: "練習問題1.pdf",
          mimeType: "application/pdf",
          dataUrl: `data:application/pdf;base64,${pdf}`,
          fileSize: Math.floor(pdf.length * 0.75),
        }],
      }, () => {});
    }, { fileId: file.fileId, pdf: pdfBase64 });
    expect(result).toBeTruthy();

    const turns = (await readFile(capture, "utf8")).trim().split("\n").map(line => JSON.parse(line) as {
      imageInputs: number;
      outcome: { result?: { content?: Array<{ type: string; text?: string }> }; exited?: boolean; stderr?: string };
    });
    expect(turns).toHaveLength(1);
    // PDF は Codex の画像入力にはしない (MCP サーバーが読む)。
    expect(turns[0].imageInputs).toBe(0);
    expect(turns[0].outcome.exited, turns[0].outcome.stderr).toBeFalsy();
    const payloadText = turns[0].outcome.result?.content?.find(item => item.type === "text")?.text ?? "";
    const payload = JSON.parse(payloadText) as { data?: { data?: { attachments?: Array<{ name: string; pdf?: { pageCount: number; pages: unknown[] }; error?: string }> } } };
    const attachment = payload.data?.data?.attachments?.[0];
    expect(attachment, payloadText.slice(0, 2000)).toBeDefined();
    if (!attachment) return;
    expect(attachment.error).toBeUndefined();
    expect(attachment.name).toBe("練習問題1.pdf");
    expect(attachment.pdf?.pageCount).toBe(21);
    expect(attachment.pdf?.pages.length).toBeGreaterThan(0);

    // 窓もアプリも残っている。
    expect(await page.evaluate(() => document.visibilityState.length > 0)).toBe(true);
    expect(app.windows().length).toBeGreaterThan(0);
    await page.screenshot({ path: testInfo.outputPath("after-pdf-attachment.png") });
  } finally {
    await app?.close().catch(() => undefined);
    await rm(profile, { recursive: true, force: true });
  }
});
