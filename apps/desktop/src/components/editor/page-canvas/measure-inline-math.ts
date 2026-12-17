import { createInlineMathBodyElement } from "@/features/rendering/adapters";
import type { MathRenderEnvironment } from "@/lib/math-environment";

// Font loading can trigger several passes before any measurements are usable.
// Do not rebuild the representative (and invalidate all its line boxes) on each pass.
const rendered = new WeakMap<HTMLElement, { tex: string; environment: MathRenderEnvironment }>();

// The inline frame is an unbreakable atom in probeFlow. Measure one real
// MathLive box per formula and inherited type style. A zero-height inline
// block inside it marks the baseline, including for fractions and radicals.
export function measureInlineMath(flow: HTMLElement, environment: MathRenderEnvironment, zoom: number) {
  const groups = new Map<string, HTMLElement[]>();
  for (const slot of flow.querySelectorAll<HTMLElement>("[data-measure-formula]")) {
    const frame = slot.parentElement!;
    const style = getComputedStyle(frame);
    const key = JSON.stringify([slot.dataset.measureFormula, style.fontFamily, style.fontSize, style.fontWeight,
      style.fontStyle, style.fontStretch, style.letterSpacing, style.wordSpacing, style.lineHeight, style.direction]);
    const group = groups.get(key);
    if (group) group.push(slot);
    else groups.set(key, [slot]);
  }
  if (!groups.size) return;
  for (const [slot] of groups.values()) {
    const tex = slot.dataset.measureFormula!;
    const current = rendered.get(slot);
    if (current?.environment === environment && current.tex === tex) continue;
    slot.removeAttribute("style");
    const baseline = flow.ownerDocument.createElement("span");
    baseline.style.display = "inline-block";
    slot.replaceChildren(createInlineMathBodyElement(tex, { environment }), baseline);
    rendered.set(slot, { tex, environment });
  }
  // Flush the representative boxes before checking fonts, including formulas
  // which occur only once. Never propagate fallback-font metrics.
  flow.getBoundingClientRect();
  if (flow.ownerDocument.fonts?.status === "loading") return;
  const measurements = [];
  for (const [slot, ...copies] of groups.values()) {
    if (!copies.length) continue;
    const rect = slot.parentElement!.getBoundingClientRect();
    const baseline = slot.lastElementChild!.getBoundingClientRect().top;
    measurements.push({ copies, width: rect.width / zoom, height: rect.height / zoom, descent: (rect.bottom - baseline) / zoom });
  }
  for (const { copies, width, height, descent } of measurements) {
    for (const copy of copies) {
      if (copy.childElementCount) {
        copy.replaceChildren();
        rendered.delete(copy);
      }
      Object.assign(copy.style, {
        display: "inline-block", width: `${width}px`, height: `${height}px`, verticalAlign: `${-descent}px`,
      });
    }
  }
}
