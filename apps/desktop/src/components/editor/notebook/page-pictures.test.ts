import { describe, expect, it } from "vitest";
import { createInkLine } from "@/lib/notebook-ink";
import { keepLook, type PageLook, type PageMark } from "./page-pictures";

const stroke = (x: number): PageMark => ({ shape: createInkLine([{ x, y: 10 }, { x: x + 20, y: 12 }], "pen", "#111111", 2), table: null });
const block = { source: {} as HTMLElement, version: 0, x: 10, y: 20, w: 300 };
const look = (more: Partial<PageLook> = {}): PageLook => ({ page: 2, blocks: [block], under: [], over: [], assets: {}, ...more });

describe("the small picture of a page", () => {
  it("stays the same one while nothing on the page changes: it is not drawn again after a stroke on another page", () => {
    const written = stroke(0), before = look({ over: [written] });
    expect(keepLook(undefined, before)).toBe(before);
    // Everything is measured anew then, and comes out a hair beside where it was.
    expect(keepLook(before, look({ blocks: [{ ...block, x: 10.2 }], over: [{ ...written }] }))).toBe(before);
  });

  it("keeps what did not change on a page which did", () => {
    const written = stroke(0), before = look({ over: [written] });
    const after = keepLook(before, look({ blocks: [{ ...block }], over: [{ ...written }, stroke(40)] }));
    expect(after.over).toHaveLength(2);
    expect(after.blocks).toBe(before.blocks);
    expect(after.under).toBe(before.under);
  });

  it("is a new one when the text, its place, a picture or the number of the page changes", () => {
    const photo = { shape: { id: "photo", type: "image", props: { assetId: "a" } }, table: null } as unknown as PageMark;
    const assets = (src: string) => ({ a: { src } }) as unknown as PageLook["assets"];
    const before = look({ under: [photo], assets: assets("one") });
    expect(keepLook(before, look({ under: [photo], assets: before.assets }))).toBe(before);
    expect(keepLook(before, look({ under: [photo], assets: assets("two") })).under).not.toBe(before.under);
    expect(keepLook(before, look({ under: [photo], assets: before.assets, blocks: [{ ...block, version: 1 }] })).blocks).not.toBe(before.blocks);
    expect(keepLook(before, look({ under: [photo], assets: before.assets, blocks: [{ ...block, y: 40 }] })).blocks[0].y).toBe(40);
    expect(keepLook(before, look({ under: [photo], assets: before.assets, page: 3 })).page).toBe(3);
  });
});
