import { test, type Page } from "@playwright/test";
import { LONG, ready, sample, text } from "./notebook";

/** The app side of the bridge. The page saves through it, and it can answer that a file of its own was made. */
async function open(page: Page, doc: object, name = "教材") {
  await page.addInitScript(() => {
    const sent: object[] = [];
    Object.assign(window, { sent, webkit: { messageHandlers: { notebook: { postMessage: (message: object) => sent.push(message) } } } });
  });
  await page.goto("/");
  await page.waitForFunction(() => (window as unknown as { sent: { action: string }[] }).sent.some(m => m.action === "ready"));
  await again(page, doc, name);
}
async function again(page: Page, doc: object, name = "教材", session = "s") {
  await page.evaluate(detail => { (window as unknown as { sent: object[] }).sent.length = 0; window.dispatchEvent(new CustomEvent("sigma-open", { detail })); }, { json: JSON.stringify(doc), name, session });
  await ready(page);
}
const broken = { pagination: { break: true } };
const rectangle = (id: string, y: number, more: object = {}) => ({ id, type: "geo", x: 520, y, props: { w: 90, h: 40, geo: "rectangle", fill: "none", color: "black", labelColor: "black", dash: "solid", size: "m" }, ...more });
const region = (block: object) => ({ enabled: true, heightMm: 9, offsetMm: 8, showOnFirstPage: true, blocks: [block] });
/** Two breaks by hand, a text long enough for a page of its own, a header, a footer with numbers, and figures of every kind. */
function material(columnCount = 1) {
  const long = Array.from({ length: 14 }, (_, i) => text(`l${i}`, LONG));
  const doc = sample([text("a", "一枚目の本文"), text("b", "その続き"), { ...text("c", "二枚目の本文"), ...broken }, ...long, { ...text("z", "最後の紙"), ...broken }],
    [rectangle("free", 260), rectangle("paper", 40, { anchor: { type: "page" }, locked: true }), rectangle("tied", 300, { anchor: { type: "block", blockId: "z", dy: 12 } })]) as { pageLayout: Record<string, unknown> };
  return { ...doc, pageLayout: { ...doc.pageLayout, preset: "B5", orientation: "landscape", pageSize: { widthMm: 257, heightMm: 182 }, marginsMm: { top: 27, right: 31, bottom: 24, left: 23 }, background: "grid",
    flow: { type: "columns", columnCount, columnGapMm: 11 },
    header: region(text("head", "数学 小テスト {title}")), footer: region(text("foot", "{page} / {total}")) } };
}

test("linux diag: photo edges", async ({ page }) => {
  await page.goto("/");
  console.log("PHOTO", await page.evaluate(async () => {
    const out: Record<string, unknown> = {};
    for (const [W, H] of [[3000, 2000], [3200, 2000], [1500, 1000]]) {
      const c = document.createElement("canvas"); c.width = W; c.height = H;
      const g = c.getContext("2d")!; g.fillStyle = "#3a7"; g.fillRect(0, 0, W, H);
      const blob = await new Promise<Blob>(done => c.toBlob(b => done(b!), "image/png"));
      const bitmap = await createImageBitmap(blob, { imageOrientation: "from-image" });
      const k = Math.min(1, 1600 / W), w = Math.round(W * k), h = Math.round(H * k);
      for (const quality of ["high", "medium", "low"] as const) {
        const t = document.createElement("canvas"); t.width = w; t.height = h;
        const x = t.getContext("2d")!; x.imageSmoothingQuality = quality; x.drawImage(bitmap, 0, 0, w, h);
        const d = x.getImageData(0, 0, w, h).data, where: Record<string, number> = {};
        let least = 255;
        for (let i = 3; i < d.length; i += 4) if (d[i] < 255) {
          const p = (i - 3) / 4, px = p % w, py = (p - px) / w, at = px === 0 ? "left" : px === w - 1 ? "right" : py === 0 ? "top" : py === h - 1 ? "bottom" : "inside";
          where[at] = (where[at] ?? 0) + 1; least = Math.min(least, d[i]);
        }
        const type = await new Promise(done => t.toBlob(b => done(b?.type), "image/jpeg", .9));
        out[`${W}x${H} ${quality}`] = { w, h, least, where, type };
      }
    }
    return JSON.stringify(out);
  }));
});
for (const [name, doc] of [["old", material(1)], ["cut", { ...material(1), version: "2.1" }]] as const) test(`linux diag: free figure ${name}`, async ({ page }) => {
  await page.addInitScript(() => {
    const rows: unknown[] = []; let last = "";
    Object.assign(window, { rows });
    const tick = () => {
      const canvas = document.querySelector<HTMLElement>(".editor-canvas .page-canvas");
      if (canvas) {
        const o = canvas.getBoundingClientRect(), k = o.width / canvas.offsetWidth;
        const box = (el: Element | null) => { const r = el?.getBoundingClientRect(); return r && [Math.round((r.y - o.y) / k * 100) / 100, Math.round(r.height / k * 100) / 100]; };
        const row = JSON.stringify([box(canvas.querySelector('[data-overlay-shape-id="free"]')), ...["a", "b", "c"].map(id => box(document.getElementById(id))), document.fonts.status, Math.round(k * 1000) / 1000]);
        if (row !== last) rows.push([Math.round(performance.now()), ...JSON.parse(row)]);
        last = row;
      }
      requestAnimationFrame(tick);
    };
    tick();
  });
  await open(page, doc);
  await page.waitForTimeout(4000);
  console.log("FREE", name, await page.evaluate(() => JSON.stringify((window as unknown as { rows: unknown[] }).rows)));
  console.log("FONTS", name, await page.evaluate(() => { const el = document.getElementById("a")!, s = getComputedStyle(el); return JSON.stringify([s.fontFamily.slice(0, 200), s.fontSize, s.lineHeight, [...document.fonts].filter(f => f.status === "loaded").map(f => f.family).join()]); }));
  console.log("SAVED", name, await page.evaluate(() => JSON.stringify((window as unknown as { sent: { action: string; json?: string }[] }).sent.filter(m => m.action === "save").map(m => JSON.parse(m.json!).pageLayout.overlay.overlaySnapshot.shapes.map((s: { id: string; y: number; anchor?: object }) => [s.id, s.y, s.anchor])))));
});
