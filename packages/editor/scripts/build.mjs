import { build } from "esbuild";
import { copyFile, rename } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { createBuildOptions } from "./build-options.mjs";
import { assertImportMetaUrlAssetsExist, copyImportMetaUrlAssets } from "./import-meta-url-assets.mjs";

const buildResult = await build(createBuildOptions());

// WebMCP intentionally reuses these pure SigmaDoc execution modules: the draft tools, and the
// three-way merge that applies a draft over the human's edits (the merge basis and replay, the
// applied-diff helper they read, and the counters of the merge's fallbacks), the schema and
// pure patch of a problem's layout that edit_problem accepts, the block positions the figure tools
// anchor to (measured on the page, else estimated), and the default typography of inserted blocks.
// Keep the allowlist exact so provider/runtime AI code still cannot enter the public package.
const allowedWebMcpExecutionModules = new Set([
  "ai-edit-attachment-names.ts",
  "ai-edit-reference.ts",
  "ai-insertion-typography.ts",
  "ai-overlay-placement.ts",
  "applied-document-diff.ts",
  "measured-block-layout.ts",
  "problem-layout-patch.ts",
  "proposal-merge-basis.ts",
  "proposal-merge-metrics.ts",
  "proposal-replay.ts",
  "sigma-doc-agent-tools.ts",
  "sigma-doc-edit-schema.ts",
  "sigma-doc-search.ts",
  "svg-image.ts",
  "validation-locale.ts",
]);
const forbiddenPrivateAiInputs = Object.keys(buildResult.metafile.inputs).filter((inputPath) => {
  if (inputPath.includes("/features/ai-edit/") || /\/components\/editor\/(?:Ai|ai-)/.test(inputPath)) {
    return true;
  }
  if (!inputPath.includes("/lib/ai/")) return false;
  const fileName = inputPath.slice(inputPath.lastIndexOf("/") + 1);
  return !allowedWebMcpExecutionModules.has(fileName);
});
if (forbiddenPrivateAiInputs.length > 0) {
  throw new Error(
    `公開Editorのbundleにデスクトップ専用AI実装が混入しています:\n${forbiddenPrivateAiInputs.join("\n")}`,
  );
}

const outdir = fileURLToPath(new URL("../dist", import.meta.url));
await copyImportMetaUrlAssets({ metafile: buildResult.metafile, outdir });
await assertImportMetaUrlAssetsExist(outdir);

await rename(
  new URL("../dist/index.css", import.meta.url),
  new URL("../dist/styles.css", import.meta.url),
);

await copyFile(new URL("../src/styles.css.d.ts", import.meta.url), new URL("../dist/styles.css.d.ts", import.meta.url));
