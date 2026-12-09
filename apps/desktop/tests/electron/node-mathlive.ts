import { createRequire } from "node:module";
import path from "node:path";

/**
 * Lets this Node test process load SigmaDoc code that imports MathLive. Playwright compiles specs to
 * CommonJS, and `require("mathlive")` resolves to the browser build, which touches DOM globals as it
 * loads. An `import` in Node resolves to the DOM-free SSR build instead (vitest, and the Electron main
 * process and MCP server bundles from `scripts/build-electron.mjs`), so the require cache gets that same
 * build under the browser build's name. Import this before any module that reaches MathLive.
 */
const appRequire = createRequire(path.resolve(__dirname, "../../package.json"));
const file = appRequire.resolve("mathlive");
const ssr: unknown = appRequire(path.join(path.dirname(file), "mathlive-ssr.min.mjs"));
appRequire.cache[file] = { id: file, filename: file, loaded: true, exports: ssr } as unknown as NodeJS.Module;
