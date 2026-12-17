import { expect, it } from "vitest";
import { mathLineFontSheet } from "./math-line-font-sheet";
it("groups by missing axes, scopes to a single surface and uses existing math text style variables", () => {
  const css = mathLineFontSheet("surface-a",new Map([["m",{fontFamily:"monospace",fontSize:24}],["n",{fontFamily:"monospace",fontSize:24}],["partial",{fontSize:9}]]));
  expect(css).toContain('[data-math-line-font-scope="surface-a"] :is([data-sigma-doc-math-inline][data-id="m"],[data-sigma-doc-math-inline][data-id="n"])');
  expect(css).toContain("--sigma-math-text-font-family:monospace");
  expect(css).toContain('data-id="partial"]){font-size:9pt}');
  expect(css).not.toMatch(/ML__|font-style|font-weight/);
});
it("escapes arbitrary IDs and rejects invalid CSS family syntax and sizes", () => {
  const id='</style>"},*[x]';
  const css = mathLineFontSheet('r:1',new Map([[id,{fontSize:18,fontFamily:'"incomplete'}],["bad",{fontFamily:'serif; color:red',fontSize:Infinity}]]));
  expect(css).not.toMatch(/<|>|incomplete|Infinity|color:red|data-id="bad"/);
  expect(css).toContain("font-size:18pt");
  expect(css).toContain('r\\3a 1');
});

it("accepts a quoted font name with a comma but rejects malformed fallback lists", () => {
  const family = '"Example, Hand", serif';
  expect(mathLineFontSheet("s",new Map([["a",{fontFamily:family}]]))).toContain("font-family:" + family);
  for (const fontFamily of ["serif,", "serif,,serif", '"part"oops', 'sans-serif, "unfinished']) {
    expect(mathLineFontSheet("s", new Map([["a",{fontFamily}]]))).toBe("");
  }
});
