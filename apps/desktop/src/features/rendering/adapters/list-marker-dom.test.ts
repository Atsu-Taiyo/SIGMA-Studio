import { describe, expect, it } from "vitest";

import type { InlineNode, ListNode } from "@/features/document";

import {
  LIST_MARKER_TYPOGRAPHY_ATTRIBUTE,
  listMarkerOverhangs,
  listMarkerTypographyDomSpecs,
  listMarkerTypographyVars,
} from "./list-marker-dom";

describe("listMarkerTypographyVars", () => {
  it("書体と大きさをカスタムプロパティへ写す (大きさの単位は pt)", () => {
    expect(listMarkerTypographyVars({ fontFamily: '"Yu Mincho", serif', fontSizePt: 18 })).toEqual({
      "--sigma-doc-list-marker-font-family": '"Yu Mincho", serif',
      "--sigma-doc-list-marker-font-size": "18pt",
    });
  });

  it("片方だけの指定は片方だけ出す", () => {
    expect(listMarkerTypographyVars({ fontSizePt: 9 }))
      .toEqual({ "--sigma-doc-list-marker-font-size": "9pt" });
    expect(listMarkerTypographyVars({ fontFamily: "serif" }))
      .toEqual({ "--sigma-doc-list-marker-font-family": "serif" });
  });

  it("指定が無ければ何も出さない", () => {
    expect(listMarkerTypographyVars(undefined)).toBeUndefined();
    expect(listMarkerTypographyVars({})).toBeUndefined();
  });

  it("宣言を閉じられる書体名は捨てる (style 属性への注入口を新設しない)", () => {
    for (const fontFamily of [
      "serif; position: fixed",
      "serif} body {display:none",
      "serif{display:none",
      "serif</style><img src=x onerror=alert(1)>",
      "serif/* ",
      "serif*/",
      "serif\nposition: fixed",
      "serif\rposition: fixed",
    ]) {
      expect(listMarkerTypographyVars({ fontFamily, fontSizePt: 18 }))
        .toEqual({ "--sigma-doc-list-marker-font-size": "18pt" });
    }
  });

  it("捨てた結果 何も残らなければ undefined を返す", () => {
    expect(listMarkerTypographyVars({ fontFamily: "serif; position: fixed" })).toBeUndefined();
  });

  it("有限でない・0 以下の大きさは捨てる", () => {
    expect(listMarkerTypographyVars({ fontSizePt: 0 })).toBeUndefined();
    expect(listMarkerTypographyVars({ fontSizePt: -4 })).toBeUndefined();
    expect(listMarkerTypographyVars({ fontSizePt: Number.NaN })).toBeUndefined();
    expect(listMarkerTypographyVars({ fontSizePt: Number.POSITIVE_INFINITY })).toBeUndefined();
  });

  it("属性名は CSS 側のセレクタと同じ 1 つだけ", () => {
    expect(LIST_MARKER_TYPOGRAPHY_ATTRIBUTE).toBe("data-list-marker-typography");
  });
});

describe("listMarkerTypographyDomSpecs", () => {
  const list = (items: Array<[string, InlineNode[]]>): ListNode => ({
    type: "list",
    id: "list_1",
    listType: "ordered",
    items: items.map(([id, children]) => ({ type: "listItem", id, children })),
  });

  it("属性とカスタムプロパティを必ず一緒に出す", () => {
    const children: InlineNode[] = [{ type: "text", text: "いち", fontFamily: "serif", fontSize: 18 }];

    expect(listMarkerTypographyDomSpecs(list([["li_1", children]])).get("li_1")).toEqual({
      attrs: { "data-list-marker-typography": "" },
      style: {
        "--sigma-doc-list-marker-font-family": "serif",
        "--sigma-doc-list-marker-font-size": "18pt",
      },
    });
  });

  it("先頭 run に指定が無ければ属性も出さない", () => {
    expect(listMarkerTypographyDomSpecs(list([["li_1", [{ type: "text", text: "いち" }]], ["li_2", []]])).size).toBe(0);
  });

  it("空の項目には直前の項目の書式を出す", () => {
    const specs = listMarkerTypographyDomSpecs(list([["li_1", [{ type: "text", text: "いち", fontSize: 18 }]], ["li_2", []]]));

    expect(specs.get("li_2")).toEqual(specs.get("li_1"));
  });
});

