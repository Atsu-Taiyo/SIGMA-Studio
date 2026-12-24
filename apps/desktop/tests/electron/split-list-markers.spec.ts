import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { rm } from "node:fs/promises";
import path from "node:path";
import { _electron as electron, expect, test, type Page } from "@playwright/test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { orderedListMarkerText, type ListNode, type OrderedListMarkerStyle, type ParagraphNode, type SigmaDocument } from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";
import { createBoxBlock } from "@/lib/box-blocks";
import { launchEnv, seedProfile } from "./ai-proposal-fixtures";
import { openMaterials } from "./open-material";
import { captureEditorPages, inspectPdf, waitForEditorSettled, type PageImage } from "./pdf-parity-metrics";
import { openForParity, openPdfPreview, savePdfFromPreview } from "./pdf-parity-session";

/**
 * ページや段をまたいで分かれたリストの番号が、編集画面でも保存した PDF でも左まで全部見えること。
 *
 * 分かれたブロックは、上下を隠した帯を 1 ページに 1 つずつ見せる。その帯が左も箱の端で切っていて、字下げより
 * 長い番号 (`10.`・`(viii)`) の左が消え、`10.` が `0.` と読めた。PDF の文字を取り出すと番号は正しいままなので、
 * 描かれた画素を見る。番号の左端が、文字の幅から決まる位置に来ていることを確かめる。
 * 左を切らないのは番号のためなので、箱の影など、ほかの物が左にだけ残らないことも見る。
 */

const ROOT = path.resolve(__dirname, "../..");
/** 番号を探す幅 (文の始まりから左へ、px)。見本で最も長い番号と、左の用紙の余白が入る。 */
const MARKER_REACH = 72;

const paragraph = (id: string, text: string): ParagraphNode => ({ type: "paragraph", id, children: [{ type: "text", text }] });

function numberedList(id: string, count: number, start = 1, markerStyle?: OrderedListMarkerStyle): ListNode {
  return {
    type: "list", id, listType: "ordered", start, markerStyle,
    items: Array.from({ length: count }, (_, index) => ({
      type: "listItem", id: `${id}_${index}`, children: [{ type: "text", text: "項目の文" }],
    })),
  };
}

/** 1 ページに 6 行ほどの小さい紙。どのリストも 2 つ以上のページ・段に分かれる。 */
function material(title: string, content: SigmaDocument["content"], columnCount: 1 | 2): SigmaDocument {
  return {
    ...createBlankDocument(title),
    content,
    pageLayout: {
      preset: "custom", orientation: "portrait", pageSize: { widthMm: columnCount === 1 ? 120 : 170, heightMm: 70 },
      marginsMm: { top: 10, right: 20, bottom: 10, left: 20 },
      flow: { type: "columns", columnCount, columnGapMm: columnCount === 1 ? 0 : 20 },
    },
  };
}

const decimals = (start: number, count: number) => Array.from({ length: count }, (_, index) => `${start + index}.`);
const ROMAN = ["(i)", "(ii)", "(iii)", "(iv)", "(v)", "(vi)", "(vii)", "(viii)", "(ix)", "(x)"];
/** ㊺〜㊿ のあとは丸の無い `51`。 */
const circled = (start: number, count: number) => Array.from({ length: count }, (_, index) => orderedListMarkerText("circled", start + index));

/** リストの id と、上から順の番号。 */
type Markers = Record<string, string[]>;

type DrawnMarker = { label: string; page: number; textStart: number; top: number; bottom: number; expectedLeft: number };

/**
 * 番号が来るはずの位置。見えている帯にある項目の、文の始まりから番号の文字の幅だけ左。
 * プレビューでは PDF に渡す紙面の窓を、カードでは編集画面を読む。分かれたブロックの正本と続きは、
 * 同じ項目を全部持っているので、その帯が見せている 1 つを選ぶ。
 */
