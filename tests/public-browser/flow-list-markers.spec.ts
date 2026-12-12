import { expect, test as base, type Page } from "@playwright/test";
import type { SigmaDocument } from "@sigma-studio/viewer";
import { bundleViewer, mountViewer, openViewerHost } from "./viewer-page";

/**
 * リストの番号が、流す形でも紙面でも切れないこと。
 *
 * 番号は字下げの左へぶら下がり、字下げより幅の広い番号 (`10.`・`(viii)`・字下げを狭めたリスト) は本文の左へはみ出す
 * (アプリの編集画面と PDF も同じ)。はみ出した先で切ると、`10.` が `0.` という別の番号に見える。切れてもレイアウトの値は
 * 変わらないので、番号だけに色を付けて画面を撮り、描かれた幅を、どこにも切られない所に置いた同じ番号の幅と比べる。
 *
 * WebKit と Firefox では `pnpm run editor:example:build && pnpm run test:public-browser:engines` で流す (CI は Chromium だけ)。
 */
const FLOW_WIDTHS = [360, 768, 1280] as const;
const PAPER_WIDTHS = [360, 1280] as const;
/** 番号の色。ほかの文字と線は灰色なので、色の付いた画素だけを数える。 */
const MARKER_COLOR = "#c2410c";

/** Linux の Chromium は文字の縁に色の付いた画素を作る (LCD)。番号の色と数えないように切る。 */
const test = base.extend({
  launchOptions: [async ({ launchOptions, browserName }, use) => {
    await use(browserName === "chromium"
      ? { ...launchOptions, args: [...(launchOptions.args ?? []), "--disable-lcd-text"] }
      : browserName === "firefox"
        ? { ...launchOptions, firefoxUserPrefs: { ...launchOptions.firefoxUserPrefs, "browser.cache.disk.enable": false } }
        : launchOptions);
  }, { scope: "worker" }],
  deviceScaleFactor: 2,
});

const LONG_TEX = Array.from({ length: 16 }, (_, index) => `a_{${index}}x^{${index}}`).join("+");

type Block = Record<string, unknown>;
type MarkerStyle = "paren" | "parenLowerAlpha" | "parenUpperAlpha" | "parenLowerRoman" | "parenUpperRoman";
interface ListOptions {
  markerStyle?: MarkerStyle;
  start?: number;
  count?: number;
  indentEm?: number;
  /** 項目の文字の書式。番号も同じ書体・大きさになる。 */
  run?: Block;
  /** 最初の項目の前に置く、1 行に収まらない式。 */
  longMath?: boolean;
  /** 最初の項目に入れ子にするリスト。 */
  nested?: Block;
}

const paragraph = (id: string, text = "本文の左端"): Block => ({ type: "paragraph", id, children: [{ type: "text", text }] });
const list = (id: string, { markerStyle, start, count = 2, indentEm, run, longMath, nested }: ListOptions): Block => ({
  type: "list",
  id,
  listType: "ordered",
  ...(markerStyle ? { markerStyle } : {}),
  ...(start ? { start } : {}),
  ...(indentEm === undefined ? {} : { indentEm }),
  items: Array.from({ length: count }, (_, index) => ({
    type: "listItem",
    id: `${id}_${index}`,
    children: [
      { type: "text", text: "項目", ...run },
      ...(longMath && index === 0 ? [{ type: "mathInline", id: `${id}_math`, tex: LONG_TEX, display: "inline" }] : []),
    ],
    ...(nested && index === 0 ? { nested: [nested] } : {}),
  })),
});
/** 幅の広い番号と、教材が字下げを決めたリスト。 */
const wideMarkerLists = (name: string): Block[] => [
  paragraph(`${name}_p`),
  list(`${name}_roman`, { markerStyle: "parenLowerRoman", count: 8 }),
  list(`${name}_decimal`, { start: 9, count: 3 }),
  list(`${name}_paren`, { markerStyle: "paren", start: 9 }),
  list(`${name}_alpha`, { markerStyle: "parenUpperAlpha" }),
  list(`${name}_upper`, { markerStyle: "parenUpperRoman", count: 8 }),
  list(`${name}_narrow`, { markerStyle: "paren", indentEm: 1 }),
  list(`${name}_deep`, { markerStyle: "paren", indentEm: 4 }),
  list(`${name}_large`, { start: 9, run: { fontSize: 16 } }),
  list(`${name}_bold`, { markerStyle: "paren", start: 9, run: { marks: ["bold"] } }),
  list(`${name}_outer`, {
    markerStyle: "parenLowerRoman",
    start: 7,
    nested: list(`${name}_inner`, { start: 9, nested: list(`${name}_innermost`, { markerStyle: "parenLowerRoman", start: 7 }) }),
  }),
];
const problem = (id: string, rest: Block): Block => ({ type: "problem", id, tags: [], lead: [], prompt: [], hints: [], solution: [], ...rest });

