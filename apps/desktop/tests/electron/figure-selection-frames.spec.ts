import { writeFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import model from "../../../../formal/frames.json";
import { createBlankDocument } from "@/lib/blank-document";
import type { OverlayGeoShape } from "@/features/document";
import { denseGraph3DSpec, graph3DMaterial } from "./pdf-dense-graph3d.fixture";
import { openForParity } from "./pdf-parity-session";
import { handleSessionPrompts } from "./session-prompts";

const cases = ["rectangle", "line", "image", "math", "figure", "header", "footer"] as const;

function material() {
  const doc = createBlankDocument("図の選択");
  doc.content = [{ type: "paragraph", id: "intro", children: [{ type: "text", text: "図の選択" }] }];
  const layout = doc.pageLayout!;
  layout.marginsMm.top = layout.marginsMm.bottom = 25;
  const rectangle = (id: string, x: number, y: number, h: number): OverlayGeoShape => ({
    id, type: "geo", x, y, props: { w: 140, h, geo: "rectangle", fill: "solid", fillColor: "#2864dc", color: "#2864dc", labelColor: "black", dash: "solid", size: "m" },
  });
  for (const kind of ["header", "footer"] as const) {
    layout[kind] = { ...layout[kind]!, enabled: true, heightMm: 18,
      overlay: { overlaySnapshot: { version: 1, shapes: [rectangle(kind, 80, 10, 40)], assets: {} } } };
  }
  const snapshot = graph3DMaterial("立体", denseGraph3DSpec(1), "older").pageLayout!.overlay!.overlaySnapshot!;
  const src = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 100"><circle cx="80" cy="50" r="49" fill="#159576"/></svg>');
  layout.overlay = { overlaySnapshot: {
    version: 1,
    assets: { ...snapshot.assets, picture: { id: "picture", type: "image", props: { w: 160, h: 100, name: "円", mimeType: "image/svg+xml", src, fileSize: src.length, isAnimated: false } } },
    shapes: [
      rectangle("rectangle", 140, 210, 80),
      { id: "line", type: "line", x: 380, y: 210, props: { points: [{x: 0, y: 0}, {x: 150, y: 80}], closed: false, color: "#223344", dash: "solid", size: "l" } },
      { id: "image", type: "image", x: 130, y: 380, props: { assetId: "picture", w: 160, h: 100 } },
      { id: "math", type: "text", x: 380, y: 380, props: { w: 180, h: 70, color: "#111111", size: "m", blocks: [
        { type: "paragraph", id: "formula", children: [{ type: "mathInline", id: "expression", tex: "x^2+y^2=1", display: "inline", semanticRole: "expression" }] },
      ] } },
      { ...snapshot.shapes[0]!, x: 140, y: 540, anchor: { type: "page" } },
    ],
  } };
  return doc;
}


/** One browser-side sampler per gesture. Keep listening through the commits following selection. */
function record({ selector, id }: { selector: string; id: string }) {
  const visible = (node: Element) => node.checkVisibility({ opacityProperty: true, visibilityProperty: true })
    && node.getBoundingClientRect().width > 0 && node.getBoundingClientRect().height > 0;
  const bounds = (node: Element) => {
    const { x, y, width, height } = node.getBoundingClientRect();
    return [x, y, width, height];
  };
  const inkSelector = id === "math" ? ".math-preview" : id === "line" ? "svg > polyline, svg > path"
    : id === "image" || id === "figure" ? "img" : "svg > rect";
  const initialInk = document.querySelector(selector)?.querySelector(inkSelector);
  const initialSource = initialInk instanceof HTMLImageElement ? initialInk.currentSrc : initialInk?.outerHTML;
  const sample = () => {
    const shapes = Array.from(document.querySelectorAll(selector)).filter(visible);
    const shape = shapes[0];
    const ink = shape?.querySelector(inkSelector);
    const imageReady = ink instanceof HTMLImageElement && ink.complete && ink.naturalWidth > 0
      && ink.currentSrc === initialSource;
    const controls = (query: string) => Array.from(document.querySelectorAll(query)).filter(visible).map(bounds);
    return {
      time: performance.now(),
      loading: !!document.querySelector(".overlay-canvas-loading"),
      editor: !!shape?.closest(".overlay-canvas-editor"),
      selected: !!shape?.classList.contains("selected"),
      shapes: shapes.map(bounds),
      ink: ink && visible(ink) && (ink instanceof HTMLImageElement ? imageReady : ink.outerHTML === initialSource)
        ? bounds(ink) : null,
      box: controls(".overlay-selection-box"),
      resize: controls(".overlay-resize-handle:not(.hit-only)"),
      rotate: controls(".overlay-rotate-handle"),
      points: controls(".overlay-line-point-handle"),
      insert: controls(".overlay-line-insert-handle"),
    };
  };
  const frames = [sample()];
  let raf: number;
  const tick = () => {
    frames.push(sample());
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
  Object.assign(window, { endRecording: () => {
    cancelAnimationFrame(raf);
    return frames;
  } });
  return frames[0];
}

type Frame = ReturnType<typeof record>;

function checkFrames(id: string, frames: Frame[]) {
  const before = frames[0]!;
  const last = frames[frames.length - 1]!;
  expect(frames.length).toBeGreaterThan(2);
  expect(before.selected).toBe(false);
  expect(before.shapes).toHaveLength(1);
  expect(before.ink).not.toBeNull();
  expect(before.editor).toBe(false);
  expect(last.selected).toBe(true);
  const line = id === "line";
  const complete = [id === "math" || line ? 0 : 8, line ? 0 : 1, line ? 2 : 0, line ? 1 : 0];
  let state = model[0]!;
  for (const [index, frame] of frames.entries()) {
    const { time, shapes, ink, loading, editor, selected, box, resize, rotate, points, insert } = frame;
    const where = `${id} frame ${index} (+${Math.round(time - before.time)}ms)`;
    const counts = [resize, rotate, points, insert].map((items) => items.length);
    const aligned = JSON.stringify(shapes) === JSON.stringify(before.shapes) && JSON.stringify(ink) === JSON.stringify(before.ink);
    const next = model.find((candidate) =>
      candidate.aligned === aligned && candidate.editor === editor && candidate.selected === selected
      && candidate.picture === (!loading && ink !== null && shapes.length === 1)
      && box.length === Number(candidate.box)
      && counts.every((n, i) => n === (candidate.handles ? complete[i] : 0)));
    expect(next, `${where}: ${JSON.stringify(frame)}`).toBeDefined();
    expect(state.next, where).toContain(next!.name);
    state = next!;
    if (selected) {
      expect([box, resize, rotate, points, insert], where).toEqual([last.box, last.resize, last.rotate, last.points, last.insert]);
    }
  }
}

for (const id of cases) test(`select ${id} from preview twice`, async ({}, info) => {
  // A fresh renderer per case: a previous click in the same page warms the editor.
  const { page, close } = await openForParity(material(), "intro");
  try {
    expect(new URL(page.url()).protocol).toBe("file:");
    await handleSessionPrompts(page);
    const selector = `.page-stack .overlay-shape[data-overlay-shape-id="${id}"]:not(.overlay-shape-hit-target)`;
    const target = page.locator(selector);
    const band = id === "header" || id === "footer";
    for (const attempt of [1, 2]) {
      await expect(page.locator(".overlay-canvas-editor")).toHaveCount(0);
      await expect(target).toBeVisible();
      await target.scrollIntoViewIfNeeded();
      await target.evaluate(async (element) => {
        await Promise.all(Array.from(element.querySelectorAll("img"), image => image.decode()));
        await document.fonts.ready;
      });
      const b = (await target.boundingBox())!;
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
      if (band) await page.keyboard.down("Control");
      await page.evaluate(record, { selector, id });
      await page.mouse.down();
      await page.mouse.up();
      if (band) await page.keyboard.up("Control");
      try {
        await expect(target).toHaveClass(/selected/);
        await page.waitForTimeout(500);
      } finally {
        const frames = await page.evaluate(() =>
          (window as unknown as { endRecording: () => Frame[] }).endRecording());
        writeFileSync(info.outputPath(`selection-${attempt}.json`), JSON.stringify(frames));
        checkFrames(id, frames);
      }
      if (attempt === 1) {
        await page.screenshot({ path: info.outputPath(`${id}.png`), clip: {
          x: b.x - 50, y: b.y - 40, width: b.width + 100, height: b.height + 80,
        } });
        await page.mouse.click(b.x + b.width + 70, b.y + b.height / 2);
      }
    }
  } finally {
    await close();
  }
});
