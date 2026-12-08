import { createRequire } from "node:module";
import path from "node:path";
import * as mathliveStub from "../../electron/mathlive-main-stub";

/**
 * Lets this Node test process load SigmaDoc code that imports MathLive, which touches DOM globals as
 * it loads. Electron's main process gets the same stub: `scripts/build-electron.mjs` aliases MathLive
 * to `electron/mathlive-main-stub.ts`. Import this before any module that reaches MathLive.
 */
const appRequire = createRequire(path.resolve(__dirname, "../../package.json"));
const file = appRequire.resolve("mathlive");
appRequire.cache[file] = { id: file, filename: file, loaded: true, exports: mathliveStub } as unknown as NodeJS.Module;
