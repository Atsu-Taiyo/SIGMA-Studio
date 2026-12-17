// @vitest-environment happy-dom
import { expect, it } from "vitest";
import { DEFAULT_MATH_RENDER_ENVIRONMENT } from "@/lib/math-environment";
import { measureInlineMath } from "./measure-inline-math";

it("shares the measured width, height and baseline only within the same formula and type size", () => {
  const flow = document.createElement("div");
  document.body.append(flow);
  try {
    const atom = (tex: string, size: number) => {
      const frame = document.createElement("span");
      frame.style.fontSize = size + "px";
      frame.getBoundingClientRect = () => new DOMRect(0, 30, 60, 40);
      const slot = document.createElement("span");
      slot.dataset.measureFormula = tex;
      frame.append(slot);
      flow.append(frame);
      return slot;
    };
    const first = atom("x", 12);
    const copy = atom("x", 12);
    const large = atom("x", 18);
    const other = atom("y", 12);
    const measure = () => measureInlineMath(flow, DEFAULT_MATH_RENDER_ENVIRONMENT, 2);
    measure();
    const baseline = first.lastElementChild!;
    baseline.getBoundingClientRect = () => new DOMRect(0, 62, 0, 0);
    measure();
    expect(copy.childElementCount).toBe(0);
    expect(copy.style.width).toBe("30px");
    expect(copy.style.height).toBe("20px");
    expect(copy.style.verticalAlign).toBe("-4px");
    expect(large.querySelector(".math-preview")).toBeTruthy();
    expect(other.querySelector(".math-preview")).toBeTruthy();
    first.dataset.measureFormula = "y";
    measure();
    expect(copy.querySelector(".math-preview")).toBeTruthy();
    expect(copy.style.height).toBe("");
    expect(other.childElementCount).toBe(0);
  } finally {
    flow.remove();
  }
});
