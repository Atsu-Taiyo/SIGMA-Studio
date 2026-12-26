// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { formulaIn } from "../../ai/formula";

const L = String.raw;

describe("the formula in an answer of SIGMA AI", () => {
  it.each([
    // What was asked for.
    [L`x=\frac{-b\pm\sqrt{b^2-4ac}}{2a}`, L`x=\frac{-b\pm\sqrt{b^2-4ac}}{2a}`],
    [L`\begin{aligned} x^2-5x+6 &= 0 \\ (x-2)(x-3) &= 0 \end{aligned}`, L`\begin{aligned} x^2-5x+6 &= 0 \\ (x-2)(x-3) &= 0 \end{aligned}`],
    [L`\begin{cases} x+y=5 \\ 2x-y=1 \end{cases}`, L`\begin{cases} x+y=5 \\ 2x-y=1 \end{cases}`],
    [L`\ce{2H2 + O2 -> 2H2O}`, L`\ce{2H2 + O2 -> 2H2O}`],
    [L`x=1 \text{ または } x=2`, L`x=1 \text{ または } x=2`],
    [L`3x+`, L`3x+`],
    ["AB", "AB"],
    // What comes around it although nobody asked for it.
    ["```latex\nx^2+1\n```", "x^2+1"],
    ["$x^2+1$", "x^2+1"],
    [L`\[ x^2+1 \]`, "x^2+1"],
    ["この画像の数式は次のとおりです。\n\n$$\nx^2+1\n$$\n\nいかがでしょうか。", "x^2+1"],
    ["$x=1$ または $x=2$", L`x=1\text{ または }x=2`],
    // Several rows, however they come.
    ["$$x+y=5$$\n$$2x-y=1$$", L`\begin{aligned}x+y&=5\\2x-y&=1\end{aligned}`],
    ["x+y=5\n2x-y=1", L`\begin{aligned}x+y&=5\\2x-y&=1\end{aligned}`],
    [L`x+y=5 \\ 2x-y=1 \\`, L`\begin{aligned}x+y&=5\\2x-y&=1\end{aligned}`],
    [L`\begin{align*} x+y=5 \\[4pt] 2x-y=1 \end{align*}`, L`\begin{aligned}x+y&=5\\2x-y&=1\end{aligned}`],
    [L`\begin{gather} x+y=5 \notag \\ 2x-y=1 \end{gather}`, L`\begin{aligned}x+y&=5\\2x-y&=1\end{aligned}`],
    [L`\begin{aligned} x=1 \end{aligned}`, "x=1"],
    [L`x &= 1`, "x = 1"],
    ["|x| =\n\\begin{cases}\nx & (x \\geqq 0) \\\\\n-x & (x < 0)\n\\end{cases}", L`|x| = \begin{cases} x & (x \geqq 0) \\ -x & (x < 0) \end{cases}`],
    [L`f(x)=x \\ g(x)=\begin{cases}1 & (x>0)\\0 & (x\leqq 0)\end{cases}`, L`\begin{aligned}&f(x)=x\\&g(x)=\begin{cases}1 & (x>0)\\0 & (x\leqq 0)\end{cases}\end{aligned}`],
    [L`\left\{ \begin{array}{l} x+y=5 \\ 2x-y=1 \end{array} \right.`, L`\left\{ \begin{array}{l} x+y=5 \\ 2x-y=1 \end{array} \right.`],
    // What the note writes in another way, or cannot draw.
    [L`x^2=4 \tag{1}`, L`x^2=4 \quad(1)`],
    [L`\displaystyle \int_0^1 x\,dx`, L`\int_0^1 x\,dx`],
    ["20% + x", L`20\% + x`],
    ["よって x=2。", L`\text{よって} x=2\text{。}`],
    [L`{}_{n}\mathrm{C}_{r}={}_{n}\mathrm{C}_{n-r}`, L`_{n}\mathrm{C}_{r}=_{n}\mathrm{C}_{n-r}`],
    [L`2{}_{5}\mathrm{C}_{2}`, L`2{}_{5}\mathrm{C}_{2}`],
  ])("%j", (answer, tex) => { expect(formulaIn(answer)).toBe(tex); });

  it.each([
    "", "NONE", "`NONE`", "NONE.",
    "数式を読み取れませんでした。", "画像 1 には、数式が含まれていないようです。", L`\text{読み取れません}`,
    "I cannot see any formula in this image.",
    // Cut off in the middle, and what nothing here can draw.
    L`\frac{1}{2`, L`\begin{aligned} x&=1 \\ y&=`, L`x=1}`, L`\foo{x}`, L`\begin{tabular}{l} x \end{tabular}`,
  ])("none in %j", answer => { expect(formulaIn(answer)).toBeUndefined(); });
});