async function readMarkers(page: Page, surface: "preview" | "proposalCard", markers: Markers): Promise<DrawnMarker[]> {
  return page.evaluate(({ surface, markers }) => {
    const measure = document.createElement("canvas").getContext("2d")!;
    const textRect = (item: Element) => {
      const range = document.createRange();
      range.selectNodeContents(item);
      return range.getClientRects()[0]!;
    };
    const isShown = (item: Element) => {
      const text = textRect(item);
      const continuation = item.closest(".editor-box-fragment-viewport, .page-flow-extension-fragment")?.getBoundingClientRect();
      if (continuation) return text.top > continuation.top - 1 && text.bottom < continuation.bottom + 1;
      const source = item.closest<HTMLElement>(".text-flow-box-fragment-source, [data-flow-extension-fragment-source]")!;
      const height = Number.parseFloat(source.style.getPropertyValue("--text-flow-box-fragment-visible-height")
        || source.style.getPropertyValue("--flow-extension-visible-height"));
      return text.bottom < source.getBoundingClientRect().top + height + 1;
    };
    const canvas = document.querySelector<HTMLElement>(".editor-canvas .page-canvas")!;
    const papers = Array.from(document.querySelectorAll(".paged-surface-page"));
    return Object.entries(markers).flatMap(([id, labels]) => labels.map((label, index) => {
      const copies = surface === "preview"
        ? papers.flatMap((paper) => Array.from(paper.querySelectorAll(`[data-sigma-doc-id="${id}_${index}"]`)))
        : Array.from(canvas.querySelectorAll(".page-flow-extension-node, .page-flow-extension-fragment"), (band) => band.querySelectorAll("li")[index]!);
      const shown = copies.filter(isShown);
      if (shown.length !== 1) throw new Error(`${id} ${label} is shown ${shown.length} times`);
      const item = shown[0]!;
      const text = textRect(item);
      const paper = item.closest(".paged-surface-page");
      const origin = (paper ?? canvas).getBoundingClientRect();
      const stride = Number(canvas.dataset.pageStride);
      const pageIndex = paper ? papers.indexOf(paper) : Math.floor((text.top - origin.top) / stride);
      const pageTop = paper ? origin.top : origin.top + pageIndex * stride;
      const { fontStyle, fontWeight, fontSize, fontFamily } = getComputedStyle(item);
      measure.font = `${fontStyle} ${fontWeight} ${fontSize} ${fontFamily}`;
      const size = measure.measureText(`${label} `);
      const textStart = text.left - origin.left;
      return {
        label, page: pageIndex, textStart, top: text.top - pageTop, bottom: text.bottom - pageTop,
        expectedLeft: textStart - size.width - size.actualBoundingBoxLeft,
      };
    }));
  }, { surface, markers });
}

/** 帯 (px) の中で、最も左にある文字や線の位置。何も無ければ null。 */
function leftmostInk(image: PageImage, left: number, right: number, top: number, bottom: number): number | null {
  for (let x = Math.max(0, Math.floor(left)); x < Math.min(image.width, right); x += 1) {
    for (let y = Math.max(0, Math.floor(top)); y < Math.min(image.height, bottom); y += 1) {
      const offset = (y * image.width + x) * 4;
      if (image.rgba[offset]! + image.rgba[offset + 1]! + image.rgba[offset + 2]! < 3 * 170) return x;
    }
  }
  return null;
}

function expectWholeMarkers(images: ReadonlyMap<number, PageImage>, markers: DrawnMarker[], surface: string): void {
  const wrong = markers.flatMap(({ label, page, textStart, top, bottom, expectedLeft }) => {
    const left = leftmostInk(images.get(page)!, textStart - MARKER_REACH, textStart - 1, top + 2, bottom - 2);
    return left !== null && Math.abs(left - expectedLeft) <= 2 ? [] : [{ label, page: page + 1, left, expectedLeft }];
  });
  expect(wrong, `${surface}: 番号の左端が本来の位置に無い`).toEqual([]);
}

/** 編集画面と、保存した PDF の各ページの画像。`read` は、保存する前に、開いている紙面を読む (保存すると閉じる)。 */
async function capture<T = void>(opened: Awaited<ReturnType<typeof openForParity>>, outputPath: (name: string) => string, read?: () => Promise<T>) {
  const { app, page } = opened;
  const pageCount = await waitForEditorSettled(page);
  const editor = (await captureEditorPages(page, Array.from({ length: pageCount }, (_, index) => index))).images;
  const output = outputPath("split-list.pdf");
  await openPdfPreview(page);
  const paper = await read?.() as T;
  await savePdfFromPreview(app, page, output);
  const saved = await inspectPdf(readFileSync(output));
  expect(saved.pageCount).toBe(pageCount);
  const pdf = new Map(saved.pages.map((item) => [item.pageIndex, item.image!]));
  pdf.forEach((image, index) => writeFileSync(outputPath(`pdf-page-${index + 1}.png`), image.png));
  return { editor, pdf, paper };
}

