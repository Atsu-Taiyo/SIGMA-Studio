import { describe, expect, it } from "vitest";
import type { SigmaDocument } from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";
import { inkShapes } from "@/lib/notebook-ink";
import { addShapes } from "@/lib/notebook-pages";
import { losesEdit, withUnsavedFigures } from "../../unsaved";

const rect = (id: string, x = 10) => ({ id, type: "geo", x, y: 20, props: { geo: "rectangle", w: 40, h: 30 } });
const picture = (id: string) => ({ id, type: "image", x: 5, y: 5, props: { assetId: "a_" + id, w: 40, h: 30 } });
const stroke = (id: string) => ({ id, type: "line", x: 0, y: 0, props: { kind: "freehand", points: [{ x: 0, y: 0 }, { x: 9, y: 9 }], color: "#111111", ink: { brush: "pen", width: 2 } } });
const put = (doc: SigmaDocument, shapes: object[], assets = {}) => addShapes(doc, shapes as never, assets);
const ids = (doc: SigmaDocument) => inkShapes(doc).map(s => s.id);
const base = createBlankDocument("元"), file = put(base, [rect("old"), stroke("s_old")]);

describe("外の変更で読み直すとき", () => {
  it("ファイルに無かった図形と画像だけを引き継ぐ。線と、外で消された図形は引き継がない", () => {
    const screen = put(file, [rect("new"), picture("p"), stroke("s_new")], { a_p: { id: "a_p", src: "data:p" }, a_other: { id: "a_other", src: "data:o" } });
    const next = withUnsavedFigures(put(base, [stroke("s_old")]), screen, file);
    expect(ids(next)).toEqual(["s_old", "new", "p"]);
    expect(Object.keys(next.pageLayout!.overlay!.overlaySnapshot!.assets)).toEqual(["a_p"]);
    // It is there already, or nothing is new: the note stays as it was read.
    for (const read of [screen, file]) expect(withUnsavedFigures(read, read === screen ? screen : file, file)).toBe(read);
  });
  it("線と新しい図形のほかに直した所があるときだけ、失われると数える", () => {
    expect(losesEdit(file, file)).toBe(false);
    expect(losesEdit(put(file, [rect("new"), stroke("s_new")]), file)).toBe(false);
    expect(losesEdit(put(base, [rect("old")]), put(base, [rect("old"), stroke("s_old")]))).toBe(false);
    expect(losesEdit(put(base, [rect("old", 80), stroke("s_old")]), file)).toBe(true);
    expect(losesEdit(put(base, [stroke("s_old")]), file)).toBe(true);
    expect(losesEdit({ ...file, content: [...file.content] }, file)).toBe(true);
  });
});
