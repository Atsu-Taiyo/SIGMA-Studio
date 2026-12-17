// Opt-in pstack proof for the static SIGMA editor with local browser storage. Not a release gate.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify, stripVTControlCharacters } from "node:util";
import { checkStaticExport, startStaticExportServer } from "../apps/desktop/scripts/static-export-server.mjs";
import { checkOwnTarget, makeOwnFolder, writeOwnFile } from "../.agents/skills/verify-sigma-studio/scripts/own-files.mjs";

const script = fileURLToPath(import.meta.url);
const root = path.dirname(path.dirname(script));
const app = path.join(root, "apps/desktop");
const driver = path.join(root, ".agents/skills/verify-sigma-studio/scripts/sigma-verify.mjs");
const editor = ".page-flow .ProseMirror";
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const runFile = promisify(execFile);

// Called by "sv run" in the driver's process. Observe the browser's committed record, not
// the editor model. Read the library and the document within the same read-only transaction.
export default async function observe({ page, args, expect }) {
  if (args.phase === "reloaded") await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByRole("tab", { name: args.title, exact: true, selected: true }).waitFor({ state: "visible" });
  const readBack = () => page.evaluate(async (title) => {
    const read = (request) => new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const open = indexedDB.open("sigma-studio");
    open.onupgradeneeded = () => open.transaction.abort(); // never create a missing database
    const db = await read(open);
    try {
      const tx = db.transaction(["library", "documents"], "readonly");
      const library = await read(tx.objectStore("library").get("library"));
      const matches = library.files.filter((file) => !file.deletedAt && file.title === title);
      if (matches.length !== 1) throw new Error("Expected one active saved file, got " + matches.length);
      const { fileId, docId, revision } = matches[0];
      const stored = await read(tx.objectStore("documents").get(fileId));
      const { document } = stored;
      return {
        fileId, docId, revision, documentFileId: stored.fileId, documentId: document.docId,
        title: document.metadata.title, blocks: document.content.map((block) => ({
          type: block.type, text: block.children.map((child) => child.type === "text" ? child.text : null),
        })),
        navigation: performance.getEntriesByType("navigation")[0].type, browser: navigator.userAgent,
      };
    } finally { db.close(); }
  }, args.title);
  // A pending body edit can still show the preceding title save's status. Wait for the
  // actual commit, before reloading, and retain observations rather than hiding that gap.
  if (args.phase === "reloaded") return readBack();
  const observations = [];
  let saved;
  await expect.poll(async () => {
    saved = await readBack();
    const text = saved.blocks.flatMap((block) => block.text).join("");
    observations.push({ revision: saved.revision, text });
    return text;
  }, { timeout: 10000, message: "body was not committed to IndexedDB" }).toBe(args.body);
  return { ...saved, observations };
}

export function verifyStage({ saved, ui }, expected, previous) {
  assert.equal(saved.navigation, previous ? "reload" : "navigate");
  assert.ok(saved.fileId && saved.docId && Number.isSafeInteger(saved.revision) && saved.revision >= 0, "missing saved identity");
  assert.equal(saved.documentFileId, saved.fileId);
  assert.equal(saved.documentId, saved.docId);
  assert.equal(saved.title, expected.title);
  assert.equal(saved.blocks.length, 1);
  const [block] = saved.blocks;
  assert.ok(block.type === "paragraph" && block.text.every((part) => typeof part === "string"));
  assert.equal(block.text.join(""), expected.body, "saved body differs");
  if (previous) {
    for (const field of ["fileId", "docId", "revision"]) assert.equal(saved[field], previous.saved[field], field + " changed on reload");
  }
  assert.equal(ui.count, 1);
  assert.equal(ui.visible, true);
  assert.deepEqual(ui.texts.map((text) => text.trim()), [expected.body], "visible body differs");
}

// This must be a content mismatch on the live editor. A dead driver, missing locator,
// process timeout, or even the wrong received value is not a passing negative control.
export function expectedMismatch(error, { title, body }) {
  const lines = stripVTControlCharacters(error.stderr ?? "").split(/\r?\n/);
  return error.code === 1 && lines.some((s) => s.startsWith("Locator:") && s.includes(editor)) &&
    lines.includes("Expected substring: " + JSON.stringify(title)) &&
    lines.some((s) => s.startsWith("Received string:") && s.slice("Received string:".length).trim() === JSON.stringify(body));
}

