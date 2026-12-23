import { describe, expect, it } from "vitest";
import { PAGE_BACKGROUNDS } from "@/features/document";
import { isPageTemplate, paperTemplateUrl, RULED_SPACING_PX } from "./paper-templates";
import { getWhiteboardBackgroundStyle, sheetBackgrounds } from "./whiteboard-background";

const A4 = { width: 794, height: 1123 };
const svg = (url: string) => decodeURIComponent(url.slice('url("data:image/svg+xml,'.length, -2));
/** 線の始点 (x, y)。どの線も絶対座標の M で始まる。 */
const starts = (url: string) => Array.from(svg(url).matchAll(/M([\d.]+) ([\d.]+)/g), ([, x, y]) => ({ x: Number(x), y: Number(y) }));

describe("用紙ごとに引く紙面", () => {
  const templates = PAGE_BACKGROUNDS.filter(isPageTemplate);

  it("くり返しの模様は用紙ごとの紙面に数えない", () => {
    expect(templates).toEqual(["cornell", "halves", "checklist", "staff"]);
    expect(isPageTemplate(undefined)).toBe(false);
  });

  it.each(templates)("%s の線は用紙の中に収まる", (template) => {
    for (const sheet of [A4, { width: 1123, height: 794 }, { width: 420, height: 595 }]) {
      const points = starts(paperTemplateUrl(template, sheet));
      expect(points.length).toBeGreaterThan(5);
      for (const { x, y } of points) {
        expect(x).toBeGreaterThanOrEqual(0);
        expect(x).toBeLessThan(sheet.width);
        expect(y).toBeLessThan(sheet.height);
      }
      const across = Array.from(svg(paperTemplateUrl(template, sheet)).matchAll(/H([\d.]+)/g), ([, x]) => Number(x));
      for (const x of across) expect(x).toBeLessThanOrEqual(sheet.width + 1);
    }
  });

  it("五線は 5 本ずつ、同じ間隔で並ぶ", () => {
    const rows = starts(paperTemplateUrl("staff", A4)).map((point) => point.y);
    expect(rows.length % 5).toBe(0);
    for (let i = 0; i < rows.length; i += 5) {
      expect(new Set([1, 2, 3, 4].map((n) => rows[i + n] - rows[i + n - 1])).size).toBe(1);
    }
  });

  it("用紙の大きさが分からない面 (ホワイトボード) では描かない", () => {
    const at = { zoom: 100, panX: 0, panY: 0 };
    expect(getWhiteboardBackgroundStyle({ background: "cornell", ...at })).toBeNull();
    expect(getWhiteboardBackgroundStyle({ background: "cornell", ...at, sheet: A4 })?.backgroundSize).toBe("100% 100%");
  });

  it("続きのページと空の区間はその区間の用紙を使い、無指定の区間は既定に戻る", () => {
    const pages = sheetBackgrounds([
      { type: "pageSection", id: "first", background: "staff" },
      { type: "pageSection", id: "blank", background: "none" },
      { type: "pageSection", id: "last" },
    ], "cornell", 5, { first: 0, blank: 2, last: 3 }, A4);
    const staff = paperTemplateUrl("staff", A4), cornell = paperTemplateUrl("cornell", A4);
    expect(pages.map(page => page?.backgroundImage)).toEqual([staff, staff, undefined, cornell, cornell]);
  });

  it("横罫の間隔は手書きの 1 行に合わせた広さを保つ", () => {
    expect(RULED_SPACING_PX / 96 * 25.4).toBeGreaterThan(8);
  });
});
