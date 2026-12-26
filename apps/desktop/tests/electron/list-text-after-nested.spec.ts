import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { _electron as electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import type { ListNode, ParagraphNode, SigmaDocument } from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";
import { captureEditorPages, inspectPdf, waitForEditorSettled, type PdfTextItem } from "./pdf-parity-metrics";
import { openForParity, openPreviewAndExportTwice } from "./pdf-parity-session";

/**
 * 項目の中で、入れ子のリストの後にも文を続ける (item 308。東大 2024 第3問の「ある時刻で P が次の
 * いずれかにいる。(箇条書き) ことを示せ。」)。続きの文は入れ子のリストの下に、項目の字下げのまま出る。
 * 編集画面と保存した PDF で同じ位置に来ることを、文字の位置で比べる。
 */

const text = (value: string) => [{ type: "text" as const, text: value }];
const paragraph = (id: string, value: string): ParagraphNode => ({ type: "paragraph", id, children: text(value) });

const LEAD = "ある時刻で P が次のいずれかにいる。";
const CASES = ["頂点 A にいる。", "辺 BC 上にいる。"];
const AFTER = "ことを示せ。";
const NEXT = "次の小問の文。";

function material(): SigmaDocument {
  const list: ListNode = {
    type: "list", id: "questions", listType: "ordered", markerStyle: "paren",
    items: [
      {
        type: "listItem", id: "q1", children: text(LEAD),
        continuations: [paragraph("q1_after", AFTER)],
        nested: [{
          type: "list", id: "q1_cases", listType: "bullet",
          items: CASES.map((value, index) => ({ type: "listItem" as const, id: `q1_case_${index}`, children: text(value) })),
        }],
        nestedAfter: [0],
      },
      { type: "listItem", id: "q2", children: text(NEXT) },
    ],
  };
  return { ...createBlankDocument("入れ子の後の文"), content: [paragraph("first", "第3問"), list] };
}

type Line = { str: string; x: number; top: number };

/** 編集画面の 1 ページ目で、各文の始まりの位置 (ページの左上から px)。 */
async function editorLines(page: Page): Promise<Line[]> {
  const { textRuns } = await captureEditorPages(page, [0], { captureImages: false });
  const runs = textRuns.get(0) ?? [];
  return [LEAD, ...CASES, AFTER, NEXT].map((value) => {
    const run = runs.find((candidate) => candidate.str.includes(value.slice(0, 4)));
    if (!run) throw new Error(`編集画面に「${value}」が無い`);
    return { str: value, x: run.chars?.[0]?.x ?? run.x, top: run.baselineY };
  });
}

/** 保存した PDF の 1 ページ目で、各文の始まりの位置 (px)。PDF の文字は行の中で細かく分かれるので、行ごとにつなぐ。 */
function pdfLines(items: readonly PdfTextItem[]): Line[] {
  const rows = new Map<number, PdfTextItem[]>();
  for (const item of items) {
    const key = [...rows.keys()].find((baseline) => Math.abs(baseline - item.baselineY) < 2) ?? item.baselineY;
    rows.set(key, [...(rows.get(key) ?? []), item]);
  }
  return [LEAD, ...CASES, AFTER, NEXT].map((value) => {
    const wanted = value.replace(/\s/g, "");
    for (const [baseline, row] of rows) {
      const glyphs = [...row].sort((a, b) => a.x - b.x).flatMap((item) => {
        const chars = [...item.str.replace(/\s/g, "")];
        return chars.map((ch, index) => ({ ch, x: item.x + (item.width * index) / chars.length }));
      });
      const at = glyphs.map((glyph) => glyph.ch).join("").indexOf(wanted);
      if (at >= 0) return { str: value, x: glyphs[at].x, top: baseline };
    }
    throw new Error(`PDF に「${value}」が無い`);
  });
}

/** 文の並びと字下げ。続きの文は入れ子の下で、項目の文と同じ左端。入れ子は項目より右。 */
function expectTextAfterNested(lines: Line[], surface: string) {
  const [lead, caseA, caseB, after, next] = lines;
  expect(lines.map((line) => line.top), `${surface}: 上から ${lines.map((line) => line.str).join(" → ")} の順`)
    .toEqual([...lines.map((line) => line.top)].sort((a, b) => a - b));
  expect(caseB.top, `${surface}: 続きの文が入れ子の下`).toBeLessThan(after.top);
  expect(Math.abs(after.x - lead.x), `${surface}: 続きの文が項目の字下げのまま`).toBeLessThanOrEqual(2);
  expect(caseA.x, `${surface}: 入れ子は項目より右`).toBeGreaterThan(lead.x + 4);
  expect(Math.abs(next.x - lead.x), `${surface}: 次の項目の文も同じ字下げ`).toBeLessThanOrEqual(2);
}

test("text after a nested list stays under it, at the item's indent, in the editor and the saved PDF", async ({}, testInfo) => {
  test.setTimeout(240_000);
  const opened = await openForParity(material(), "first");
  try {
    const { page, app } = opened;
    await waitForEditorSettled(page);
    // 写真を先に残す (直す前のビルドでも同じ手順で撮れるように)。
    const { images } = await captureEditorPages(page, [0]);
    writeFileSync(testInfo.outputPath("editor-page-1.png"), images.get(0)!.png);
    const editor = await editorLines(page);
    const order = await page.evaluate(() => {
      const item = document.querySelector('.page-flow [data-sigma-doc-id="q1"]')!.closest("li")!;
      return Array.from(item.children, (child) => (child.matches("ul, ol") ? "list" : child.getAttribute("data-sigma-doc-id")));
    });
    const output = testInfo.outputPath("text-after-nested.pdf");
    await openPreviewAndExportTwice(app, page, output, testInfo.outputPath("text-after-nested-again.pdf"));
    const saved = await inspectPdf(readFileSync(output));
    const first = saved.pages.find((item) => item.pageIndex === 0)!;
    writeFileSync(testInfo.outputPath("pdf-page-1.png"), first.image!.png);
    const pdf = pdfLines(first.textItems);

    // 編集画面の DOM でも、続きの文は入れ子のリストの後にある。
    expect(order).toEqual(["q1", "list", "q1_after"]);
    expectTextAfterNested(editor, "編集画面");
    expectTextAfterNested(pdf, "PDF");
    // 編集画面と PDF で、続きの文の位置が項目の文から同じだけ離れている。
    const offset = (lines: Line[]) => ({ x: lines[3].x - lines[0].x, y: lines[3].top - lines[0].top });
    expect(Math.abs(offset(pdf).x - offset(editor).x)).toBeLessThanOrEqual(2);
    expect(Math.abs(offset(pdf).y - offset(editor).y)).toBeLessThanOrEqual(3);
  } finally {
    await opened.close();
  }
});

const APP_ROOT = path.resolve(__dirname, "../..");

async function launch(profile: string, file?: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.SIGMA_STUDIO_DEV_SERVER_URL;
  env.SIGMA_STUDIO_USER_DATA_DIR = profile;
  const app = await electron.launch({ args: [APP_ROOT, `--user-data-dir=${profile}`, ...(file ? [file] : [])], cwd: APP_ROOT, env });
  const page = await app.firstWindow();
  await page.waitForFunction(() => Boolean(window.desktopAPI));
  return { app, page };
}

async function waitForList(page: Page): Promise<void> {
  await expect(page.locator(".startup-splash")).toBeHidden({ timeout: 60_000 });
  await expect(page.locator('.page-flow [data-sigma-doc-id="q2"]')).toBeVisible({ timeout: 60_000 });
}

/** 項目 (1) の 1 行目の後に並ぶもの。入れ子のリストは "list"。 */
async function drawnOrder(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const item = document.querySelector('.page-flow [data-sigma-doc-id="q1"]')!.closest("li")!;
    return Array.from(item.children).slice(1).map((child) => (child.matches("ul, ol") ? "list" : (child.textContent ?? "").trim()));
  });
}

