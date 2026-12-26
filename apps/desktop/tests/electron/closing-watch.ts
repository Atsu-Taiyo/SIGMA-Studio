import { _electron, test, type ElectronApplication } from "@playwright/test";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

/**
 * Writes down where the app stands when it takes long to close. Loaded by `playwright.electron.config.ts`, so it
 * covers every app the desktop tests start. It only looks: a test passes or fails as it would without it.
 *
 * `app.close()` waits without a limit until the app's process has ended and nothing holds its output any more. The
 * app's own closing steps, Electron ending its process, and a process the app left behind therefore look the same
 * from a test: it runs out of time at "Close context". That happened once in about ten thousand closings on CI
 * (2026-12-24), with nothing left to tell them apart, and not once in 2,700 tries to bring it back.
 */

/** Longer than the app's own closing steps may take together: a save up to 15 s, the others up to 3 s each. */
const LONG = 30_000;

const launch = _electron.launch.bind(_electron);
let launched = 0;

_electron.launch = async (options) => {
  const app = await launch(options);
  const steps = path.join(tmpdir(), `sigma-closing-${process.pid}-${launched += 1}.txt`);
  // Not waited for, so the test's own first message reaches the app as early as it did before.
  void app.evaluate(({ app, BrowserWindow }, file) => {
    const { appendFileSync } = process.getBuiltinModule("node:fs");
    // `before-quit` comes once for each closing step in main.ts, so their number tells the step it stands at.
    const say = (step: string) => appendFileSync(file, `${new Date().toISOString()} ${step}\n`);
    // On Linux a window that is just being made is both in the list and announced afterwards.
    const watched = new WeakSet<InstanceType<typeof BrowserWindow>>();
    const watch = (window: InstanceType<typeof BrowserWindow>) => {
      if (watched.has(window)) return;
      watched.add(window);
      window.prependListener("close", () => say("window close"));
      window.once("closed", () => say("window closed"));
    };
    BrowserWindow.getAllWindows().forEach(watch);
    app.on("browser-window-created", (_event, window) => watch(window));
    app.prependListener("before-quit", () => say("before-quit"));
    app.prependListener("will-quit", () => say("will-quit"));
    app.prependListener("quit", () => say("quit"));
  }, steps).catch(() => {});
  const close = app.close.bind(app);
  app.close = async () => {
    const timer = setTimeout(() => void writeDown(app, steps).catch(console.error), LONG);
    try {
      await close();
    } finally {
      clearTimeout(timer);
      rmSync(steps, { force: true });
    }
  };
  return app;
};

async function writeDown(app: ElectronApplication, steps: string): Promise<void> {
  const child = app.process();
  const said = existsSync(steps) ? readFileSync(steps, "utf8").trim() : "";
  const where = child.exitCode !== null || child.signalCode !== null
    ? "Its process has ended, but a process it started still holds its output."
    : / quit$/m.test(said) ? "It has said `quit`, but its process is still there."
      : "It has not said `quit`: its own closing steps are not over.";
  const folder = outputFolder();
  const pages = await Promise.all(app.windows().filter((page) => !page.isClosed()).map(async (page, index) => {
    await page.screenshot({ path: path.join(folder, `window-${index + 1}.png`), timeout: 5_000 }).catch(() => {});
    const shown = page.evaluate(() => [...document.querySelectorAll<HTMLElement>("[role=dialog], [role=alertdialog], .save-state")]
      .map((element) => element.innerText.trim()).filter(Boolean).join(" / "));
    return Promise.race([shown, sleep(5_000).then(() => "(the page does not answer)")]).catch(String);
  }));
  const processes = await processList();
  // The app's own group, and what runs from the app's folder outside it (the crash recorder has a group of its own).
  const folderOfApp = child.spawnfile.replace(/\.app\/.*$|[^\\/]*$/, "");
  const listed = new Set<string>();
  const running = processes.filter((line) => {
    const [group, pid] = line.trim().split(/\s+/);
    return (group === String(child.pid) || line.includes(folderOfApp)) && !listed.has(pid!) && listed.add(pid!);
  });
  const report = [
    `The app has not finished closing after ${LONG / 1_000} s. ${where}`,
    `Steps: ${said || "(none)"}`,
    ...pages.map((shown, index) => `Window ${index + 1} is open and shows: ${shown || "(no dialog)"}`),
    "Still running:", ...running.map((line) => line.slice(0, 200)),
  ].join("\n");
  writeFileSync(path.join(folder, "closing.txt"), `${report}\n\nEvery process:\n${processes.join("\n")}\n`);
  console.log(`${report}\nMore in ${folder}`);
}

/** Under the test's results, which CI keeps after a failure. No test runs while the global setup closes its app. */
function outputFolder(): string {
  let folder = path.join(tmpdir(), `sigma-closing-${process.pid}`);
  try { folder = test.info().outputPath("slow-closing"); } catch { /* No test is running. */ }
  mkdirSync(folder, { recursive: true });
  return folder;
}

/** Every process, its group first (the app's group has the app's own number); on Linux every thread and what it waits for. */
function processList(): Promise<string[]> {
  const columns = process.platform === "linux" ? ["-eLo", "pgid,pid,ppid,lwp,stat,wchan:32,etime,comm,args"] : ["-Ao", "pgid,pid,ppid,stat,etime,command"];
  return new Promise((resolve) => {
    if (process.platform === "win32") resolve([]);
    else execFile("ps", columns, { maxBuffer: 1 << 26, timeout: 5_000 }, (_error, stdout) => resolve(stdout.trimEnd().split("\n")));
  });
}
