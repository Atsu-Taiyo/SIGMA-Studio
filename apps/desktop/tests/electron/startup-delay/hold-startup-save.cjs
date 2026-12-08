// Loaded into the Electron main process (see add-to-launch.cjs). Every page the window loads records,
// when it has finished starting, which materials are open: the first workspace save it sends that carries a
// layout (a test never sends one). That record is held here for 5 seconds, or less if the page reloads, navigates
// or closes first, so it lands after what the test wrote meanwhile: a startup as slow as a busy CI machine's. The
// cap stays under the 15-second expect timeout, so a test that waits for the page to say it is ready still can. A material the test
// creates through the page waits until that page has sent its record (at most 10 seconds): the startup is as
// far along as it can be when the test writes, as on a fast machine with a slow test.
const HOLD_MS = 5_000;
if (process.versions.electron && process.type === "browser") install();

function install() {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- loaded with --require / -r, which takes CommonJS.
  const fs = require("node:fs");
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- loaded with --require / -r, which takes CommonJS.
  const { app, ipcMain } = require("electron");
  const log = (line) => { if (process.env.HOLD_STARTUP_SAVE_LOG) fs.appendFileSync(process.env.HOLD_STARTUP_SAVE_LOG, `${new Date().toISOString()} ${process.env.SIGMA_STUDIO_USER_DATA_DIR} ${line}\n`); };
  const pages = new WeakMap();
  const page = (contents) => {
    if (!pages.has(contents)) pages.set(contents, { generation: 0, held: new Set(), waiting: [], sent: [] });
    return pages.get(contents);
  };
  const releaseAll = (contents, why) => { for (const release of page(contents).waiting.splice(0)) release(why); };

  app.on("web-contents-created", (_event, contents) => {
    contents.on("did-start-navigation", (details, _url, isInPlace, isMainFrame) => {
      const sameDocument = typeof details?.isSameDocument === "boolean" ? details.isSameDocument : isInPlace;
      const mainFrame = typeof details?.isMainFrame === "boolean" ? details.isMainFrame : isMainFrame;
      if (sameDocument || !mainFrame) return;
      page(contents).generation += 1;
      releaseAll(contents, "navigation");
    });
    contents.once("destroyed", () => releaseAll(contents, "close"));
  });

  const handle = ipcMain.handle.bind(ipcMain);
  ipcMain.handle = (channel, listener) => {
    if (channel === "storage:create-file-from-document") {
      return handle(channel, async (event, ...rest) => {
        const current = page(event.sender);
        if (!current.held.has(current.generation)) {
          const started = Date.now();
          await new Promise((resolve) => { current.sent.push(resolve); setTimeout(resolve, 10_000); });
          log(`create waited ${Date.now() - started}ms for page ${current.generation}`);
        }
        return listener(event, ...rest);
      });
    }
    if (channel !== "storage:save-workspace") return handle(channel, listener);
    return handle(channel, async (event, state, ...rest) => {
      const current = page(event.sender);
      if (state && typeof state === "object" && state.layout && !current.held.has(current.generation)) {
        current.held.add(current.generation);
        for (const resume of current.sent.splice(0)) resume();
        log(`held page ${current.generation} ${JSON.stringify({ active: state.activeFileId, open: state.openFileIds })}`);
        const generation = current.generation;
        const why = await new Promise((resolve) => { current.waiting.push(resolve); setTimeout(() => resolve("timeout"), HOLD_MS); });
        log(`released page ${generation} on ${why}`);
      }
      return listener(event, state, ...rest);
    });
  };
}