test("editing the text after the nested list keeps it there through saving and reopening", async () => {
  test.setTimeout(180_000);
  const profile = mkdtempSync(path.join(tmpdir(), "sigma-list-text-after-nested-"));
  const material0 = material();
  const file = path.join(profile, `${material0.metadata.title}.sigma`);
  writeFileSync(file, JSON.stringify(material0));
  let { app, page } = await launch(profile, file);
  try {
    await page.evaluate(async () => {
      localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true }));
      await window.desktopAPI!.settings!.setUiLocale!("ja");
    });
    await page.reload();
    await waitForList(page);
    const fileId = (await page.evaluate(() => window.desktopAPI!.storage.listFiles())).find((entry) => entry.title === material0.metadata.title)!.fileId;
    expect(await drawnOrder(page)).toEqual(["list", AFTER]);

    // 続きの文の行末に打ち足す (編集面が書き戻した項目でも、続きの文は入れ子の後のまま)。
    await page.locator('.page-flow [data-sigma-doc-id="q1_after"]').click();
    await page.evaluate(() => {
      const block = globalThis.document.querySelector('.page-flow [data-sigma-doc-id="q1_after"]')!;
      const walker = globalThis.document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
      let last: Text | null = null;
      for (let node = walker.nextNode(); node; node = walker.nextNode()) last = node as Text;
      window.getSelection()!.collapse(last!, last!.length);
    });
    await page.waitForTimeout(100);
    await page.keyboard.insertText("（証明）");
    const edited = `${AFTER}（証明）`;
    await expect.poll(() => drawnOrder(page)).toEqual(["list", edited]);

    const saved = async () => page.evaluate(async (id) => {
      const loaded = await window.desktopAPI!.storage.loadDocument(id);
      const list = loaded?.content.find((block) => block.id === "questions");
      if (list?.type !== "list") return null;
      const item = list.items[0];
      return {
        nestedAfter: item.nestedAfter,
        after: item.continuations?.map((block) => (block.type === "divider" ? "" : block.children.map((child) => (child.type === "text" ? child.text : "")).join(""))),
      };
    }, fileId);
    await expect.poll(saved, { timeout: 20_000 }).toEqual({ nestedAfter: [0], after: [edited] });

    await app.close();
    ({ app, page } = await launch(profile));
    await waitForList(page);
    expect(await drawnOrder(page)).toEqual(["list", edited]);
  } finally {
    await app.close().catch(() => undefined);
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
