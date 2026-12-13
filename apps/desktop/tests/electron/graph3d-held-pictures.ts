import type { Page } from "@playwright/test";

/** Keeps the pictures of 3D figures from being finished, as on a slow machine, until the returned function is called. */
export async function holdGraph3DPictures(page: Page): Promise<() => Promise<void>> {
  await page.evaluate(() => {
    const { prototype } = HTMLCanvasElement;
    const encode = prototype.toBlob;
    const held: (() => void)[] = [];
    prototype.toBlob = function hold(done, ...rest) {
      encode.call(this, (blob) => held.push(() => done(blob)), ...rest);
    };
    window.addEventListener("release-graph3d-pictures", () => {
      prototype.toBlob = encode;
      held.forEach((finish) => finish());
    }, { once: true });
  });
  return () => page.evaluate(() => { window.dispatchEvent(new Event("release-graph3d-pictures")); });
}
