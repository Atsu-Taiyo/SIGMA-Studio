import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MATHLIVE_BUNDLES, patchSource } from "./patch-mathlive.mjs";

const mathlive = fileURLToPath(new URL("../node_modules/mathlive/", import.meta.url));

test("every installed MathLive bundle moves past a token no \\rule raise starts with", () => {
  for (const [bundle, replacement] of Object.entries(MATHLIVE_BUNDLES)) {
    const installed = readFileSync(path.join(mathlive, bundle), "utf8");
    assert.ok(installed.includes(replacement.patched), bundle);
    assert.equal(patchSource(installed, replacement), installed, bundle);
    const original = installed.replace(replacement.patched, replacement.source);
    assert.equal(patchSource(original, replacement), installed, bundle);
    assert.throws(() => patchSource(original.replace(replacement.source, ""), replacement), /Unexpected MathLive source/);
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
