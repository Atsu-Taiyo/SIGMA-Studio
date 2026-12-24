import { describe, expect, it } from "vitest";

import { measureTexBoxEm } from "@/features/rendering/adapters/math-metrics";
import { separateLeftScripts } from "@/lib/left-scripts";
import { createMathRenderEnvironment } from "@/lib/math-environment";
import { convertLatexToMarkupCached } from "@/lib/math-tex";

const L = String.raw;
const env = createMathRenderEnvironment();
const draw = (tex: string) => convertLatexToMarkupCached(tex, env);

describe("左の添字を前の記号と切り離す", () => {
  // MathLive は \dots を知らないので、\dots を含む式は KaTeX が描く。
  it.each([
    [L`\dots+_n\mathrm{C}_n`, L`\dots+{}_n\mathrm{C}_n`],
    [L`\dots=_{2n}\mathrm{C}_{n}+_{n}\mathrm{P}_{r}`, L`\dots={}_{2n}\mathrm{C}_{n}+{}_{n}\mathrm{P}_{r}`],
    [L`\dots\times _{n_{1}}\mathrm{H}_r`, L`\dots\times {}_{n_{1}}\mathrm{H}_r`],
    [L`\dots(_nC_r,_n\Pi_r)`, L`\dots({}_nC_r,{}_n\Pi_r)`],
    [L`\dots\leqq_\alpha{\rm C}_1`, L`\dots\leqq{}_\alpha{\rm C}_1`],
  ])("%s", (tex, drawn) => {
    expect(separateLeftScripts(tex)).toBe(drawn);
    expect(draw(tex)).toContain('class="katex"');
    expect(draw(tex)).toBe(draw(drawn));
  });

  it.each([
    L`+{}_n\mathrm{C}_n`, L`x_n\mathrm{C}_n`, L`\sum_n\mathrm{C}_n`, L`\frac12_n\mathrm{C}_r`, L`=_n x_r`,
    L`+_n\mathrm{C}`, L`+^{14}_6\mathrm{C}_1`, L`\max_n\mathrm{C}_r`, L`\ce{A +_n C_2}`,
  ])("左の添字でないものは変えない: %s", (tex) => {
    expect(separateLeftScripts(L`\dots ${tex}`)).toBe(L`\dots ${tex}`);
  });

  it.each([L`a+_n\mathrm{C}_r`, L`a\leqq_n\mathrm{C}_r`, L`(_n\mathrm{H}_r)`])(
    "MathLive が描く式は、編集中の欄と同じ TeX のまま: %s", (tex) => {
      expect(separateLeftScripts(tex)).toBe(tex);
      expect(draw(tex)).toContain("ML__");
    });

  it("幅の測定も同じ TeX を使う", () => {
    expect(measureTexBoxEm(L`\dots+_n\mathrm{C}_n`, env)).toEqual(measureTexBoxEm(L`\dots+{}_n\mathrm{C}_n`, env));
  });
});