test("a list split across pages keeps its numbers whole in the editor and the saved PDF", async ({}, testInfo) => {
  test.setTimeout(240_000);
  const nested: ListNode = {
    type: "list", id: "outer", listType: "bullet",
    items: [{ type: "listItem", id: "outer_item", children: [{ type: "text", text: "親の項目" }], nested: [numberedList("nested", 9, 996)] }],
  };
  const box = createBoxBlock("fancybox", "", { id: "box", bodyId: "box_body" });
  box.frame = { ...box.frame, titleVisible: false };
  box.blocks = [numberedList("boxed", 8, 1996)];
  const markers: Markers = {
    digits: decimals(1, 16),
    roman: ROMAN,
    upperRoman: ROMAN.map((label) => label.toUpperCase()),
    circled: circled(45, 10),
    hundreds: decimals(96, 8),
    nested: decimals(996, 9),
    boxed: decimals(1996, 8),
    framed: decimals(1996, 8),
  };
  const opened = await openForParity(material("分かれたリストの番号", [
    paragraph("first", "はじめの文"),
    numberedList("digits", 16),
    numberedList("roman", 10, 1, "parenLowerRoman"),
    numberedList("upperRoman", 10, 1, "parenUpperRoman"),
    numberedList("circled", 10, 45, "circled"),
    numberedList("hundreds", 8, 96),
    nested,
    box,
    { type: "problem", id: "problem", tags: [], lead: [], prompt: [numberedList("framed", 8, 1996)], solution: [], hints: [], frame: { enabled: true } },
    paragraph("last", "終わりの文"),
  ], 1), "first");
  try {
    const { editor, pdf, paper: drawn } = await capture(opened, (name) => testInfo.outputPath(name), () => readMarkers(opened.page, "preview", markers));
    for (const [id, labels] of Object.entries(markers)) {
      const pages = drawn.splice(0, labels.length);
      expect(new Set(pages.map((marker) => marker.page)).size, `${id} が分かれていない`).toBeGreaterThan(1);
      expectWholeMarkers(editor, pages, `編集画面 ${id}`);
      expectWholeMarkers(pdf, pages, `PDF ${id}`);
    }
  } finally {
    await opened.close();
  }
});

test("a list split across columns shows its numbers, and nothing else, outside its column", async ({}, testInfo) => {
  test.setTimeout(240_000);
  const list = numberedList("wide", 10, 96);
  // 途中で折り返せない数式。段の右端で切れ、隣の段にも横スクロールにも出ない。
  list.items.forEach((item, index) => item.children.push({
    type: "mathInline", id: `formula_${index}`, display: "inline", tex: Array.from({ length: 22 }, (_, term) => `a_{${term}}`).join("+"),
  }));
  const opened = await openForParity(material("段をまたぐリストの番号", [
    paragraph("first", "左の段の文。左の段の文。左の段の文。"),
    list,
    paragraph("last", "終わりの文"),
  ], 2), "first");
  try {
    const { page } = opened;
    await waitForEditorSettled(page);
    // 続きの帯の左に広げた所は、左の段の文へのクリックを受け取らない。
    await page.locator('.page-flow [data-sigma-doc-id="first"]').click();
    expect(await page.evaluate(() => window.getSelection()!.anchorNode!.parentElement!.closest("[data-sigma-doc-id]")!.getAttribute("data-sigma-doc-id"))).toBe("first");
    expect(await page.locator(".page-mode").evaluate((scroller) => scroller.scrollWidth - scroller.clientWidth)).toBe(0);

    const { editor, pdf, paper: drawn } = await capture(opened, (name) => testInfo.outputPath(name), () => readMarkers(page, "preview", { wide: decimals(96, 10) }));
    expect(new Set(drawn.map((marker) => `${marker.page}:${marker.textStart > 300}`)).size).toBeGreaterThan(2);
    expectWholeMarkers(editor, drawn, "編集画面");
    expectWholeMarkers(pdf, drawn, "PDF");

    // 段の間 (20mm) のうち番号の届かない左側と、本文の下の余白には、何も出ない。
    const px = 96 / 25.4;
    const gapStart = (20 + 55) * px + 3;
    for (const [surface, images] of [["編集画面", editor], ["PDF", pdf]] as const) {
      images.forEach((image, index) => {
        expect(leftmostInk(image, gapStart, gapStart + 8 * px, 10 * px, 60 * px), `${surface} ${index + 1}ページの段の間`).toBeNull();
        expect(leftmostInk(image, 4, image.width - 4, 62 * px, 69 * px), `${surface} ${index + 1}ページの下の余白`).toBeNull();
      });
    }
  } finally {
    await opened.close();
  }
});

