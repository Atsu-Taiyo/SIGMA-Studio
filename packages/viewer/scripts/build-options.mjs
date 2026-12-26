import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const packageJson = JSON.parse(
  await readFile(resolve(import.meta.dirname, "../package.json"), "utf8"),
);
const packageNames = [
  ...Object.keys(packageJson.dependencies ?? {}),
  ...Object.keys(packageJson.peerDependencies ?? {}),
];
/**
 * The package ships its own MathLive (`#mathlive` in package.json) instead of importing the consumer's: this
 * repository fixes it in place (scripts/patch-mathlive.mjs), and an unfixed copy would draw left scripts such
 * as `{}_nC_r` with the wrong spacing. Both builds are needed, chosen as MathLive's own `exports` does: the
 * viewer reads the default macros from a mounted `<math-field>`, and `server` runs without a DOM.
 */
export const mathLiveFiles = {
  "mathlive.js": fileURLToPath(new URL("./mathlive.min.mjs", import.meta.resolve("mathlive/ssr"))),
  "mathlive-ssr.js": fileURLToPath(import.meta.resolve("mathlive/ssr")),
};
const external = ["#mathlive", ...packageNames.flatMap((packageName) => [packageName, `${packageName}/*`])];
const desktopSource = resolve(import.meta.dirname, "../../../apps/desktop/src");
export const runtimeAliases = {
  "@/lib/i18n/react": resolve(import.meta.dirname, "../src/i18n-react.ts"),
  "@/lib/i18n": resolve(import.meta.dirname, "../src/i18n.ts"),
  "@": desktopSource,
  "@sigma-studio/viewer-internal/print-surface": resolve(import.meta.dirname, "../../../apps/desktop/src/components/print/PrintPreview.tsx"),
  "@sigma-studio/viewer-internal/flow-surface": resolve(import.meta.dirname, "../../../apps/desktop/src/components/print/SigmaDocFlowSurface.tsx"),
  "@sigma-studio/viewer-internal/schema": resolve(import.meta.dirname, "../../../apps/desktop/src/lib/sigma-doc-schema.ts"),
  "@sigma-studio/viewer-internal/css-safety": resolve(import.meta.dirname, "../../../apps/desktop/src/features/document/css-safety.ts"),
};
const browserDefines = {
  "process.env.NODE_ENV": '"production"',
  "process.env.NEXT_PUBLIC_SIGMA_PERF": '"0"',
};

/**
 * The shipping bundle configuration, also exercised by package-boundary tests.
 *
 * Two entry points share one build: `index` (the React viewer for browsers) and `server` (the
 * DOM-free flow renderer for Node build steps). Splitting puts the renderer they share in one
 * chunk instead of shipping it twice. React stays external, so `server` renders with the
 * consumer's own `react-dom/server`.
 */
export function createBuildOptions() {
  return {
    entryPoints: {
      index: resolve(import.meta.dirname, "../src/index.ts"),
      server: resolve(import.meta.dirname, "../src/server.ts"),
    },
    outdir: resolve(import.meta.dirname, "../dist"),
    alias: { ...runtimeAliases, mathlive: "#mathlive" },
    bundle: true,
    define: browserDefines,
    entryNames: "[name]",
    chunkNames: "chunks/[name]-[hash]",
    assetNames: "assets/[name]-[hash]",
    splitting: true,
    external,
    format: "esm",
    jsx: "automatic",
    logLevel: "info",
    minify: true,
    platform: "browser",
    target: ["es2021"],
  };
}
