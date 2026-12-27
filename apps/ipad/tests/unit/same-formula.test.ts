import { describe, expect, it } from "vitest";
import { isSameFormula } from "../../ai/same-formula";

const L = String.raw;

describe("whether a corrected formula says anything new", () => {
  it.each([
    ["x = 2", "x=2"],
    [L`(x-1)(x+1)`, L`x^2-1`],
    [L`\frac{1}{\sqrt2}`, L`\frac{\sqrt{2}}{2}`],
    [L`y=\left(x+\dfrac12\right)^{2}`, L`y=x^2+x+\frac{1}{4}`],
    [L`x^2+y^2=1`, L`y^{2}+x^{2}=1`],
    [L`-2a\cdot b`, L`-2ab`],
    [L`2x=4`, L`x=2`],
    [L`S=\pi r^2`, L`S=r^{2}\pi`],
    [L`3x+6y-9=0`, L`x+2y-3=0`],
    [L`x=2`, L`2=x`],
  ])("%s is %s", (one, other) => expect(isSameFormula(one, other)).toBe(true));

  it.each([
    [L`x=-\frac12`, L`x=\frac12`],
    [L`(x-2)(x+3)`, L`(x-2)(x-3)`],
    // The same only above zero.
    [L`\sqrt{x^2}`, "x"],
    [L`\frac{x^2}{x}`, L`\sqrt{x}`],
    // Divided by what may be zero.
    [L`ax=2a`, L`x=2`],
    // Two identities, each about something else.
    [L`x^2-1=(x-1)(x+1)`, L`x^2-4=(x-2)(x+2)`],
    // What cannot be told by numbers.
    [L`x=2,\ 3`, L`x=3,\ 2`],
    [L`x\geqq 2`, L`2\leqq x`],
    [L`\sin 2x`, L`2\sin x\cos x`],
    [L`A=a`, L`a=a`],
    [L`x_1+x_2`, L`x_2+x_1`],
    ["", ""],
    [L`\frac{1}{`, L`\frac{1}{2}`],
    [L`x>0 \text{ より}`, L`x>0`],
  ])("%s is not told to be %s", (one, other) => expect(isSameFormula(one, other)).toBe(false));
});
