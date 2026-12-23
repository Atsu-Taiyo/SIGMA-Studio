import { _electron as electron, expect, test, type Page } from "@playwright/test";
import { rm } from "node:fs/promises";
import path from "node:path";
import { createBlankDocument } from "@/lib/blank-document";
import { getDefaultPageLayout, type SigmaDocument } from "@/features/document";
import { launchEnv, seedProfile, withSharedMaterial } from "./ai-proposal-fixtures";
import { openMaterial } from "./open-material";

/**
 * Enter や改ページの直後に打った文字は、打った順に入る。
 *
 * 新しい行の頭を指すキャレットは、描き直しの後で配られる。遅い機械や大きい教材では、それより先に次の字が
 * 来る。以前は後から配られたキャレットが打った字の前へ戻り、「書きました」が「ました書き」になっていた。
 *
 * 起きるかどうかが機械の速さで変わらないように、画面のコマを止めている間に打つ。
 */
type Block = SigmaDocument["content"][number];
type Material = { page: Page; savedLines: () => Promise<string[]> };

const paragraph = (id: string, text: string) => ({ type: "paragraph" as const, id, children: [{ type: "text" as const, text }] });

/** 1 段の本文・段組み・問題文・解答。面ごとに、変更が教材へ届く経路が違う。 */
const PLACES = [["p_body", "一段の本文"], ["p_column", "左の段"], ["p_prompt", "問題文"], ["p_solution", "解答"]] as const;
const CONTENT: SigmaDocument["content"] = [
  paragraph("p_body", "一段の本文"),
  {
    type: "layoutSection", id: "columns",
    layout: { columnCount: 2, columnStartIds: ["p_column", "p_right"], columnWidths: [5000, 5000] },
    children: [paragraph("p_column", "左の段"), paragraph("p_right", "右の段")],
  },
  {
    type: "problem", id: "problem", tags: [], lead: [], prompt: [paragraph("p_prompt", "問題文")],
    answer: { type: "math", expected: "" }, solution: [paragraph("p_solution", "解答")], hints: [],
  },
  paragraph("p_tail", "最後の本文"),
];
/** すべて打ち終えたあとの、段落ごとの文字。 */
const TYPED_LINES = [
  "一段の本文", "書きました", "abcdef",
  "左の段", "書きました", "abcdef", "右の段",
  "問題文", "書きました", "abcdef",
  "解答", "書きました", "abcdef",
  "最後の本文", "ghijkl",
];

/** 保存された教材や共有サーバーの教材から、段落の文字を文書の順に集める。 */
function linesOf(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(linesOf);
  if (!value || typeof value !== "object") return [];
  const node = value as Partial<Block> & Record<string, unknown>;
  if (node.type === "paragraph") {
    return [((node.children ?? []) as Array<{ text?: string }>).map((child) => child.text ?? "").join("")];
  }
  return ["children", "lead", "prompt", "solution"].flatMap((key) => linesOf(node[key]));
}

type FrameHold = typeof globalThis & { __releaseFrames?: () => void };

/**
 * 画面のコマを、放すまで来ないようにする。入力の処理と React の描画は止まらない。
 * 放すと、溜まったコマを配り、後から配られるキャレットが届くまで数コマ待つ。
 */
async function holdFrames(page: Page): Promise<() => Promise<void>> {
  await page.evaluate(() => {
    const { requestAnimationFrame: request, cancelAnimationFrame: cancel } = window;
    const held = new Map<number, FrameRequestCallback>();
    let next = -1;
    window.requestAnimationFrame = (callback) => { held.set(next, callback); return next--; };
    window.cancelAnimationFrame = (id) => { if (!held.delete(id)) cancel.call(window, id); };
    (globalThis as FrameHold).__releaseFrames = () => {
      window.requestAnimationFrame = request;
      window.cancelAnimationFrame = cancel;
      held.forEach((callback) => request.call(window, callback));
    };
  });
  return () => page.evaluate(async () => {
    (globalThis as FrameHold).__releaseFrames!();
    for (let frame = 0; frame < 8; frame += 1) await new Promise(requestAnimationFrame);
  });
}