describe("listMarkerOverhangs", () => {
  const orderedList = (id: string, count: number, rest: Partial<ListNode> = {}, run: Partial<InlineNode> = {}): ListNode => ({
    type: "list",
    id,
    listType: "ordered",
    items: Array.from({ length: count }, (_, index) => ({
      type: "listItem" as const,
      id: `${id}_${index}`,
      children: [{ type: "text", text: "項目", ...run } as InlineNode],
    })),
    ...rest,
  });
  const overhangEm = (list: ListNode, id = list.id) => Number(/^max\(0px, ([\d.]+)em\)$/.exec(listMarkerOverhangs(list).get(id) ?? "")?.[1] ?? 0);

  it("既定の字下げに収まる番号は何も出さない", () => {
    expect(listMarkerOverhangs(orderedList("decimal", 9)).size).toBe(0);
    expect(listMarkerOverhangs(orderedList("paren", 9, { markerStyle: "paren" })).size).toBe(0);
    expect(listMarkerOverhangs(orderedList("roman", 2, { markerStyle: "parenLowerRoman" })).size).toBe(0);
    expect(listMarkerOverhangs({ ...orderedList("bullet", 3), listType: "bullet" }).size).toBe(0);
  });

  it("桁や字の多い番号ほど広い", () => {
    expect(overhangEm(orderedList("ten", 10))).toBeGreaterThan(0.4);
    expect(overhangEm(orderedList("hundred", 100))).toBeGreaterThan(overhangEm(orderedList("ten", 10)) + 0.5);
    expect(overhangEm(orderedList("viii", 8, { markerStyle: "parenLowerRoman" })))
      .toBeGreaterThan(overhangEm(orderedList("iii", 3, { markerStyle: "parenLowerRoman" })) + 0.3);
  });

  it("始まりの番号と、教材が決めた字下げを数える", () => {
    expect(overhangEm(orderedList("start", 1, { start: 10 }))).toBe(overhangEm(orderedList("ten", 10)));
    expect(overhangEm(orderedList("narrow", 10, { indentEm: 0 }))).toBeCloseTo(overhangEm(orderedList("ten", 10)) + 1.25, 5);
    expect(listMarkerOverhangs(orderedList("wide", 10, { indentEm: 4 })).size).toBe(0);
  });

  it("太字は広く、自分の大きさを持つ番号はその大きさで数える", () => {
    expect(overhangEm(orderedList("bold", 10, {}, { marks: ["bold"] }))).toBeGreaterThan(overhangEm(orderedList("ten", 10)));
    expect(listMarkerOverhangs(orderedList("sized", 1, { start: 10 }, { fontSize: 20 })).get("sized"))
      .toMatch(/^max\(0px, [\d.]+pt \+ -1\.25em\)$/);
  });

  it("等幅の書体では、どの字も後ろの空きも同じ幅で、太字でも変わらない", () => {
    const fontFamily = "Menlo, Monaco, Consolas, monospace";
    expect(overhangEm(orderedList("one", 1, {}, { fontFamily }))).toBeCloseTo(3 * 0.62 - 1.25, 5);
    expect(overhangEm(orderedList("iii", 3, { markerStyle: "parenLowerRoman" }, { fontFamily }))).toBeCloseTo(6 * 0.62 - 2, 5);
    expect(overhangEm(orderedList("bold", 1, {}, { fontFamily, marks: ["bold"] }))).toBeCloseTo(3 * 0.62 - 1.25, 5);
    expect(overhangEm(orderedList("bullet", 1, { listType: "bullet" }, { fontFamily }))).toBeCloseTo(2 * 0.62 - 1, 5);
  });

  it("等幅か分からない書体も、等幅として数える", () => {
    expect(overhangEm(orderedList("unknown", 1, {}, { fontFamily: '"Some Unknown Face"' }))).toBeCloseTo(3 * 0.62 - 1.25, 5);
  });

  it("文字に書体が無い番号は、囲む問題や枠の書体で数える", () => {
    expect(listMarkerOverhangs(orderedList("inherited", 1), true).get("inherited")).toBe("max(0px, 0.61em)");
    expect(listMarkerOverhangs(orderedList("own", 1, {}, { fontFamily: "serif" }), true).size).toBe(0);
  });

  it("入れ子のリストの番号は、外側の字下げを越えた分だけ外側にも数える", () => {
    const inner = orderedList("inner", 10, { indentEm: 0 });
    const outer = orderedList("outer", 1);
    outer.items[0].nested = [inner];
    expect(overhangEm(outer)).toBeCloseTo(overhangEm(outer, "inner") - 1.25, 5);

    const shallow = orderedList("outer", 1);
    shallow.items[0].nested = [orderedList("inner", 10)];
    expect([...listMarkerOverhangs(shallow).keys()]).toEqual(["inner"]);
  });
});