/** どちらの形でも使う教材。 */
const MATERIAL: Block[] = [
  ...wideMarkerLists("body"),
  problem("framed", { prompt: wideMarkerLists("framed"), frame: { enabled: true, styleId: "simple" } }),
  problem("numbered", { lead: wideMarkerLists("numbered"), numbering: { enabled: true, value: 1, fontSize: 12 } }),
  { type: "boxBlock", id: "box", styleId: "simple", blocks: wideMarkerLists("box") },
];
const COLUMNS: Block = {
  type: "layoutSection",
  id: "section",
  layout: { columnCount: 2, columnStartIds: ["left_p", "right_p"] },
  children: [...wideMarkerLists("left"), ...wideMarkerLists("right")],
};
/** 紙面では何ページにもまたがり、行の切れ目で切った断片として描かれる。 */
const LONG_LIST = list("long", { count: 60 });

const FIXED_PITCH_FONT = "Menlo, Monaco, Consolas, monospace";
/** 等幅の書体では `.` も空白も数字と同じ幅を取り、`1.` や `•` から字下げをはみ出す。番号に書体が届く道ごとに 1 組ずつ。 */
const FIXED_PITCH_MATERIAL: Block[] = [
  ...fixedPitchLists("run", { fontFamily: FIXED_PITCH_FONT }),
  ...fixedPitchLists("bold", { fontFamily: FIXED_PITCH_FONT, marks: ["bold"] }),
  problem("problem", { prompt: fixedPitchLists("problem"), fontFamily: FIXED_PITCH_FONT }),
  { type: "boxBlock", id: "box", styleId: "simple", frame: { bodyFontFamily: FIXED_PITCH_FONT }, blocks: fixedPitchLists("box") },
];

function fixedPitchLists(name: string, run?: Block): Block[] {
  return [
    paragraph(`${name}_p`),
    list(`${name}_decimal`, { count: 10, run }),
    list(`${name}_paren`, { markerStyle: "paren", run }),
    list(`${name}_roman`, { markerStyle: "parenLowerRoman", count: 8, run }),
    list(`${name}_upper`, { markerStyle: "parenUpperRoman", count: 8, run }),
    { ...list(`${name}_bullet`, { run }), listType: "bullet" },
    list(`${name}_outer`, { run, nested: list(`${name}_inner`, { markerStyle: "parenUpperAlpha", run }) }),
  ];
}

