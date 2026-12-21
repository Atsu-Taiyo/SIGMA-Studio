import { expect, type Locator } from "@playwright/test";

/** The height once the dialog's opening motion has ended (it scales in). */
export const settledHeight = async (target: Locator) => {
  let previous = -1;
  await expect.poll(async () => {
    const value = (await target.boundingBox())!.height;
    const settled = Math.abs(value - previous) < 0.01;
    previous = value;
    return settled;
  }, { intervals: [100] }).toBe(true);
  return previous;
};

/** How far the glyphs of a one-line label reach past the box that clips them, and whether it ends in "…". */
export const clipping = (target: Locator) => target.evaluate((element: HTMLElement) => {
  const box = element.getBoundingClientRect();
  const range = document.createRange();
  range.selectNodeContents(element);
  const glyphs = range.getBoundingClientRect();
  const style = getComputedStyle(element);
  return {
    clientHeight: element.clientHeight,
    cut: Math.max(box.top + element.clientTop - glyphs.top, glyphs.bottom - (box.top + element.clientTop + element.clientHeight)),
    overflowing: glyphs.width > element.parentElement!.clientWidth,
    ellipsis: style.textOverflow === "ellipsis",
    right: box.right,
    parentRight: element.parentElement!.getBoundingClientRect().right,
  };
});
