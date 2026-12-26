import { appendFileSync } from "node:fs";
import { test, type Page } from "@playwright/test";
import { filledNote, openInApp } from "./fixtures";
/* eslint-disable @typescript-eslint/no-explicit-any */
/** Only to find out why the next sheet is slow on Linux (#1154); not to be merged. One round of `speed.spec.ts`, a part at a time. */
const label = process.env.LABEL ?? "final", OUT = process.env.PROBE_OUT ?? "probe.jsonl";
const LAYERS = ".tablet-editor .app-shell[data-notebook] .editor-canvas :is(.page-overlay-layer:not(.editing), .page-overlay-background-layer, .page-overlay-preview)";
const ways: Record<string, { css?: string; count?: number }> = {
  "as it is": {},
  "no strokes": { count: 0 },
  "surface for the paper": { css: ".page-stack{will-change:transform!important}" },
  "surface for the flow": { css: ".page-flow{will-change:transform!important}" },
  "large figure layers": { css: `${LAYERS}{inset:0!important;width:auto!important;height:auto!important}` },
  "no glass": { css: ".page-glass{display:none!important}" },
  "surface for what scrolls": { css: ".page-mode{will-change:transform!important}" },
};
const session = (page: Page) => { const p = (page as any)._connection.toImpl(page), d = p.delegate ?? p._delegate; return d._session as any; };
async function layers(page: Page) {
  const wk = session(page);
  await wk.send("DOM.enable").catch(() => {});
  await wk.send("LayerTree.enable");
  const { root } = await wk.send("DOM.getDocument"), { layers } = await wk.send("LayerTree.layersForNode", { nodeId: root.nodeId });
  const all: { name: string; w: number; h: number; mb: number; paints: number; why: string }[] = [];
  for (const layer of layers) {
    const { compositingReasons } = await wk.send("LayerTree.reasonsForCompositingLayer", { layerId: layer.layerId });
    let name = "?";
    try {
      const { object } = await wk.send("DOM.resolveNode", { nodeId: layer.nodeId });
      const { result } = await wk.send("Runtime.callFunctionOn", { objectId: object.objectId, functionDeclaration: "function(){return this.nodeName+(typeof this.className==='string'?'.'+this.className.trim().split(/\\s+/).slice(0,2).join('.'):'')}", returnByValue: true });
      name = result.value;
    } catch { /* a pseudo element */ }
    all.push({ name: name.slice(0, 60), w: Math.round(layer.compositedBounds.width), h: Math.round(layer.compositedBounds.height), mb: +((layer.memory ?? 0) / 1048576).toFixed(1), paints: layer.paintCount, why: Object.keys(compositingReasons).filter(k => compositingReasons[k]).join(",") });
  }
  await wk.send("LayerTree.disable");
  return all;
}
const middle = (all: number[]) => [...all].sort((a, b) => a - b)[Math.floor(all.length / 2)] ?? 0;
async function recorded(page: Page, act: () => Promise<number[]>, timeline: boolean) {
  const wk = session(page), records: any[] = [], hear = (e: any) => records.push(e.record);
  if (timeline) { wk.on("Timeline.eventRecorded", hear); await wk.send("Timeline.enable").catch(() => {}); await wk.send("Timeline.start", {}); }
  const began = Date.now(), gaps = await act(), took = Date.now() - began;
  if (timeline) { await wk.send("Timeline.stop"); wk.removeListener?.("Timeline.eventRecorded", hear); }
  const flat: { type: string; ms: number; clip?: number[] }[] = [];
  const walk = (r: any) => { flat.push({ type: r.type, ms: ((r.endTime ?? r.startTime) - r.startTime) * 1000, clip: r.data?.clip }); (r.children ?? []).forEach(walk); };
  records.forEach(walk);
  const area = (c: number[]) => { const xs = [c[0], c[2], c[4], c[6]], ys = [c[1], c[3], c[5], c[7]]; return [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)].map(Math.round); };
  const paints = flat.filter(f => f.type === "Paint"), sizes: Record<string, { n: number; ms: number }> = {};
  for (const p of paints) { const k = p.clip ? area(p.clip).join("x") : "?"; (sizes[k] ??= { n: 0, ms: 0 }).n++; sizes[k].ms += p.ms; }
  const sum = (type: string) => +flat.filter(f => f.type === type).reduce((a, b) => a + b.ms, 0).toFixed(0);
  return { took, frames: gaps.length, median: +middle(gaps).toFixed(0), max: +Math.max(0, ...gaps).toFixed(0), gaps: gaps.map(Math.round), paints: paints.length, paint: sum("Paint"), composite: sum("Composite"), rendering: sum("RenderingFrame"), layout: sum("Layout"), style: sum("RecalculateStyles"), scripts: sum("FunctionCall") + sum("FireAnimationFrame"),
    sizes: Object.entries(sizes).sort((a, b) => b[1].ms - a[1].ms).slice(0, 5).map(([k, v]) => `${k} x${v.n} ${(v.ms / v.n).toFixed(1)}ms`) };
}
for (const way of (process.env.WAYS ?? Object.keys(ways).join(",")).split(",")) test("probe: " + way, async ({ page }) => {
  test.setTimeout(420_000);
  const { css, count = 5000 } = ways[way];
  await openInApp(page, filledNote(1, count));
  if (css) await page.addStyleTag({ content: css });
  await page.waitForTimeout(1500);
  await page.evaluate(() => {
    const scroller = document.querySelector<HTMLElement>(".tablet-editor:not([hidden]) .editor-canvas")!, mode = scroller.querySelector<HTMLElement>(".page-mode")!;
    const frame = () => new Promise<number>(done => requestAnimationFrame(done)), pages = () => scroller.querySelector<HTMLElement>(".page-canvas")!.dataset.pageCount;
    const gaps = async (count: number, by = 0) => {
      const all: number[] = [], from = performance.now();
      for (let i = 0, last = await frame(); i < count && performance.now() - from < 25_000; i++) { if (by) scroller.scrollTop += by; const now = await frame(); all.push(now - last); last = now; }
      return all;
    };
    const follows = (name: string) => {
      const before = mode.style.getPropertyValue(name), from = performance.now();
      mode.style.setProperty(name, "1234px"); void scroller.scrollHeight;
      const took = performance.now() - from;
      mode.style.setProperty(name, before); void scroller.scrollHeight;
      return took;
    };
    (window as any).part = async (name: string): Promise<number[]> => {
      if (name === "top") { scroller.scrollTop = 0; const all: number[] = [], from = performance.now(); for (let i = 0, last = await frame(); i < 90 && pages() !== "1" && performance.now() - from < 25_000; i++) { const now = await frame(); all.push(now - last); last = now; } return all; }
      if (name === "rest 10") return gaps(10);
      if (name === "everything") return [follows("--everything")];
      if (name === "height") return [follows("--page-stack-natural-height")];
      if (name === "after height") return gaps(5);
      if (name === "near the end") { scroller.scrollTop = scroller.scrollHeight - scroller.clientHeight - 240; return gaps(10); }
      if (name === "plain") return gaps(20, 12);
      if (name === "pull") { window.dispatchEvent(new CustomEvent("sigma-hold", { detail: true })); return gaps(20, 12); }
      if (name === "stays") { window.dispatchEvent(new CustomEvent("sigma-hold", { detail: false })); return gaps(30); }
      return [];
    };
  });
  const all = await layers(page);
  console.log(`${label} | ${way} | surfaces\n` + all.map(l => `   ${l.name.padEnd(48)} ${l.w}x${l.h} ${l.mb}MB paints ${l.paints} <- ${l.why}`).join("\n"));
  let before = new Map(all.map(l => [l.name, l.paints]));
  // The first round with the inspector's record of what is painted, the second one without it: that costs time as well.
  for (const timeline of [true, false]) for (const part of ["top", "rest 10", "everything", "height", "after height", "near the end", "plain", "pull", "stays"]) {
    const row = { label, way, timeline, part, ...await recorded(page, () => page.evaluate(name => (window as any).part(name), part), timeline) };
    const now = await layers(page), painted = now.map(l => [l.name, l.paints - (before.get(l.name) ?? 0)] as const).filter(([, n]) => n).map(([n, c]) => `${n}+${c}`).join(" ");
    before = new Map(now.map(l => [l.name, l.paints]));
    appendFileSync(OUT, JSON.stringify({ ...row, painted, surfaces: now }) + "\n");
    console.log(`${label.padEnd(6)}|${way.slice(0, 21).padEnd(21)}|${timeline ? "rec" : "   "}|${part.padEnd(12)}|${String(row.took).padStart(6)}ms frames ${String(row.frames).padStart(2)} median ${String(row.median).padStart(5)} max ${String(row.max).padStart(5)}| paint ${row.paints}/${row.paint}ms comp ${row.composite} render ${row.rendering} layout ${row.layout} style ${row.style} js ${row.scripts}| ${row.sizes.join("  ")} | ${painted}`);
  }
});