for (const width of FLOW_WIDTHS) {
  test(`flow HTML draws every list marker whole at ${width}px`, async ({ page }) => {
    const { renderSigmaDocHtml } = await import("@sigma-studio/viewer/server");
    const { html, errors } = renderSigmaDocHtml(createDocument([...MATERIAL, COLUMNS]));
    expect(errors).toEqual([]);
    await openHost(page, width, html);

    await expectWholeMarkers(page, "[data-sigma-doc-flow]");
    // 番号のために左へ広げた分で、ページが横に送れるようにはならない。
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}

for (const width of FLOW_WIDTHS) {
  test(`flow HTML draws every list marker whole in a fixed-pitch font at ${width}px`, async ({ page }) => {
    const { renderSigmaDocHtml } = await import("@sigma-studio/viewer/server");
    const { html, errors } = renderSigmaDocHtml(createDocument(FIXED_PITCH_MATERIAL));
    expect(errors).toEqual([]);
    // 等幅の `(viii)` は、スマホのページの余白より左へ出る。ここでは画面の端で切れない余白を取る。
    await openHost(page, width, html, 48);

    await expectWholeMarkers(page, "[data-sigma-doc-flow]");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}

/**
 * 番号のために左へ広げた箱の後始末。広げすぎると、長い式を横に送ったときに中身が枠の線の外へ出て、隣の段では文字に
 * 重なり、クリックや選択も取ってしまう。送っても見える範囲は箱の端で決まるので、箱の端を枠や隣の段と比べる。
 */
for (const width of FLOW_WIDTHS) {
  test(`a scrollable list with wide markers stays inside its frame and column at ${width}px`, async ({ page }) => {
    const scrollable = (id: string, options: ListOptions = {}) => list(id, {
      start: 9,
      longMath: true,
      nested: list(`${id}_nested`, { markerStyle: "parenLowerRoman", start: 7, longMath: true }),
      ...options,
    });
    const { renderSigmaDocHtml } = await import("@sigma-studio/viewer/server");
    const { html } = renderSigmaDocHtml(createDocument([
      problem("framed", { prompt: [paragraph("framed_p"), scrollable("framed_list")], frame: { enabled: true, styleId: "simple" } }),
      { type: "boxBlock", id: "box", styleId: "simple", blocks: [paragraph("box_p"), scrollable("box_list", { markerStyle: "paren" })] },
      {
        type: "layoutSection",
        id: "section",
        layout: { columnCount: 2, columnGapMm: 8, columnStartIds: ["left_p", "right_list"] },
        children: [paragraph("left_p", "左の段の文を右の端まで書いておく。".repeat(40)), scrollable("right_list")],
      },
    ]));
    await openHost(page, width, html);

    const layout = await page.evaluate(() => {
      const byId = (id: string) => document.querySelector<HTMLElement>(`[data-sigma-doc-id="${id}"]`)!;
      const rectOf = (element: Element) => element.getBoundingClientRect();
      const left = rectOf(byId("left_p"));
      const right = rectOf(byId("right_list"));
      const sideBySide = left.right <= right.left + 40 && left.top < right.bottom && right.top < left.bottom;
      // 左の段の右端の帯を上から順に押して、左の段以外に当たるところ。
      const stolen = sideBySide
        ? Array.from({ length: Math.floor((Math.min(left.bottom, right.bottom) - left.top - 8) / 6) }, (_, index) => left.top + 4 + index * 6)
          .filter((y) => y < window.innerHeight)
          .map((y) => document.elementFromPoint(left.right - 3, y)?.closest("[data-sigma-doc-id]")?.getAttribute("data-sigma-doc-id"))
          .filter((id) => id !== "left_p")
        : [];
      // 外側の項目の文字と番号は、入れ子のリストの箱に覆われていない。
      const covered = ["framed_list_0", "framed_list_1", "box_list_0", "box_list_1"].filter((id) => {
        const text = rectOf(byId(id).querySelector("[data-sigma-doc-list-item-text]")!);
        return [text.left + 4, text.left - 12].some((x) => (
          document.elementFromPoint(x, text.top + 10)?.closest("li")?.dataset.sigmaDocId !== id
        ));
      });
      const scrolled = Array.from(document.querySelectorAll<HTMLElement>(".print-list")).map((element) => {
        element.scrollLeft = 1000;
        return element.scrollLeft > 0;
      });
      return {
        sideBySide,
        stolen,
        covered,
        scrolled: scrolled.filter(Boolean).length,
        overflow: [
          ["framed_list", rectOf(byId("framed_list").closest(".print-problem-area")!).left],
          ["box_list", rectOf(byId("box")).left],
          ["right_list", sideBySide ? left.right : 0],
        ].flatMap(([id, edge]) => {
          const start = rectOf(byId(id as string)).left;
          return start < (edge as number) ? [`${id}: ${start} < ${edge}`] : [];
        }),
        pageScrollWidth: document.documentElement.scrollWidth,
      };
    });

    expect(layout.sideBySide).toBe(width > 560);
    // 横に送れるリストが無ければ何も確かめていない。
    expect(layout.scrolled).toBeGreaterThan(0);
    expect(layout).toMatchObject({ stolen: [], covered: [], overflow: [] });
    expect(layout.pageScrollWidth).toBeLessThanOrEqual(width);
  });
}

for (const width of PAPER_WIDTHS) {
  for (const columnCount of [1, 3]) {
    // 数式のある段だけは、隣の段に重ならないように右端を切る。左へ出る番号は、どちらの段でも切れない。
    for (const withMath of [false, true]) {
      test(`paper draws every list marker whole at ${width}px with ${columnCount} column${columnCount > 1 ? "s" : ""}${withMath ? " holding math" : ""}`, async ({ page }) => {
        const content = [...MATERIAL, ...(columnCount === 1 ? [COLUMNS] : []), LONG_LIST];
        await openHost(page, width, "");
        await page.addScriptTag({ content: await bundleViewer() });
        await mountViewer(page, "material", createDocument(withMath ? addMathToItems(content) : content, columnCount));

        expect(await page.locator(".print-a4-page").count()).toBeGreaterThan(1);
        expect(await page.locator(".print-a4-page .print-block-slice").count()).toBeGreaterThan(1);
        const columns = page.locator(".print-page-column").filter({ has: page.locator("li") });
        expect(await columns.count()).toBeGreaterThan(1);
        expect(await columns.filter({ has: page.locator(".inline-math-node") }).count()).toBe(withMath ? await columns.count() : 0);
        await expectWholeMarkers(page, ".print-a4-page");
      });
    }
  }
}

/** どの項目の文の後にも短い式を足す。 */
function addMathToItems<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map(addMathToItems) as T;
  }
  if (typeof value !== "object" || value === null) {
    return value;
  }
  const entries = Object.entries(value).map(([key, child]) => [key, addMathToItems(child)]);
  const node = Object.fromEntries(entries) as Block;
  return (node.type === "listItem"
    ? { ...node, children: [...node.children as Block[], { type: "mathInline", id: `${node.id}_x`, tex: "x", display: "inline" }] }
    : node) as T;
}

/** 番号の描かれた幅と、番号から文字までの間が、切られない所に置いた同じ番号と同じこと。 */
async function expectWholeMarkers(page: Page, rootSelector: string) {
  const markers = await placeReferenceMarkers(page, rootSelector);
  // 見えている項目を数えていること (1 つも無ければ何も確かめていない)。
  expect(markers.length).toBeGreaterThan(80);

  const ink = await measureMarkerInk(page, markers.flatMap(({ marker, reference }) => [marker, reference]));
  const broken = markers.flatMap(({ label, scale }, index) => {
    const drawn = ink[index * 2];
    const whole = ink[index * 2 + 1];
    if (!whole || whole.width < 4) {
      return [`${label}: 見本の番号が描かれていない`];
    }
    if (!drawn) {
      return [`${label}: 番号が描かれていない`];
    }
    const differences = { width: drawn.width - whole.width * scale, gap: drawn.gap - whole.gap * scale };
    return Object.values(differences).some((difference) => Math.abs(difference) > 1)
      ? [`${label}: 幅 ${drawn.width.toFixed(1)}px (見本 ${(whole.width * scale).toFixed(1)}px)、文字との間 ${drawn.gap.toFixed(1)}px (見本 ${(whole.gap * scale).toFixed(1)}px)`]
      : [];
  });
  expect(broken).toEqual([]);
}

interface Band {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** 見えている項目ごとに、番号が描かれるはずの範囲と、同じ番号・同じ書体で広い字下げを取った見本の範囲を返す。 */
async function placeReferenceMarkers(page: Page, rootSelector: string) {
  return page.evaluate((selector) => {
    const isVisible = (rect: DOMRect, element: Element) => {
      // 続きの断片は、同じ中身をずらして描いて帯で切る。帯の外の項目は見えていない。
      for (const clip of [element.closest(".print-block-slice"), element.closest(".print-a4-page")]) {
        const bounds = clip?.getBoundingClientRect();
        if (bounds && (rect.top < bounds.top - 1 || rect.bottom > bounds.bottom + 1)) {
          return false;
        }
      }
      return true;
    };
    const textStart = (item: Element) => {
      const text = document.createTreeWalker(item.querySelector("[data-sigma-doc-list-item-text]")!, NodeFilter.SHOW_TEXT).nextNode()!;
      const range = document.createRange();
      range.setStart(text, 0);
      range.setEnd(text, 1);
      return range.getBoundingClientRect();
    };
    /** 番号は文字の始まる線の左、字の大きさの 5 倍まで。 */
    const bandBefore = (rect: DOMRect, fontSize: number) => ({
      left: rect.left + window.scrollX - fontSize * 5,
      right: rect.left + window.scrollX,
      top: rect.top + window.scrollY,
      bottom: rect.bottom + window.scrollY,
    });

    const reference = document.getElementById("reference")!;
    return Array.from(document.querySelectorAll<HTMLElement>(`${selector} li`)).flatMap((item) => {
      const rect = textStart(item);
      if (!isVisible(rect, item)) {
        return [];
      }
      const ownList = item.parentElement as HTMLOListElement;
      const style = getComputedStyle(item);
      const fontSize = Number.parseFloat(style.fontSize);
      const paper = item.closest<HTMLElement>(".print-a4-page");
      const scale = paper ? paper.getBoundingClientRect().width / paper.offsetWidth : 1;

      const sample = document.createElement(ownList.tagName) as HTMLOListElement;
      sample.start = ownList.start + Array.from(ownList.children).indexOf(item);
      if (ownList.dataset.listMarker) {
        sample.dataset.listMarker = ownList.dataset.listMarker;
      }
      sample.style.cssText = "margin:0;padding:0 0 0 6em;line-height:1.5";
      sample.style.font = style.font;
      sample.innerHTML = "<li><span data-sigma-doc-list-item-text>項目</span></li>";
      // 番号の書体・大きさは、項目ごとに `li` の属性と style で決まる。
      for (const name of ["data-list-marker-typography", "style"]) {
        if (item.hasAttribute(name)) {
          sample.firstElementChild!.setAttribute(name, item.getAttribute(name)!);
        }
      }
      reference.append(sample);
      return [{
        label: `${item.dataset.sigmaDocId} (${ownList.dataset.listMarker ?? ownList.tagName} ${sample.start})`,
        scale,
        marker: bandBefore(rect, fontSize * scale),
        sample,
        fontSize,
      }];
    }).map(({ sample, fontSize, ...rest }) => ({ ...rest, reference: bandBefore(textStart(sample.firstElementChild!), fontSize) }));
  }, rootSelector);
}

/** 画面を撮って、範囲ごとに番号の色で描かれた幅と、その右端から範囲の右端 (文字の始まる線) までの間を返す。 */
async function measureMarkerInk(page: Page, bands: Band[]): Promise<({ width: number; gap: number } | null)[]> {
  const png = await page.screenshot({ fullPage: true });
  return page.evaluate(async ({ source, bands }) => {
    const image = new Image();
    image.src = source;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d", { willReadFrequently: true })!;
    context.drawImage(image, 0, 0);
    const ratio = image.naturalWidth / document.documentElement.clientWidth;
    return bands.map((band) => {
      const left = Math.max(0, Math.round(band.left * ratio));
      const right = Math.round(band.right * ratio);
      const top = Math.round(band.top * ratio);
      const { data, width, height } = context.getImageData(left, top, right - left, Math.round(band.bottom * ratio) - top);
      let first = width;
      let last = -1;
      for (let offset = 0; offset < width * height * 4; offset += 4) {
        // 赤みのある色だけ。灰色 (文字・線) と、白に溶けた縁の薄い画素は数えない。
        if (data[offset]! - data[offset + 2]! >= 50) {
          const x = (offset / 4) % width;
          first = Math.min(first, x);
          last = Math.max(last, x);
        }
      }
      return last < 0 ? null : { width: (last + 1 - first) / ratio, gap: (width - last - 1) / ratio };
    });
  }, { source: `data:image/png;base64,${png.toString("base64")}`, bands });
}

/** 左右の余白の既定は、スマホのページでよくある 16px。`reference` は、切られない番号の見本を置く所。 */
async function openHost(page: Page, width: number, material: string, margin = 16) {
  await page.setViewportSize({ width, height: 900 });
  await openViewerHost(page, `<style>body{padding:${margin}px}li::marker{color:${MARKER_COLOR} !important}#reference{display:grid;grid-template-columns:repeat(auto-fill,150px)}</style><main id="material">${material}</main><div id="reference" class="sigma-viewer"></div>`);
}

function createDocument(content: Block[], columnCount = 1): SigmaDocument {
  return {
    version: "2.0",
    docId: "doc_list_markers",
    metadata: { title: "List markers" },
    content,
    outputProfiles: {
      student: { showSolutions: false, showHints: false, includeAnswers: false },
      teacher: { showSolutions: true, showHints: true, includeAnswers: true },
      answerBook: { onlySolutions: true, showSolutions: true, showHints: false, includeAnswers: true },
    },
    pageLayout: {
      preset: "A4",
      orientation: "portrait",
      pageSize: { widthMm: 210, heightMm: 297 },
      marginsMm: { top: 40, right: 20, bottom: 40, left: 20 },
      flow: { type: "columns", columnCount, columnGapMm: 10 },
      header: { enabled: true, heightMm: 30, offsetMm: 5, showOnFirstPage: true, blocks: [list("header", { markerStyle: "parenLowerRoman", start: 7 }), list("header_deep", { markerStyle: "paren", count: 1, indentEm: 4 })] },
      footer: { enabled: true, heightMm: 30, offsetMm: 5, showOnFirstPage: true, blocks: [list("footer", { start: 9 }), list("footer_deep", { count: 1, indentEm: 4 })] },
    },
  } as unknown as SigmaDocument;
}
