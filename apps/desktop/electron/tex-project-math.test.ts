import { describe, expect, it } from "vitest";
import { createNativeTexMath } from "./tex-project-math";

const raw = String.raw;
describe("executable math in an editable TeX project", () => {
  it("keeps native arrays and fractions and namespaces document macros", () => {
    const math = createNativeTexMath(raw`\newcommand{\pair}[2]{\frac{#1}{#2}}`);
    expect(math.declarations).toContain(raw`\newcommand{\SigmaUserpair}[2]{\frac{#1}{#2}}`);
    expect(math.formula(raw`\begin{aligned}a&=\pair{1}{2}\\b&=3\end{aligned}`))
      .toBe(raw`\begin{aligned}a&=\SigmaUserpair{1}{2}\\b&=3\end{aligned}`);
  });
  it("keeps non-math input out of runnable snippets and macro declarations", () => {
    const math = createNativeTexMath(raw`\newcommand{\outer}{\inner}\newcommand{\inner}{\input{file}}`);
    expect(math.declarations).toBe("");
    for (const value of [raw`\outer`, raw`\begin{document}x\end{document}`, "x}y{", "x^^41", "x%comment"]) {
      expect(math.formula(value)).toBeNull();
    }
  });
  it("leaves unfinished input to the original appearance, since one stops the whole LuaLaTeX run", () => {
    const math = createNativeTexMath(raw`\newcommand{\pair}[2]{\frac{#1}{#2}}`);
    for (const value of [raw`\frac{1}`, "x^", "x_", raw`\sqrt`, raw`\left(x`, raw`x\right)`, "x^2^3", "x__1", raw`\pair{1}`]) {
      expect(math.formula(value), value).toBeNull();
    }
    for (const value of [raw`\vv{AB}`, raw`\kyoutsuuchoice{1}`, raw`\pair{1}{2}`, raw`\left(\frac{1}{2}\right.`, raw`x^{2^{3}}`]) {
      expect(math.formula(value), value).not.toBeNull();
    }
  });
});
