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
type MarkerStyle = "paren" | "parenLowerAlpha" | "parenUpperAlpha" | "parenLowerRoman" | "parenUpperRoman" | "circled";
interface ListOptions {
  markerStyle?: MarkerStyle;
  start?: number;
  count?: number;
  indentEm?: number;
  /** 項目の文字の書式。番号も同じ書体・大きさになる。 */
  run?: Block;
  /** 最初の項目に置く、1 行に収まらない式。文字の後か、項目の先頭。 */
  longMath?: "after" | "first";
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
    children: withLongMath(`${id}_math`, { type: "text", text: "項目", ...run }, index === 0 ? longMath : undefined),
    ...(nested && index === 0 ? { nested: [nested] } : {}),
  })),
});
function withLongMath(id: string, text: Block, place: ListOptions["longMath"]): Block[] {
  const math = { type: "mathInline", id, tex: LONG_TEX, display: "inline" };
  return place === undefined ? [text] : place === "first" ? [math, text] : [text, math];
}
/** 幅の広い番号と、教材が字下げを決めたリスト。 */
const wideMarkerLists = (name: string): Block[] => [
  paragraph(`${name}_p`),
  list(`${name}_roman`, { markerStyle: "parenLowerRoman", count: 8 }),
  list(`${name}_decimal`, { start: 9, count: 3 }),
  list(`${name}_paren`, { markerStyle: "paren", start: 9 }),
  list(`${name}_alpha`, { markerStyle: "parenUpperAlpha" }),
  list(`${name}_upper`, { markerStyle: "parenUpperRoman", count: 8 }),
  // ㊾ ㊿ のあとは丸の無い 51・52 (丸数字より幅が広く、字下げの左へはみ出す)。
  list(`${name}_circled`, { markerStyle: "circled", start: 49, count: 4 }),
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
/** 流す形で横に送る長い式と、その番号。 */
const LONG_MATH_LISTS: Block[] = [
  list("math", { markerStyle: "parenLowerRoman", start: 8, longMath: "after", nested: list("math_inner", { start: 10, longMath: "first" }) }),
  list("math_first", { start: 10, longMath: "first" }),
];
const COLUMNS: Block = {
  type: "layoutSection",
  id: "section",
  layout: { columnCount: 2, columnStartIds: ["left_p", "right_p"] },
  children: [...wideMarkerLists("left"), ...wideMarkerLists("right")],
};
/** 紙面では何ページにもまたがり、行の切れ目で切った断片として描かれる。 */
const LONG_LIST = list("long", { count: 60 });

/** 番号が字下げをはみ出しやすい書体。等幅では `.` も空白も数字と同じ幅を取り、`1.` や `•` からはみ出す。 */
const WIDE_FONTS: Record<string, { fontFamily: string; marks?: string[] }> = {
  "a fixed-pitch font": { fontFamily: "Menlo, Monaco, Consolas, monospace" },
  "Verdana": { fontFamily: "Verdana, sans-serif" },
  "bold Futura": { fontFamily: 'Futura, "Trebuchet MS", sans-serif', marks: ["bold"] },
};
/** 番号に書体が届く道 (項目の文字・問題・囲み) ごとに 1 組ずつ。 */
const wideFontMaterial = (run: { fontFamily: string }): Block[] => [
  ...wideFontLists("run", run),
  ...wideFontLists("bold", { ...run, marks: ["bold"] }),
  problem("problem", { prompt: wideFontLists("problem"), fontFamily: run.fontFamily }),
  { type: "boxBlock", id: "box", styleId: "simple", frame: { bodyFontFamily: run.fontFamily }, blocks: wideFontLists("box") },
];

function wideFontLists(name: string, run?: Block): Block[] {
  return [
    paragraph(`${name}_p`),
    list(`${name}_decimal`, { count: 10, run }),
    list(`${name}_paren`, { markerStyle: "paren", run }),
    list(`${name}_roman`, { markerStyle: "parenLowerRoman", count: 8, run, longMath: "after" }),
    list(`${name}_upper`, { markerStyle: "parenUpperRoman", count: 8, run, longMath: "first" }),
    list(`${name}_circled`, { markerStyle: "circled", start: 49, count: 3, run }),
    { ...list(`${name}_bullet`, { run }), listType: "bullet" },
    list(`${name}_outer`, { run, nested: list(`${name}_inner`, { markerStyle: "parenUpperAlpha", run }) }),
  ];
}

for (const width of FLOW_WIDTHS) {
  test(`flow HTML draws every list marker whole at ${width}px`, async ({ page }) => {
    const { renderSigmaDocHtml } = await import("@sigma-studio/viewer/server");
    const { html, errors } = renderSigmaDocHtml(createDocument([...MATERIAL, ...LONG_MATH_LISTS, COLUMNS]));
    expect(errors).toEqual([]);
    await openHost(page, width, html);

    await expectWholeMarkers(page, "[data-sigma-doc-flow]");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}

for (const [name, run] of Object.entries(WIDE_FONTS)) {
  for (const width of FLOW_WIDTHS) {
    test(`flow HTML draws every list marker whole in ${name} at ${width}px`, async ({ page }) => {
      const { renderSigmaDocHtml } = await import("@sigma-studio/viewer/server");
      const { html, errors } = renderSigmaDocHtml(createDocument(wideFontMaterial(run)));
      expect(errors).toEqual([]);
      // これらの書体の `(viii)` は、スマホのページの余白より左へ出る。ここでは画面の端で切れない余白を取る。
      await openHost(page, width, html, 48);

      await expectWholeMarkers(page, "[data-sigma-doc-flow]");
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    });
  }
}

/**
 * 横に送る箱が、枠や段の外へ出ないこと。外へ出ると、送った式が枠の線の外に描かれ、隣の段では文字に重なって、
 * クリックや選択も取ってしまう。番号が切れないように箱を左へ広げる作りでは、幅の広い書体でこうなる。
 * 送っても見える範囲は箱の端で決まるので、箱の端を枠や段の端と比べる。
 */
for (const [name, run] of Object.entries<(typeof WIDE_FONTS)[string] | undefined>({ "the body font": undefined, ...WIDE_FONTS })) {
  for (const width of FLOW_WIDTHS) {
    test(`long math in a list scrolls inside its frame and column in ${name} at ${width}px`, async ({ page }) => {
      const scrollable = (id: string): Block => list(id, {
        markerStyle: "parenLowerRoman",
        start: 8,
        run,
        longMath: "after",
        nested: list(`${id}_nested`, { start: 9, run, longMath: "first" }),
      });
      const { renderSigmaDocHtml } = await import("@sigma-studio/viewer/server");
      const { html } = renderSigmaDocHtml(createDocument([
        problem("framed", { prompt: [paragraph("framed_p"), scrollable("framed_list")], frame: { enabled: true, styleId: "simple" } }),
        {
          type: "boxBlock",
          id: "box",
          styleId: "simple",
          ...(run ? { frame: { bodyFontFamily: run.fontFamily } } : {}),
          blocks: [paragraph("box_p"), scrollable("box_list")],
        },
        {
          type: "layoutSection",
          id: "section",
          // 等幅の `(viii)` は字下げから 36px 出て、番号そのものが隣の段にかかる。箱だけを見たいので間を空ける。
          layout: { columnCount: 2, columnGapMm: name === "a fixed-pitch font" ? 12 : 4, columnStartIds: ["left_p", "right_list"] },
          children: [paragraph("left_p", "左の段の文を右の端まで書いておく。".repeat(40)), scrollable("right_list")],
        },
      ]));
      await openHost(page, width, html, 64);

      const layout = await page.evaluate(() => {
        const byId = (id: string) => document.querySelector<HTMLElement>(`[data-sigma-doc-id="${id}"]`)!;
        const rectOf = (element: Element) => element.getBoundingClientRect();
        const left = rectOf(byId("left_p"));
        const right = rectOf(byId("right_list"));
        const sideBySide = left.top < right.bottom && right.top < left.bottom;
        // 左の段の右端の帯を上から順に押して、左の段以外に当たるところ。
        byId("section").scrollIntoView();
        const visible = rectOf(byId("left_p"));
        const stolen = sideBySide
          ? Array.from({ length: Math.floor((visible.height - 8) / 6) }, (_, index) => visible.top + 4 + index * 6)
            .filter((y) => y > 0 && y < window.innerHeight)
            .map((y) => document.elementFromPoint(visible.right - 3, y)?.closest("[data-sigma-doc-id]")?.getAttribute("data-sigma-doc-id"))
            .filter((id) => id !== "left_p")
          : [];
        window.scrollTo(0, 0);
        // 外側の項目の文字と番号は、入れ子のリストの箱に覆われていない。
        const covered = ["framed_list_0", "framed_list_1", "box_list_0", "box_list_1"].filter((id) => {
          const item = byId(id);
          item.scrollIntoView();
          const text = rectOf(item.querySelector("[data-sigma-doc-list-item-text]")!);
          return [text.left + 4, text.left - 12].some((x) => (
            document.elementFromPoint(x, text.top + 10)?.closest("li")?.dataset.sigmaDocId !== id
          ));
        });
        const frames: [string, DOMRect][] = [
          ["framed_list", rectOf(byId("framed_list").closest(".print-problem-area")!)],
          ["box_list", rectOf(byId("box"))],
          ["right_list", rectOf(byId("right_list").parentElement!)],
        ];
        const scrollers = frames.flatMap(([id, frame]) => {
          const list = byId(id);
          return [list, ...list.querySelectorAll<HTMLElement>("*")]
            .filter((element) => ["auto", "scroll"].includes(getComputedStyle(element).overflowX))
            .map((element) => {
              const box = rectOf(element);
              return { name: `${id} ${element.className}`, scrolls: element.scrollWidth > element.clientWidth, box: [box.left, box.right], frame: [frame.left, frame.right] };
            });
        });
        return {
          sideBySide,
          stolen,
          covered,
          scrolling: scrollers.filter(({ scrolls }) => scrolls).length,
          outside: scrollers.filter(({ box, frame }) => box[0]! < frame[0]! || box[1]! > frame[1]!),
          pageScrollWidth: document.documentElement.scrollWidth,
        };
      });

      expect(layout.sideBySide).toBe(width > 560);
      // 横に送れる式が無ければ何も確かめていない。右の段の 2 つは、どの幅でも 1 行に収まらない。
      expect(layout.scrolling).toBeGreaterThanOrEqual(2);
      expect(layout).toMatchObject({ stolen: [], covered: [], outside: [] });
      expect(layout.pageScrollWidth).toBeLessThanOrEqual(width);
    });
  }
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
        expect(await page.locator(".print-a4-page .print-flow-piece.is-split").count()).toBeGreaterThan(1);
        const pieces = page.locator(".print-a4-page .print-flow-piece").filter({ has: page.locator("li") });
        expect(await pieces.count()).toBeGreaterThan(1);
        expect(await pieces.filter({ has: page.locator(".inline-math-node") }).count()).toBe(withMath ? await pieces.count() : 0);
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
      for (const clip of [element.closest(".print-flow-piece.is-split"), element.closest(".print-a4-page")]) {
        const bounds = clip?.getBoundingClientRect();
        if (bounds && (rect.top < bounds.top - 1 || rect.bottom > bounds.bottom + 1)) {
          return false;
        }
      }
      return true;
    };
    const textStart = (item: Element) => item.querySelector("[data-sigma-doc-list-item-text]")!.getBoundingClientRect();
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