async function typeAfterEnter({ page, savedLines }: Material): Promise<void> {
  const block = (id: string) => page.locator(`.text-flow-editor [data-sigma-doc-id="${id}"]`).first();
  /** 段落の末尾にキャレットを置く。段落の幅の中央は、短い文の右になる。 */
  const clickAtEnd = async (id: string, text: string) => {
    await block(id).click();
    await expect.poll(() => page.evaluate((blockId) => {
      const selection = window.getSelection()!;
      const element = document.querySelector(`.text-flow-editor [data-sigma-doc-id="${blockId}"]`);
      if (!selection.isCollapsed || !element?.contains(selection.anchorNode)) return null;
      const before = document.createRange();
      before.setStart(element, 0);
      before.setEnd(selection.anchorNode!, selection.anchorOffset);
      return before.toString();
    }, id)).toBe(text);
  };
  const ime = await page.context().newCDPSession(page);
  const convert = async (steps: string[]) => {
    for (const text of steps) await ime.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
  };

  for (const [id, text] of PLACES) {
    // キーで打つ。コマを放した後の「def」が、キャレットの今の位置に入る。
    await clickAtEnd(id, text);
    let release = await holdFrames(page);
    await page.keyboard.press("Enter");
    await page.keyboard.type("abc");
    await release();
    await page.keyboard.type("def");

    // 日本語入力。変換している間にコマが来て、確定した後に次の語を打つ。
    await clickAtEnd(id, text);
    release = await holdFrames(page);
    await page.keyboard.press("Enter");
    await convert(["か", "かき"]);
    await release();
    await ime.send("Input.insertText", { text: "書き" });
    await convert(["ま", "まし", "ました"]);
    await ime.send("Input.insertText", { text: "ました" });
  }

  // 改ページの後ろの新しい段落。
  await clickAtEnd("p_tail", "最後の本文");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/改ページ");
  await expect(page.locator(".slash-command-popover")).toContainText("改ページ");
  const release = await holdFrames(page);
  await page.keyboard.press("Enter");
  await page.keyboard.type("ghi");
  await release();
  await page.keyboard.type("jkl");

  await expect.poll(savedLines, { timeout: 30_000 }).toEqual(TYPED_LINES);
  const shown = await page.locator(".page-flow .text-flow-editor p[data-sigma-doc-id]").allTextContents();
  expect(shown.map((line) => line.replace(/\u200b/g, "")).filter(Boolean)).toEqual(TYPED_LINES);
}

test("text typed right after Enter or a page break keeps its order in a local material", async () => {
  test.setTimeout(180_000);
  const root = path.resolve(__dirname, "../..");
  const profile = await seedProfile("sigma-typing-after-enter-");
  const app = await electron.launch({ args: [root], cwd: root, env: launchEnv(profile) });
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => Boolean(window.desktopAPI));
    const document: SigmaDocument = { ...createBlankDocument("Enter の直後の入力"), content: CONTENT, pageLayout: getDefaultPageLayout() };
    const fileId = await page.evaluate(async (input) => {
      localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true }));
      localStorage.setItem("sigma-studio:github-star-dismissed:v1", "1");
      localStorage.setItem("sigma-studio:usage-guide-dismissed:v1", "1");
      return (await window.desktopAPI!.storage.createFileFromDocument({ document: input })).file.fileId;
    }, document);
    await openMaterial(page, fileId);
    await expect(page.locator(".startup-splash")).toBeHidden({ timeout: 60_000 });
    await (await app.browserWindow(page)).evaluate((win) => win.setContentSize(1400, 1050));
    const savedLines = async () => linesOf((await page.evaluate((id) => window.desktopAPI!.storage.loadDocument(id), fileId))?.content);
    await typeAfterEnter({ page, savedLines });
  } finally {
    await app.close().catch(() => {});
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
  }
});

test("text typed right after Enter or a page break keeps its order in a shared material", async () => {
  test.setTimeout(240_000);
  await withSharedMaterial("typing-after-enter-shared", async ({ page, remote }) => {
    // 共有サーバーに着いた教材。相手の画面に出るのは、これと同じもの。
    await typeAfterEnter({ page, savedLines: async () => linesOf(remote.project().content) });
  }, { proposal: "none", content: CONTENT });
});
