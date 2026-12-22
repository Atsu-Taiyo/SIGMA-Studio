// node --no-warnings apps/ipad/tests/reopen-sim.mjs <simulator>
//
// Whether a Debug build on the simulator goes back to the note which was open last:
//   again     after an ordinary end of the app,
//   saved     when the note was saved after it was opened, and the file provider service of iPadOS has started again
//             since, as after a restart of the iPad. A save makes a new file with a new number, and only the memory of
//             that service leads from the old number to it,
//   renamed   after the note was renamed and written again in Files while the app was closed.
// It takes about a minute. Use a simulator of its own: the service which is ended belongs to that simulator only.
import { execFileSync } from "node:child_process";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [sim] = process.argv.slice(2);
if (!sim) throw new Error("usage: node apps/ipad/tests/reopen-sim.mjs <simulator>");
const APP = "com.chocoschools.sigma.note", NAMES = ["reopen-test.sigma", "reopen-test-2.sigma"];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const simctl = (args, env = {}) => execFileSync("xcrun", ["simctl", ...args], { encoding: "utf8", env: { ...process.env, ...env } }).trim();
const end = () => { try { execFileSync("xcrun", ["simctl", "terminate", sim, APP], { stdio: "ignore" }); } catch { /* not running */ } };

const data = simctl(["get_app_container", sim, APP, "data"]), [note, renamed] = NAMES.map(name => join(data, "Documents", name));
const json = id => JSON.stringify({
  version: "2.1", docId: id, metadata: { title: "開き直す" },
  content: [{ type: "paragraph", id: "p_0", children: [{ type: "text", text: "開き直す" }] }],
  outputProfiles: { student: {}, teacher: { showSolutions: true, showHints: true }, answerBook: { includeAnswers: true, onlySolutions: true } },
  pageLayout: {
    preset: "A4", orientation: "portrait", pageSize: { widthMm: 210, heightMm: 297 }, marginsMm: { top: 18, right: 17, bottom: 18, left: 17 },
    flow: { type: "columns", columnCount: 1, columnGapMm: 8 }, background: "none", sections: [{ id: "section_0", startBlockId: "p_0" }],
    overlay: { overlaySnapshot: { version: 1, assets: {}, shapes: [] } },
  },
});
/** The file the app opened since it was started, from what UIKit says about its documents. */
async function opened(env, meanwhile = () => {}) {
  end();
  await sleep(300);
  meanwhile();
  const pid = simctl(["launch", sim, APP], env).split(": ")[1];
  for (let i = 0; i < 15; i++) {
    await sleep(1000);
    const log = simctl(["spawn", sim, "log", "show", "--last", "40s", "--style", "compact", "--predicate",
      `processID == ${pid} AND eventMessage BEGINSWITH "opening document"`]);
    const name = log.match(/fileURL: file:\S*\/([^/\s]+) documentState/)?.[1];
    if (name) return decodeURIComponent(name);
  }
}
/** Ends the file provider service. The system starts it again by itself, some seconds later. */
function endFileProvider() {
  const row = simctl(["spawn", sim, "launchctl", "list"]).split("\n").find(line => line.endsWith("com.apple.FileProvider"));
  const pid = Number(row?.split("\t")[0]);
  if (pid > 0) process.kill(pid, "SIGKILL");
  return pid > 0;
}

/** Writes the note as a new file which takes the place of the old one, as a save does. */
function writeAgain(from, to) {
  writeFileSync(to + ".new", readFileSync(from));
  rmSync(from);
  renameSync(to + ".new", to);
}

const result = {};
try {
  end();
  for (const file of [note, renamed]) rmSync(file, { force: true });
  writeFileSync(note, json("doc_reopen_test"));
  if (await opened({ SIMCTL_CHILD_SIGMA_UI_OPEN: NAMES[0] }) !== NAMES[0]) throw new Error("the note did not open");
  await sleep(4000);
  result.again = await opened({}) === NAMES[0];
  await sleep(4000);
  result.saved = await opened({}, () => { writeAgain(note, note); result.serviceEnded = endFileProvider(); }) === NAMES[0];
  await sleep(4000);
  // Neither the path nor the number of the old file leads to the new one.
  result.renamed = await opened({}, () => writeAgain(note, renamed)) === NAMES[1];
} finally {
  end();
  for (const file of [note, renamed]) rmSync(file, { force: true });
}
console.log(JSON.stringify(result));
if (!(result.again && result.saved && result.serviceEnded && result.renamed)) process.exit(1);
