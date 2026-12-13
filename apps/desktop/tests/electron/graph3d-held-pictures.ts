import type { Page } from "@playwright/test";

/**
 * Keeps the pictures of 3D figures from being finished, as on a slow machine, until the returned function is
 * called. They then come in the order they were taken in, or with `lastFirst` the other way round.
 */
export async function holdGraph3DPictures(page: Page): Promise<(order?: "lastFirst") => Promise<void>> {
  await page.evaluate(() => {
    const { prototype } = HTMLCanvasElement;
    const encode = prototype.toBlob;
    const held: (() => void)[] = [];
    prototype.toBlob = function hold(done, ...rest) {
      encode.call(this, (blob) => held.push(() => done(blob)), ...rest);
    };
    window.addEventListener("release-graph3d-pictures", (event) => {
      prototype.toBlob = encode;
      if ((event as CustomEvent).detail === "lastFirst") held.reverse();
      held.forEach((finish) => finish());
    }, { once: true });
  });
  return (order) => page.evaluate((detail) => { window.dispatchEvent(new CustomEvent("release-graph3d-pictures", { detail })); }, order);
}
