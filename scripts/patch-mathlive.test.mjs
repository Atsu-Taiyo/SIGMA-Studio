import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isPatched, MATHLIVE_BUNDLES, patchSource } from "./patch-mathlive.mjs";

const mathlive = fileURLToPath(new URL("../node_modules/mathlive/", import.meta.url));

test("every installed MathLive bundle carries the whole patch, once", () => {
  for (const [bundle, replacements] of Object.entries(MATHLIVE_BUNDLES)) {
    const installed = readFileSync(path.join(mathlive, bundle), "utf8");
    assert.ok(isPatched(installed), bundle);
    assert.equal(patchSource(installed, replacements), installed, bundle);
    assert.ok(installed.includes(replacements[0].patched), bundle);
    assert.equal(installed.split("sigmaIsPrescript(){").length, 2, bundle);
    // MathLive changed under the patch, or an older patch of ours is installed: stop instead of patching half of it.
    assert.throws(() => patchSource("", replacements), /Unexpected MathLive source/);
    assert.throws(() => patchSource(installed.replace(/\/\/ sigma-patch \w+/, ""), replacements), /Unexpected MathLive source/);
  }
});

test("MathLive draws \\rule with a macro, a group or nothing it reads in its brackets", () => {
  // The browser bundles need a DOM. They carry the same patch, checked above.
  for (const bundle of ["mathlive-ssr.min.mjs"]) {
    for (const tex of [String.raw`\rule[\answer]{1em}{1em}`, String.raw`\rule[{\answer}]{1em}{1em}`, String.raw`\rule[1em}{1em}`, String.raw`x+\rule[-]{1em}{1em}`]) {
      // A process of its own: the unpatched loop never yields, so only a timeout ends it.
      const markup = execFileSync(process.execPath, ["--input-type=module", "-e", `
        const { convertLatexToMarkup } = await import(${JSON.stringify(pathToFileURL(path.join(mathlive, bundle)).href)});
        process.stdout.write(convertLatexToMarkup(process.argv[1], { macros: { answer: "2em" } }));`, tex],
      { encoding: "utf8", timeout: 20_000, killSignal: "SIGKILL" });
      assert.match(markup, /ML__/, `${bundle}: ${tex}`);
    }
  }
});

test("MathLive puts the space before left scripts, and only before scripts that belong to the next symbol", async () => {
  const { convertLatexToMarkup } = await import(pathToFileURL(path.join(mathlive, "mathlive-ssr.min.mjs")).href);
  // Symbols, `␣` for a space between symbols, `[…]` for scripts and `·` for their right margin.
  const layout = (tex) => convertLatexToMarkup(tex)
    .replace(/<span class="ML__(?:pstrut|strut|vlist-s)[^>]*>[^<]*<\/span>/g, "")
    .replace(/<span style="display:inline-block;width:[\d.]+em"><\/span>/g, "␣")
    .replace(/<span class="ML__msubsup">/g, "[")
    .replace(/<span style="[^"]*margin-right:0\.05em[^"]*">/g, "·")
    .replace(/<[^>]*>/g, "");
  for (const [tex, expected] of [
    [String.raw`={}_{2}\mathrm{C}_{1}`, "=␣[2C[·1"],
    [String.raw`x-{}_{2}\mathrm{P}_{1}`, "x␣−␣[2P[·1"],
    [String.raw`=_{2}\mathrm{C}_{1}`, "=␣[2C[·1"],
    [String.raw`={}_{2}{\text{C}}_{1}`, "=[2C[·1"],
    [String.raw`3{}_{2}\text{C}_{1}`, "3[2C[·1"],
    [String.raw`={}_{2}\Pi_{1}`, "=␣[2Π[·1"],
    [String.raw`={}^{14}_{6}\mathrm{C}`, "=␣[614C"],
    [String.raw`={}^{14}{}_{6}\mathrm{C}`, "=␣[·14[6C"],
    [String.raw`\log{}_{2}\mathrm{C}_{1}`, "log␣[2C[·1"],
    // Not left scripts: as MathLive draws them.
    [String.raw`={}_{2}`, "=[·2"],
    [String.raw`={}_{2}+3`, "=[·2␣+3"],
    [String.raw`x=a{}_{1}b`, "x␣=␣a[·1b"],
    [String.raw`\sin{}^{2}x`, "sin[·2␣x"],
    [String.raw`\log{}_{2}x`, "log[·2␣x"],
    [String.raw`\left[x\right]{}_{0}^{1}\mathrm{C}`, "[x][01␣C"],
    [String.raw`A\sim_{R}B_{1}`, "A␣∼[·R␣B[·1"],
    [String.raw`\mathrm{P}_{1}\mathrm{P}_{2}`, "P[·1P[·2"],
  ]) assert.equal(layout(tex), expected, tex);
});
