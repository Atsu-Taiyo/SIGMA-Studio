import path from "node:path";
import { homedir } from "node:os";
import { expect, type Page } from "@playwright/test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { openMaterial } from "../../electron/open-material";
import { addDocument, APP_ROOT, body, clickAfterText, hoverSlowly, openDocument, resetClock, scrollToTop, selectText, stubAgents, type Session } from "../harness";
import { finishedSample } from "../fixtures";
import { openMenu } from "./editor";
import type { Scenes } from "./types";

/**
 * The AI pictures never call an AI. The agents are stubbed as installed (`stubAgents`), and a
 * proposal is made the way an agent makes one: a tool call to the app's own local MCP server
 * (`dist-electron/sigma-doc-mcp-server.cjs`, as `tests/electron/ai-proposal-fixtures.ts` does).
 */
const MODEL_PREFERENCES = { provider: "claude", claudeModel: "claude-sonnet-5-5", reasoningEffort: "low" };

/** Claude, signed in and chosen, from the next reload on. */
async function chooseClaude(session: Session): Promise<void> {
  await stubAgents(session.app, true);
  await session.page.evaluate((preferences) => {
    localStorage.setItem("sigma-studio:ai-edit-model-preferences", JSON.stringify(preferences));
  }, MODEL_PREFERENCES);
}

async function reload(session: Session): Promise<void> {
  await session.page.reload();
  await session.page.waitForFunction(() => Boolean(window.desktopAPI?.storage));
  await expect(session.page.locator(".startup-splash")).toBeHidden({ timeout: 60_000 });
  await resetClock(session);
}

/** Calls one tool of the local MCP server on `fileId`, which leaves a proposal waiting in the material. */
async function propose(session: Session, fileId: string, tool: string, args: Record<string, unknown>): Promise<void> {
  const client = new Client({ name: "sigma-docs-shots", version: "1.0.0" });
  try {
    await client.connect(new StdioClientTransport({
      command: await session.app.evaluate(() => process.execPath),
      args: [path.join(APP_ROOT, "dist-electron/sigma-doc-mcp-server.cjs")],
      env: { PATH: process.env.PATH ?? "", HOME: homedir(), ELECTRON_RUN_AS_NODE: "1", SIGMA_STUDIO_USER_DATA_DIR: session.profile },
      stderr: "pipe",
    }));
    const expectedRevision = (await session.page.evaluate(() => window.desktopAPI!.storage.listFiles())).find((file) => file.fileId === fileId)!.revision;
    const result = await client.callTool({ name: tool, arguments: { fileId, expectedRevision, ...args } });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
  } finally {
    await client.close().catch(() => undefined);
  }
}

/** A material with a proposal from `tool`, opened after the proposal exists (the file watcher may be late). */
async function openWithProposal(session: Session, tool: string, args: Record<string, unknown>): Promise<void> {
  await chooseClaude(session);
  await resetClock(session);
  const fileId = await addDocument(session.page, finishedSample());
  await propose(session, fileId, tool, args);
  await reload(session);
  await openMaterial(session.page, fileId);
  await expect(body(session.page)).toBeVisible({ timeout: 60_000 });
  await expect(proposalCard(session.page)).toBeVisible({ timeout: 30_000 });
  await expect(session.page.locator(".startup-splash")).toBeHidden({ timeout: 60_000 });
  await session.page.waitForTimeout(1500);
  await scrollToTop(session.page);
}

const proposalCard = (page: Page) => page.getByRole("region", { name: /編集案/ }).first();
/** The card's buttons sit beside the card, not inside its region. */
const decisions = (page: Page) => page.getByRole("group", { name: "破棄または適用" }).first();
const sidebar = (page: Page) => page.getByRole("complementary", { name: "サイドバー" });

async function openSideChat(page: Page): Promise<void> {
  if (!await sidebar(page).isVisible()) await page.getByRole("button", { name: "サイドバーを開く" }).click();
  const chatTab = sidebar(page).getByRole("tab", { name: "サイドチャット" });
  if (!await chatTab.isVisible()) await sidebar(page).getByRole("button", { name: "サイドチャット" }).click();
  await expect(sidebar(page).getByRole("tabpanel", { name: "サイドチャット" })).toBeVisible();
}

