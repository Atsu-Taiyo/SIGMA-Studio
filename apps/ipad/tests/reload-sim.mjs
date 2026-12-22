// node --no-warnings apps/ipad/tests/reload-sim.mjs <simulator> [changes=30] [every-ms=1500]
//
// Writes 300 strokes without a rest in a Debug build on the simulator, while another writer changes the file of the
// open note again and again, as another device or a sync does. Every stroke has to be kept once, and every change
// from outside has to stay. It takes about a minute. Use a simulator of its own, without other notes: the strokes the
// app kept for the test note are removed first.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handwriting } from "./browser/handwriting.ts";

const [sim, changes = "30", every = "1500"] = process.argv.slice(2);
if (!sim) throw new Error("usage: node apps/ipad/tests/reload-sim.mjs <simulator> [changes] [every-ms]");
const APP = "com.chocoschools.sigma.note", NAME = "reload-test.sigma";
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const simctl = (...args) => execFileSync("xcrun", ["simctl", ...args], { encoding: "utf8" }).trim();

const work = join(tmpdir(), "sigma-reload-" + process.pid), pen = join(work, "pen.json");
mkdirSync(work, { recursive: true });
try { simctl("terminate", sim, APP); } catch { /* not running */ }
const data = simctl("get_app_container", sim, APP, "data"), note = join(data, "Documents", NAME);
rmSync(join(data, "Library", "Application Support", "Ink"), { recursive: true, force: true });
writeFileSync(note, JSON.stringify({
  version: "2.1", docId: "doc_reload_test", metadata: { title: "読み直し" },
  content: [{ type: "paragraph", id: "p_0", children: [{ type: "text", text: "" }] }],
  outputProfiles: { student: {}, teacher: { showSolutions: true, showHints: true }, answerBook: { includeAnswers: true, onlySolutions: true } },
  pageLayout: {
    preset: "A4", orientation: "portrait", pageSize: { widthMm: 210, heightMm: 297 }, marginsMm: { top: 18, right: 17, bottom: 18, left: 17 },
    flow: { type: "columns", columnCount: 1, columnGapMm: 8 }, background: "none", sections: [{ id: "section_0", startBlockId: "p_0" }],
    overlay: { overlaySnapshot: { version: 1, assets: {}, shapes: [] } },
  },
}));
execFileSync("xcrun", ["simctl", "launch", "--terminate-running-process", sim, APP],
  { env: { ...process.env, SIMCTL_CHILD_SIGMA_PENCIL_FILE: pen, SIMCTL_CHILD_SIGMA_UI_OPEN: NAME } });
await sleep(7000);

const { steps } = handwriting(300);
const id = Date.now() % 1e9;
writeFileSync(pen + ".new", JSON.stringify({
  id, outside: Number(changes), every: Number(every),
  steps: steps.map((s, i) => ({ phase: s.type, x: s.x, y: s.y, pressure: .5, altitude: 1.1, azimuth: .8, wait: i + 1 < steps.length ? steps[i + 1].t - s.t : 30 })),
}));
renameSync(pen + ".new", pen);
const began = Date.now();
while (!(existsSync(pen + ".done") && readFileSync(pen + ".done", "utf8").startsWith(String(id)))) {
  if (Date.now() - began > 300_000) throw new Error("the pencil did not finish: did the app end?");
  await sleep(100);
}
const played = (Date.now() - began) / 1000;
// The last strokes go in when the pencil rests, and are saved a moment later.
await sleep(6000);

const saved = readFileSync(note, "utf8"), shapes = JSON.parse(saved).pageLayout.overlay.overlaySnapshot.shapes;
const ids = new Set(shapes.map(s => s.id));
const places = new Set(shapes.map(s => JSON.stringify([Math.round(s.x * 100), Math.round(s.y * 100), s.props.points])));
const outside = new Set([...saved.matchAll(/外の変更(\d+)/g)].map(m => m[1]));
const result = { played, planned: 300, kept: shapes.length, unique: ids.size, sameShape: shapes.length - places.size,
  changes: Number(changes), changesKept: outside.size };
console.log(JSON.stringify(result));
const ok = result.kept === 300 && result.unique === 300 && result.sameShape === 0 && result.changesKept === result.changes;
if (ok) rmSync(work, { recursive: true, force: true });
else {
  // What the page received, with the times the note was opened again and its page replaced.
  if (existsSync(pen + ".trace")) copyFileSync(pen + ".trace", join(work, "trace.json"));
  console.error("strokes or changes from outside were lost or doubled. trace:", join(work, "trace.json"));
  process.exit(1);
}
