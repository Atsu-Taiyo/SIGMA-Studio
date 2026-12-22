import { describe, expect, it } from "vitest";
import { PICTURE_MAX_PX, pagesUnder, pictureWidth } from "./lasso";

describe("the picture of what the lasso went around", () => {
  it("has 300 dots to the inch of paper", () => {
    // An inch of paper is 96 px of the page, whatever the zoom.
    expect(pictureWidth({ width: 96, height: 48 })).toBe(300);
    expect(pictureWidth({ width: 794, height: 1123 })).toBe(2481);
  });

  it("keeps its long side under the limit", () => {
    const tall = { width: 794, height: 2 * 1123 };
    const width = pictureWidth(tall);
    expect(width * tall.height / tall.width).toBeLessThanOrEqual(PICTURE_MAX_PX + 1);
    expect(pictureWidth({ width: 4000, height: 10 })).toBe(PICTURE_MAX_PX);
  });

  it("is named after the pages under it", () => {
    expect(pagesUnder({ top: 10, height: 100 }, 1150)).toBe("1");
    expect(pagesUnder({ top: 1160, height: 100 }, 1150)).toBe("2");
    expect(pagesUnder({ top: 1100, height: 100 }, 1150)).toBe("1-2");
    expect(pagesUnder({ top: 1100, height: 50 }, 1150)).toBe("1");
    expect(pagesUnder({ top: 10, height: 100 }, 0)).toBe("1");
  });
});