const PROBLEM = [
  "関数 $y=x^2-4x+3\\ (3 \\le x \\le 6)$ の最大値と最小値を求めよ。",
  "",
  "$x=6$ のとき最大値 15、$x=3$ のとき最小値 0",
].join("\n");

export const aiScenes: Scenes = {
  "ai-setup": async (session) => {
    const { page } = session;
    await openDocument(session, finishedSample());
    await scrollToTop(page);
    const open = page.getByRole("button", { name: "サイドバーを開く" });
    await session.shot("ed-sidebar-0.jpg", { marks: [{ target: open, label: "右サイドバーを開く", side: "left" }] });
    await open.click();
    const tools = sidebar(page).getByRole("region", { name: "ツール" });
    await expect(tools).toBeVisible();
    await session.shot("ed-sidebar-1.jpg", {
      marks: [
        { target: tools.getByRole("button", { name: "ファイル" }), label: "教材の一覧", side: "left" },
        { target: tools.getByRole("button", { name: "ブラウザ" }), label: "アプリ内ブラウザ", side: "left" },
        { target: tools.getByRole("button", { name: "サイドチャット" }), label: "AIチャット", side: "left" },
        { target: sidebar(page).getByRole("button", { name: "新しいタブを開く" }), label: "＋ タブを増やす", side: "bottom" },
      ],
    });
    await tools.getByRole("button", { name: "サイドチャット" }).click();
    const providers = sidebar(page).getByRole("radiogroup", { name: "AIプロバイダ" });
    await providers.getByRole("radio", { name: "ChatGPT" }).click();
    const login = sidebar(page).getByRole("button", { name: "ChatGPTでログイン" });
    await expect(login).toBeVisible();
    await session.shot("ed-chat-1.jpg", {
      marks: [
        { target: providers, label: "① AIを選ぶ（SIGMA AI／ChatGPT／Claude／Antigravity）", side: "bottom" },
        { target: login, label: "② はじめにログイン", side: "bottom" },
      ],
    });

    const menu = await openMenu(page, "AI");
    const settingsItem = menu.getByRole("menuitem", { name: "AI設定" });
    await session.shot("ed-ai-menu.jpg", { marks: [{ target: page.getByRole("navigation", { name: "メニュー" }).getByRole("button", { name: "AI", exact: true }), label: "① AI", side: "bottom" }, { target: settingsItem, label: "② AI設定", side: "right" }] });
    await settingsItem.click();
    const settings = page.getByRole("dialog", { name: /AI設定/ });
    await expect(settings).toBeVisible();
    await page.waitForTimeout(500);
    await session.shot("ed-ai-settings.jpg");
    await page.keyboard.press("Escape");
    await expect(settings).toBeHidden();

    await chooseClaude(session);
    await reload(session);
    await openSideChat(page);
    const panel = sidebar(page).getByRole("tabpanel", { name: "サイドチャット" });
    const picker = panel.getByRole("button", { name: /^プロバイダとモデルを選択/ });
    await expect(picker).toBeVisible();
    const box = await sidebar(page).boundingBox();
    await session.shot("ai-composer.jpg", {
      clip: box ?? undefined,
      marks: [
        { target: panel.getByRole("button", { name: /^履歴を表示/ }), label: "過去の会話", side: "left" },
        { target: panel.getByRole("button", { name: "新しいチャット" }), label: "新しい会話", side: "bottom" },
        { target: panel.getByRole("button", { name: "参照を解除" }), label: "対象の教材（@で追加）", side: "top" },
        { target: panel.getByRole("button", { name: "コンテキストを追加" }), label: "＋ 添付", side: "top" },
        { target: picker, label: "AIとモデルを選ぶ", side: "top" },
        { target: panel.getByRole("button", { name: "送信" }), label: "送信", side: "top" },
      ],
    });
    await picker.click();
    const choices = page.getByRole("menu").or(page.getByRole("dialog")).or(page.getByRole("listbox")).last();
    await expect(choices).toBeVisible();
    await session.shot("ai-picker.jpg", { clip: box ?? undefined, marks: [{ target: picker, label: "ここを押す", side: "top" }, { target: choices, label: "モデルと考える深さ（エフォート）", side: "top" }] });
  },

  "ai-request": async (session) => {
    const { page } = session;
    await chooseClaude(session);
    await reload(session);
    await openDocument(session, finishedSample());
    await scrollToTop(page);
    await selectText(page, "頂点と端点");
    const ask = page.getByRole("button", { name: "AIに追加" }).first();
    await session.shot("ai-sel-1.jpg", { marks: [{ target: ask, label: "AIに依頼", side: "bottom" }] });
    await ask.click();
    const request = page.getByRole("textbox", { name: "AIへの指示" }).filter({ visible: true }).last();
    await expect(request).toBeVisible();
    await request.click();
    await page.keyboard.type("この部分に、端点で最大になる例を1つ足して");
    await session.shot("ai-sel-2.jpg", { marks: [{ target: request, label: "選んだ部分について頼む", side: "bottom" }] });
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    // Closing it puts the selection back; click only after that.
    await expect(request).toBeHidden();

    await clickAfterText(page, "最大値・最小値を求めましょう。");
    await page.keyboard.press("ControlOrMeta+k");
    const inline = page.getByRole("textbox", { name: "AIへの指示" }).filter({ visible: true }).last();
    await expect(inline).toBeVisible();
    await inline.click();
    await page.keyboard.type("この段落の内容を図で示すために、y=x^2-4x+3 のグラフを右に入れて");
    await session.shot("ai-cmdk.jpg", { marks: [{ target: inline, label: "⌘K（Ctrl+K）で出る入力欄", side: "bottom" }] });
  },

  "ai-proposal": async (session) => {
    const { page } = session;
    await openWithProposal(session, "insert_content", { targetId: "p_end", content: { format: "markdown", markdown: PROBLEM } });
    const card = proposalCard(page);
    const tasks = page.getByRole("button", { name: /^AIタスク/ });
    await session.shot("ai-proposal.jpg", {
      marks: [
        { target: card, label: "AIの提案（まだ教材には入っていない）", side: "bottom" },
        { target: decisions(page).getByRole("button", { name: "破棄" }), label: "破棄", side: "left" },
        { target: decisions(page).getByRole("button", { name: "適用" }), label: "適用", side: "top" },
      ],
    });
    // Pointing at the button opens the list.
    await hoverSlowly(page, tasks);
    const list = page.getByRole("region", { name: "AIタスク" });
    await expect(list).toBeVisible();
    await session.shot("ai-tasks.jpg", { marks: [{ target: list, label: "AIタスク：実行中・提案ありの作業が並ぶ", side: "right" }] });
    await list.getByRole("button", { name: "閉じる" }).click();
    await expect(list).toBeHidden();
    await decisions(page).getByRole("button", { name: "適用" }).click();
    await expect(card).toBeHidden({ timeout: 30_000 });
    await page.mouse.click(1450, 800);
    await scrollToTop(page);
    const inserted = body(page).getByText("最大値 15").first();
    await expect(inserted).toBeVisible();
    await session.shot("ai-applied.jpg", { marks: [{ target: inserted, label: "教材に入った", side: "right" }] });
  },

  "ai-followup": async (session) => {
    const { page } = session;
    await openWithProposal(session, "insert_graph", { targetId: "p_intro", x: 80, y: 120, w: 240, h: 180, curves: [{ id: "c1", expr: "x^2-4*x+3" }] });
    const card = proposalCard(page);
    const ghost = page.locator(".ai-diff-ghost-shape").first();
    await session.shot("ai-graph-proposal.jpg", { marks: [{ target: ghost.or(card).first(), label: "提案のグラフが文字と重なっている", side: "right", pad: 6 }] });
    await decisions(page).getByRole("button", { name: "破棄" }).click();
    await page.waitForTimeout(500);
    // Discarding asks for an optional reason first.
    const confirm = page.getByRole("button", { name: "破棄", exact: true }).filter({ visible: true }).last();
    await expect(page.getByText("破棄する理由（任意）")).toBeVisible();
    await session.shot("ai-discard.jpg", {
      marks: [
        { target: decisions(page).getByRole("button", { name: "破棄" }), label: "① ×", side: "right" },
        { target: confirm, label: "② 理由は書かなくてよい", side: "right" },
      ],
    });
  },
};
