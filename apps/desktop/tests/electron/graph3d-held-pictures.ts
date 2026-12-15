import type { Page } from "@playwright/test";

/**
 * Keeps the pictures of 3D figures, still and moving, from being finished, as on a slow machine, until the
 * returned function is called. They then come in the order they were taken in, or with `lastFirst` the other
 * way round.
 *
 * They are held where an encoded one is read, the last step of both kinds. One that is still being encoded
 * at the release is not held any more: it comes when it is ready, as it would without this.
 */
export async function holdGraph3DPictures(page: Page): Promise<(order?: "lastFirst") => Promise<void>> {
  await page.evaluate(() => {
    const { prototype } = FileReader;
    const read = prototype.readAsDataURL;
    const held: { reader: FileReader; picture: Blob }[] = [];
    prototype.readAsDataURL = function hold(blob) {
      if (blob.type === "image/png") held.push({ reader: this, picture: blob });
      else read.call(this, blob);
    };
    window.addEventListener("release-graph3d-pictures", async (event) => {
      prototype.readAsDataURL = read;
      if ((event as CustomEvent).detail === "lastFirst") held.reverse();
      for (const { reader, picture } of held) {
        const finished = new Promise((resolve) => reader.addEventListener("loadend", resolve, { once: true }));
        read.call(reader, picture);
        await finished;
      }
    }, { once: true });
  });
  return (order) => page.evaluate((detail) => { window.dispatchEvent(new CustomEvent("release-graph3d-pictures", { detail })); }, order);
}
