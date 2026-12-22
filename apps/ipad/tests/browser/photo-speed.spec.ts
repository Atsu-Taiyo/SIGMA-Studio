import { mkdir, writeFile } from "node:fs/promises";
import { loadavg } from "node:os";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { compare, drawn, handwriting, play, quantiles } from "./handwriting";
import { filledNote, openInApp } from "./fixtures";

/**
 * A note of 30 pages with a photo on each, as the app makes them (`PHOTO_LONG_SIDE`, a JPEG of 0.8), against the same
 * note without them: how long it takes to open, and whether writing over a photo waits longer. `SIGMA_PHOTO_SIDE`
 * measures another size; the results go to `tmp/ipad/photos` with the load of the machine, which makes them noisy.
 */
const OUT = resolve(__dirname, "../../../../tmp/ipad/photos") + "/";
const SIDE = Number(process.env.SIGMA_PHOTO_SIDE ?? 1600);
const PAGES = 30;
const PAGE = { width: 794, height: 1123, gap: 24 };

/** Pictures with as much detail as a photo, so that they are as large as photos and each one decoded on its own. */
const pictures = (page: Page) => page.evaluate(([side, count]) => {
  const width = side, height = Math.round(side * 3 / 4), out: { src: string; bytes: number }[] = [];
  const canvas = document.createElement("canvas");
  canvas.width = width; canvas.height = height;
  const c = canvas.getContext("2d")!;
  for (let n = 0; n < count; n++) {
    const sky = c.createLinearGradient(0, 0, 0, height);
    sky.addColorStop(0, `hsl(${n * 12} 50% 75%)`); sky.addColorStop(1, `hsl(${n * 12 + 90} 40% 35%)`);
    c.fillStyle = sky; c.fillRect(0, 0, width, height);
    const noise = c.getImageData(0, 0, width, height), data = noise.data;
    let seed = n + 1;
    for (let i = 0; i < data.length; i += 4) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      const d = (seed % 29) - 14;
      data[i] += d; data[i + 1] += d; data[i + 2] += d;
    }
    c.putImageData(noise, 0, 0);
    for (let k = 0; k < 60; k++) { c.fillStyle = `hsl(${(n * 40 + k * 13) % 360} 50% ${30 + k % 40}%)`; c.fillRect((k * 97) % width, (k * 53) % height, 40 + k * 3, 30 + k * 2); }
    const src = canvas.toDataURL("image/jpeg", .8);
    out.push({ src, bytes: Math.round((src.length - 23) * .75) });
  }
  return { width, height, out };
}, [SIDE, PAGES] as const);

function withPhotos(made: Awaited<ReturnType<typeof pictures>>) {
  const doc = filledNote(PAGES, 0);
  const snapshot = doc.pageLayout.overlay.overlaySnapshot as { assets: Record<string, unknown>; shapes: unknown[] };
  const w = 666, h = w * made.height / made.width;
  made.out.forEach(({ src, bytes }, i) => {
    const assetId = "asset_photo_" + i;
    snapshot.assets[assetId] = { id: assetId, type: "image", props: { w: made.width, h: made.height, name: "photo", isAnimated: false, mimeType: "image/jpeg", src, fileSize: bytes } };
    snapshot.shapes.unshift({ id: "overlay_shape_photo_" + i, type: "image", x: 64, y: i * (PAGE.height + PAGE.gap) + 200, rotation: 0, stackLayer: "background",
      props: { assetId, w, h } });
  });
  return doc;
}

/** From the note sent to the page until it is drawn, with the photos of the first page shown. */
async function opened(page: Page, doc: object) {
  await page.addInitScript(() => {
    window.addEventListener("sigma-open", () => { (window as { openedAt?: number }).openedAt = performance.now(); }, { capture: true });
  });
  await openInApp(page, doc);
  return page.evaluate(async () => {
    const start = (window as { openedAt?: number }).openedAt ?? 0;
    for (;;) {
      const images = Array.from(document.querySelectorAll<HTMLImageElement>(".page-overlay-background-layer img"));
      if (images.every(img => img.complete)) break;
      await new Promise(r => setTimeout(r, 10));
    }
    await Promise.all(Array.from(document.querySelectorAll<HTMLImageElement>(".page-overlay-background-layer img"), img => img.decode().catch(() => undefined)));
    return { ms: Math.round(performance.now() - start), images: document.querySelectorAll(".page-overlay-background-layer img").length };
  });
}

async function writing(page: Page) {
  // Written over the photo of the first page.
  const { strokes: planned, steps } = handwriting(100, { top: 260, seed: 11 });
  const played = await play(page, steps);
  await page.waitForTimeout(1200);
  const kept = compare(planned, await drawn(page, new Set()));
  const moves = played.events.filter(e => e.type === "move"), downs = played.events.filter(e => e.type === "down");
  return { kept, shown: quantiles(moves.map(e => e.shown ?? NaN)), nextStroke: quantiles(downs.slice(1).map(e => e.late)), moveHandler: quantiles(moves.map(e => e.took)) };
}

test("写真30枚のノートは、写真の無いノートと比べて、開く時間と書くときの遅れが変わらない", async ({ browser }) => {
  test.setTimeout(180_000);
  const load = loadavg()[0];
  const maker = await browser.newPage();
  await maker.goto("/");
  const made = await pictures(maker);
  await maker.close();
  const json = JSON.stringify(withPhotos(made));

  const plain = await browser.newPage();
  const plainOpen = await opened(plain, filledNote(PAGES, 0));
  const plainWriting = await writing(plain);
  await plain.close();
  const full = await browser.newPage();
  const fullOpen = await opened(full, JSON.parse(json));
  const fullWriting = await writing(full);
  await full.close();

  const result = { side: SIDE, photoBytes: quantiles(made.out.map(p => p.bytes)), noteBytes: json.length, load: Math.round(load * 10) / 10, loadAfter: Math.round(loadavg()[0] * 10) / 10,
    open: { plain: plainOpen, photos: fullOpen }, writing: { plain: plainWriting, photos: fullWriting } };
  await mkdir(OUT, { recursive: true });
  await writeFile(OUT + `speed-${SIDE}.json`, JSON.stringify(result, null, 1));
  console.info(JSON.stringify(result));

  expect(fullOpen.images).toBeGreaterThan(0);
  expect(fullWriting.kept).toMatchObject({ missing: 0, joined: 0, short: 0, extra: 0 });
  // Loose bounds: a busy machine is slower, and the numbers themselves are in the file.
  expect(fullWriting.nextStroke.median).toBeLessThan(Math.max(50, plainWriting.nextStroke.median * 2));
  expect(fullOpen.ms).toBeLessThan(plainOpen.ms + 3000);
});