async function main() {
  const id = "pstack-" + randomUUID();
  const folder = path.join(root, "tmp/verify", id, "evidence");
  const expected = { title: "題名だけ-" + id.slice(-8), body: "本文だけ" };
  const report = {
    status: "failed", id, expected, surface: "local-chromium", features: ["create-direct", "save-auto", "reload-browser"],
    notTested: ["Electron restart", "shared Web/Worker sync", "PDF", "layout, flicker and bulk performance"],
    node: process.version, platform: process.platform + "/" + process.arch, steps: [], stages: {}, artifacts: {},
  };
  const env = { ...process.env };
  for (const key of ["SIGMA_AGENT_TOKEN", "SIGMA_VERIFY_COLLABORATION_URL", "SIGMA_VERIFY_SUPABASE_URL", "SIGMA_VERIFY_SUPABASE_ANON_KEY"]) delete env[key];
  const sv = async (...args) => {
    report.steps.push(args.join(" "));
    const { stdout } = await runFile(process.execPath, [driver, ...args, "--run", id], { cwd: root, env });
    return stdout.trim();
  };
  const record = async (phase) => {
    const saved = JSON.parse(await sv("run", script, "--arg", "phase=" + phase, "--arg", "title=" + expected.title, "--arg", "body=" + expected.body)).result;
    await sv("assert", "--role", "tab", "--name", expected.title, "--exact", "--visible", "--attr", "aria-selected=true");
    await sv("assert", "--selector", editor, "--nth", "0", "--text", expected.body);
    const ui = JSON.parse(await sv("read", "--selector", editor));
    report.stages[phase] = { saved, ui };
    await sv("snapshot", "--out", phase + ".aria.yml");
    await sv("screenshot", "--out", phase + ".png");
    verifyStage(report.stages[phase], expected, phase === "reloaded" ? report.stages.saved : null);
  };
  makeOwnFolder(folder);
  console.log("Evidence: " + path.relative(root, folder));
  try {
    const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
    report.checkout = { head: git("rev-parse", "HEAD"), dirty: Boolean(git("status", "--porcelain")) };
    const out = path.join(app, "out");
    const hint = "pnpm --filter @sigma-studio/desktop run electron:prepare";
    const problem = checkStaticExport(out, hint);
    if (problem) throw new Error(problem);
    const entry = path.join(out, "index.html");
    report.entrySha256 = digest(readFileSync(entry));
    const built = statSync(entry).mtimeMs;
    const source = path.join(app, "src");
    for (const file of readdirSync(source, { recursive: true, withFileTypes: true })) {
      if (file.isFile() && statSync(path.join(file.parentPath, file.name)).mtimeMs > built) throw new Error("Stale static export. Run " + hint);
    }
    const { server, baseURL } = await startStaticExportServer(out);
    try {
      await sv("launch", "--surface", "web", "--dev-url", baseURL);
      report.before = await sv("doctor");
      await sv("click", "--role", "button", "--name", "新規教材", "--exact");
      await sv("click", "--role", "button", "--name", "閉じる", "--within", 'role=dialog[name="教材を作成しました"]');
      await sv("fill", "--role", "textbox", "--name", "教材タイトル", "--value", expected.title);
      await sv("press", "--key", "Enter", "--role", "textbox", "--name", "教材タイトル");
      await sv("click", "--selector", editor, "--nth", "0");
      await sv("type", "--text", expected.body);
      await sv("wait", "--text", "ローカルに自動保存済み");
      await record("saved");
      await record("reloaded");
      await assert.rejects(sv("assert", "--selector", editor, "--nth", "0", "--text", expected.title, "--timeout", "1200"), (err) => {
        report.negativeControl = stripVTControlCharacters(err.stderr ?? "").trim();
        return expectedMismatch(err, expected);
      }, "title-only text must not pass inside the editor");
      await sv("assert", "--selector", editor, "--nth", "0", "--text", expected.body);
      report.after = await sv("doctor");
    } finally {
      try {
        report.cleanup = JSON.parse(await sv("stop"));
        const run = JSON.parse(await sv("runs")).find((row) => row.run === id);
        assert.ok(report.cleanup.profileRemoved && !report.cleanup.leftRunning && run?.status === "stopped" && !run.driverAlive &&
          !existsSync(path.join(folder, "../profile")), "incomplete cleanup");
      } finally { server.close(); }
    }
    for (const name of ["saved.aria.yml", "saved.png", "reloaded.aria.yml", "reloaded.png", "commands.log"]) {
      const bytes = readFileSync(checkOwnTarget(path.join(folder, name)));
      assert.ok(bytes.length, "empty artifact: " + name);
      report.artifacts[name] = { bytes: bytes.length, sha256: digest(bytes) };
    }
    report.status = "passed";
  } catch (error) {
    report.error = error.message;
    throw error;
  } finally {
    writeOwnFile(path.join(folder, "proof.json"), JSON.stringify(report, null, 2) + "\n", { exclusive: true });
  }
  console.log("PASS: local Chromium save → IndexedDB → reload, scoped negative control and cleanup.");
}

if (import.meta.main) await main();