test("a split box with a list drops its shadow, and a whole box keeps it", async ({}, testInfo) => {
  test.setTimeout(240_000);
  // 影は枠の左へ 14px。分かれた箱では、左を切らない帯の左にだけ残っていた。
  const shadowBox = (id: string, count: number) => {
    const box = createBoxBlock("fancybox", "", { id, bodyId: `${id}_body` });
    box.frame = { ...box.frame, titleVisible: false, decorations: [{ type: "shadow", offsetXPx: -14, offsetYPx: 0, color: "#666666" }] };
    box.blocks = [numberedList(`${id}_list`, count)];
    return box;
  };
  const opened = await openForParity(material("分かれた箱の影", [
    paragraph("first", "はじめの文"),
    shadowBox("split", 14),
    { ...shadowBox("whole", 2), pagination: { break: true } },
  ], 1), "first");
  try {
    const { editor, pdf } = await capture(opened, (name) => testInfo.outputPath(name));
    const px = 96 / 25.4;
    for (const [surface, images] of [["編集画面", editor], ["PDF", pdf]] as const) {
      // 左の余白のうち、影の届く所。ページごとに、最も左の濃い画素の、本文の左端からの位置。
      const shadows = Array.from({ length: images.size }, (_, page) => {
        const left = leftmostInk(images.get(page)!, 20 * px - 20, 20 * px - 2, 10 * px, 60 * px);
        return left === null ? null : Math.round(20 * px - left);
      });
      const whole = shadows.pop();
      expect(shadows.length, `${surface}: 箱が分かれていない`).toBeGreaterThan(1);
      expect(shadows.filter((shadow) => shadow !== null), `${surface}: 分かれた箱に影が出ている`).toEqual([]);
      expect(Math.abs(whole! - 14), `${surface}: 分かれない箱の影が無い`).toBeLessThanOrEqual(2);
    }
  } finally {
    await opened.close();
  }
});

/** 濃い画素の数。帯 (px) の中だけを数える。 */
function inkCount(image: PageImage, left: number, right: number, top: number, bottom: number): number {
  let count = 0;
  for (let x = Math.max(0, Math.floor(left)); x < Math.min(image.width, right); x += 1) {
    for (let y = Math.max(0, Math.floor(top)); y < Math.min(image.height, bottom); y += 1) {
      const offset = (y * image.width + x) * 4;
      if (image.rgba[offset]! + image.rgba[offset + 1]! + image.rgba[offset + 2]! < 3 * 170) count += 1;
    }
  }
  return count;
}

test("a titled box split across pages shows its whole title in the editor and the saved PDF", async ({}, testInfo) => {
  test.setTimeout(240_000);
  // item 377: 見出しの札 (`box-frame--title-plate`) は枠線の上へ持ち上がっている。分かれた箱の最初の帯が
  // 箱の上端で切っていたので、見出しの上側 (札の上の線と文字の上半分) が消えていた。
  const titled = (id: string, count: number) => {
    const box = createBoxBlock("itembox", "見出しの文字", { id, bodyId: `${id}_body` });
    box.blocks = Array.from({ length: count }, (_, index) => paragraph(`${id}_${index}`, "箱の中の文"));
    return box;
  };
  const opened = await openForParity(material("分かれた箱の見出し", [
    paragraph("first", "はじめの文"),
    titled("split", 10),
    { ...titled("whole", 1), pagination: { break: true } },
  ], 1), "first");
  try {
    // PDF に渡す紙面の窓で、見出しの位置 (その紙の左上から) を読む。続きの帯の複製にも見出しがあるが、
    // 帯の外なので見えない。
    const { editor, pdf, paper: titles } = await capture(opened, (name) => testInfo.outputPath(name), () => opened.page.evaluate(() => {
      const papers = Array.from(document.querySelectorAll(".paged-surface-page"));
      return Object.fromEntries(["split", "whole"].map((id) => {
        const shown = papers.flatMap((paper, page) => {
          const origin = paper.getBoundingClientRect();
          return Array.from(paper.querySelectorAll(`[data-sigma-doc-id="${id}"] .sigma-doc-box-title`))
            .filter((title) => !title.closest(".editor-box-fragment-viewport"))
            .map((title) => title.getBoundingClientRect())
            .filter((rect) => rect.bottom > origin.top && rect.top < origin.bottom)
            .map((rect) => ({ page, left: rect.left - origin.left, right: rect.right - origin.left, top: rect.top - origin.top, bottom: rect.bottom - origin.top }));
        });
        if (shown.length !== 1) throw new Error(`${id} title is shown ${shown.length} times`);
        return [id, shown[0]!];
      }));
    }));
    const split = titles.split!;
    const whole = titles.whole!;
    expect(split.page, "見出しの箱が分かれていない").toBeLessThan(whole.page);
    expect(Math.abs((split.right - split.left) - (whole.right - whole.left))).toBeLessThanOrEqual(1);
    for (const [surface, images] of [["編集画面", editor], ["PDF", pdf]] as const) {
      // 見出しの札の外形と、その上下 4px。分かれない同じ箱の見出しと同じだけ描かれていること。
      const ink = (title: typeof split) => inkCount(images.get(title.page)!, title.left - 4, title.right + 4, title.top - 4, title.bottom + 4);
      const reference = ink(whole);
      expect(reference, `${surface}: 分かれない箱の見出しが描かれていない`).toBeGreaterThan(50);
      expect(Math.abs(ink(split) - reference), `${surface}: 分かれた箱の見出しが欠けている`).toBeLessThanOrEqual(reference * 0.05);
    }
  } finally {
    await opened.close();
  }
});

