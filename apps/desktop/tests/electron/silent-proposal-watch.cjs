// Loaded into the Electron main process with `-r <this file>` (Playwright drops NODE_OPTIONS when it starts
// Electron). fs.watch on the AI proposals folder attaches but never reports, as when fseventsd is too busy to
// deliver: the app has to find a proposal the MCP server wrote without the watcher. Other folders keep their
// real watcher. `globalThis.silencedProposalWatches` counts the watchers it silenced, so a spec can check that
// the app really watched this folder.
if (process.versions.electron && process.type === "browser") install();

function install() {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- loaded with -r, which takes CommonJS.
  const fs = require("node:fs");
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- loaded with -r, which takes CommonJS.
  const path = require("node:path");
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- loaded with -r, which takes CommonJS.
  const { EventEmitter } = require("node:events");
  const proposalsDir = path.join(process.env.SIGMA_STUDIO_USER_DATA_DIR ?? "", "data", "proposals");
  const watch = fs.watch;
  globalThis.silencedProposalWatches = 0;
  fs.watch = function (filename, ...rest) {
    if (path.resolve(String(filename)) !== proposalsDir) return watch.call(this, filename, ...rest);
    globalThis.silencedProposalWatches += 1;
    const silent = new EventEmitter();
    silent.close = () => undefined;
    silent.ref = () => silent;
    silent.unref = () => silent;
    return silent;
  };
}