test("an AI proposal split across pages keeps its list numbers whole", async ({}, testInfo) => {
  const profile = await seedProfile("sigma-split-list-proposal-");
  const app = await electron.launch({ args: [ROOT, "--force-device-scale-factor=1"], cwd: ROOT, env: launchEnv(profile) });
  const client = new Client({ name: "split-list-markers", version: "1" });
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => Boolean(window.desktopAPI));
    await page.evaluate(() => {
      localStorage.setItem("sigma-studio:ui-layout-preference", JSON.stringify({ mode: "docs", onboardingCompleted: true }));
      localStorage.setItem("sigma-studio:github-star-dismissed:v1", "1");
      localStorage.setItem("sigma-studio:usage-guide-dismissed:v1", "1");
    });
    const source = material("分かれた提案の番号", [paragraph("first", "はじめの文"), paragraph("last", "終わりの文")], 1);
    const { file } = await page.evaluate((input) => window.desktopAPI!.storage.createFileFromDocument({ document: input }), source);
    await client.connect(new StdioClientTransport({
      command: await app.evaluate(() => process.execPath),
      args: [path.join(ROOT, "dist-electron/sigma-doc-mcp-server.cjs")],
      env: { PATH: process.env.PATH ?? "", HOME: homedir(), ELECTRON_RUN_AS_NODE: "1", SIGMA_STUDIO_USER_DATA_DIR: profile },
      stderr: "pipe",
    }));
    const expectedRevision = (await page.evaluate(() => window.desktopAPI!.storage.listFiles())).find((item) => item.fileId === file.fileId)!.revision;
    const labels = decimals(996, 10);
    const inserted = await client.callTool({ name: "insert_content", arguments: {
      fileId: file.fileId, expectedRevision, targetId: "first",
      content: { format: "markdown", markdown: labels.map((label) => `${label} 提案の文`).join("\n") },
    } });
    expect(inserted.isError, JSON.stringify(inserted)).not.toBe(true);
    // 提案を入れてから開く。開いたままの教材へは OS のファイル監視の通知で届き、Mac では数秒遅れることも、届かないこともある。
    await openMaterials(page, [file.fileId]);
    await (await app.browserWindow(page)).evaluate((win) => win.setContentSize(1400, 1000));
    await expect(page.locator(".startup-splash")).toBeHidden();
    await expect(page.locator(".page-flow-extension-fragment").first()).toBeAttached();
    const pageCount = await waitForEditorSettled(page);
    const { images } = await captureEditorPages(page, Array.from({ length: pageCount }, (_, index) => index));
    images.forEach((image, index) => writeFileSync(testInfo.outputPath(`editor-page-${index + 1}.png`), image.png));

    const drawn = await readMarkers(page, "proposalCard", { proposal: labels });
    expect(new Set(drawn.map((marker) => marker.page)).size).toBeGreaterThan(1);
    expectWholeMarkers(images, drawn, "提案のカード");
  } finally {
    await client.close().catch(() => {});
    await app.close().catch(() => {});
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
  }
});
