import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  cleanReleaseScratch,
  formatReport,
  MIN_ARCHIVE_GENERATIONS_TO_KEEP,
  parseArgs,
  resolveVersionScratchCandidates,
} from "./clean-release-scratch.mjs";

const SCRIPT_PATH = fileURLToPath(new URL("./clean-release-scratch.mjs", import.meta.url));

function makeTempWorkspace() {
  return mkdtempSync(path.join(tmpdir(), "sigma-clean-scratch-test-"));
}

function writeFile(root, relPath, content = "x".repeat(128)) {
  const abs = path.join(root, relPath);
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, content);
  return abs;
}

const NEVER_IN_USE = {
  available: true,
  error: null,
  checkPath: () => ({ inUse: false, reason: null, pids: [], detail: null }),
};

const EMPTY_TRACKED = { available: true, files: new Set(), ancestorDirs: new Set() };

test("parseArgs validates required values and enforces minimum keepGenerations >= 2", () => {
  const parsed = parseArgs(["--version", "0.2026.1238", "--dry-run", "--scope", "pc", "--dir", "tmp/rel1238"]);
  assert.equal(parsed.version, "0.2026.1238");
  assert.equal(parsed.dryRun, true);
  assert.equal(parsed.scope, "pc");
  assert.deepEqual(parsed.dirs, ["tmp/rel1238"]);
  assert.equal(parsed.keepGenerations, MIN_ARCHIVE_GENERATIONS_TO_KEEP);

  assert.throws(() => parseArgs(["--keep-generations", "1"]), /keep-generations/u);
  assert.throws(() => parseArgs(["--scope", "invalid"]), /--scope/u);
  assert.throws(() => parseArgs(["--unknown-flag"]), /Unknown option/u);
});

test("resolveVersionScratchCandidates covers PC and iPad per-run conventions and rejects traversal", () => {
  const pc = resolveVersionScratchCandidates("v0.2026.1238", "pc");
  assert.ok(pc.includes("tmp/release-build-0.2026.1238"));
  assert.ok(pc.includes("tmp/rel1238"));

  const ipad = resolveVersionScratchCandidates("18", "ipad");
  assert.ok(ipad.includes("tmp/ipad-build-18"));
  assert.ok(ipad.includes("tmp/ipad/r18"));

  assert.throws(() => resolveVersionScratchCandidates("../escape"), /Invalid --version/u);
});

test("refuses broad clean when no explicit target is provided", () => {
  const root = makeTempWorkspace();
  try {
    assert.throws(
      () => cleanReleaseScratch({ root }, { tracked: EMPTY_TRACKED, inUseChecker: NEVER_IN_USE }),
      /broad clean is disallowed/u,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("dry-run reports sizes and targets without deleting anything", () => {
  const root = makeTempWorkspace();
  try {
    writeFile(root, "tmp/release-build-0.2026.1238/prev/app/Sigma Studio.app/Contents/MacOS/app", "a".repeat(2048));
    writeFile(root, "tmp/release-build-0.2026.1238/results.md", "# verification report");
    writeFile(root, "apps/desktop/.next/cache/chunk.js", "b".repeat(1024));

    const report = cleanReleaseScratch(
      { root, version: "0.2026.1238", dryRun: true },
      { tracked: EMPTY_TRACKED, inUseChecker: NEVER_IN_USE, getDiskFreeBytes: () => 50_000_000_000 },
    );

    assert.equal(report.mode, "dry-run");
    assert.ok(report.deleted.some((d) => d.relativePath.endsWith("Sigma Studio.app")));
    assert.ok(report.deleted.some((d) => d.relativePath === "apps/desktop/.next"));
    assert.ok(report.protected.some((p) => p.relativePath.endsWith("results.md")));
    assert.ok(existsSync(path.join(root, "tmp/release-build-0.2026.1238/prev/app/Sigma Studio.app")));
    assert.ok(existsSync(path.join(root, "apps/desktop/.next")));

    const formatted = formatReport(report);
    assert.match(formatted, /Disk free before:/u);
    assert.match(formatted, /Disk free after :/u);
    assert.match(formatted, /Would delete/u);
    assert.match(formatted, /Protected/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("deletes regenerable PC & iPad scratch while protecting reports, screenshots, archives, dSYMs, and unknown files", () => {
  const root = makeTempWorkspace();
  try {
    // Regenerable PC scratch & build caches
    writeFile(root, "tmp/rel1238/prev/app/Sigma Studio.app/Contents/MacOS/Sigma Studio", "x".repeat(4096));
    // Internal symlink inside .app bundle (like macOS Frameworks/Versions/Current -> A)
    mkdirSync(path.join(root, "tmp/rel1238/prev/app/Sigma Studio.app/Contents/Frameworks/F.framework/Versions/A"), { recursive: true });
    symlinkSync(
      "A",
      path.join(root, "tmp/rel1238/prev/app/Sigma Studio.app/Contents/Frameworks/F.framework/Versions/Current"),
    );
    writeFile(root, "tmp/rel1238/profiles/a-prev/Preferences", "{}");
    writeFile(root, "tmp/rel1238/cli/sigma.cjs", "console.log(1)");
    writeFile(root, "tmp/rel1238/next-build.log", "ok");
    writeFile(root, "apps/desktop/.next/BUILD_ID", "123");
    writeFile(root, "apps/desktop/dist-electron-build/main.cjs", "bundle");
    writeFile(root, "apps/desktop/release/mac-arm64/Sigma Studio.app/Contents/Info.plist", "<plist/>");
    writeFile(root, "apps/ipad/DerivedData/Build/Products/app.bin", "bin");

    // Protected artifacts inside the exact same directories
    writeFile(root, "tmp/rel1238/results.md", "# pass");
    writeFile(root, "tmp/rel1238/shots/check.png", "png");
    writeFile(root, "tmp/rel1238/prev/Sigma-Studio-0.2026.1219-arm64.zip", "zip");
    writeFile(root, "tmp/rel1238/Sigma.dSYM/Contents/Info.plist", "dsym");
    writeFile(root, "tmp/rel1238/custom-note.txt", "keep unknown");
    writeFile(root, "apps/desktop/release/Sigma-Studio-0.2026.1238-arm64.dmg", "dmg");
    writeFile(root, "apps/desktop/release/latest-mac.yml", "version: 0.2026.1238");

    let calls = 0;
    const report = cleanReleaseScratch(
      { root, version: "0.2026.1238", dirs: ["apps/desktop/release"] },
      {
        tracked: EMPTY_TRACKED,
        inUseChecker: NEVER_IN_USE,
        getDiskFreeBytes: () => (calls++ === 0 ? 10_000_000_000 : 10_005_000_000),
      },
    );

    assert.equal(report.mode, "execute");
    assert.equal(report.reclaimedBytes, 5_000_000);

    // Regenerable outputs removed
    assert.equal(existsSync(path.join(root, "tmp/rel1238/prev/app")), false);
    assert.equal(existsSync(path.join(root, "tmp/rel1238/profiles")), false);
    assert.equal(existsSync(path.join(root, "tmp/rel1238/cli")), false);
    assert.equal(existsSync(path.join(root, "tmp/rel1238/next-build.log")), false);
    assert.equal(existsSync(path.join(root, "apps/desktop/.next")), false);
    assert.equal(existsSync(path.join(root, "apps/desktop/dist-electron-build")), false);
    assert.equal(existsSync(path.join(root, "apps/desktop/release/mac-arm64")), false);
    assert.equal(existsSync(path.join(root, "apps/ipad/DerivedData")), false);

    // Protected & unknown files preserved
    assert.equal(existsSync(path.join(root, "tmp/rel1238/results.md")), true);
    assert.equal(existsSync(path.join(root, "tmp/rel1238/shots/check.png")), true);
    assert.equal(existsSync(path.join(root, "tmp/rel1238/prev/Sigma-Studio-0.2026.1219-arm64.zip")), true);
    assert.equal(existsSync(path.join(root, "tmp/rel1238/Sigma.dSYM/Contents/Info.plist")), true);
    assert.equal(existsSync(path.join(root, "tmp/rel1238/custom-note.txt")), true);
    assert.equal(existsSync(path.join(root, "apps/desktop/release/Sigma-Studio-0.2026.1238-arm64.dmg")), true);
    assert.equal(existsSync(path.join(root, "apps/desktop/release/latest-mac.yml")), true);

    assert.ok(report.held.some((h) => h.relativePath === "tmp/rel1238/custom-note.txt" && h.reason === "unknown-ownership"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("never follows symlinks, never deletes outside root, and never touches shared caches", () => {
  const root = makeTempWorkspace();
  const external = makeTempWorkspace();
  try {
    writeFile(external, "important.txt", "do not delete");
    writeFile(root, "node_modules/pkg/index.js", "shared");
    mkdirSync(path.join(root, "tmp/rel100"), { recursive: true });
    symlinkSync(external, path.join(root, "tmp/rel100/ext-link"));
    // Atomic build dir containing an external symlink must be held without touching external
    mkdirSync(path.join(root, "tmp/rel100/DerivedData"), { recursive: true });
    symlinkSync(external, path.join(root, "tmp/rel100/DerivedData/escape"));

    const report = cleanReleaseScratch(
      {
        root,
        dirs: [
          external,
          path.join(root, "tmp/rel100/ext-link"),
          "tmp/rel100",
          "node_modules",
        ],
      },
      { tracked: EMPTY_TRACKED, inUseChecker: NEVER_IN_USE },
    );

    assert.equal(existsSync(path.join(external, "important.txt")), true);
    assert.equal(existsSync(path.join(root, "node_modules/pkg/index.js")), true);
    assert.ok(report.held.some((h) => h.reason === "outside-root"));
    assert.ok(report.held.some((h) => h.reason === "symlink"));
    assert.ok(report.held.some((h) => h.reason === "external-symlink"));
    assert.ok(report.held.some((h) => h.reason === "shared-cache-or-forbidden"));
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(external, { recursive: true, force: true });
  }
});

test("protects Git-tracked files and .release-keep markers even inside scratch directories", () => {
  const root = makeTempWorkspace();
  try {
    execFileSync("git", ["init", "-q"], { cwd: root });
    writeFile(root, "tmp/release-build-1/tracked.log", "tracked");
    writeFile(root, "tmp/release-build-1/untracked.log", "untracked");
    writeFile(root, "tmp/release-build-1/profiles/.release-keep", "");
    writeFile(root, "tmp/release-build-1/profiles/session.db", "keep me");
    execFileSync("git", ["add", "-f", "tmp/release-build-1/tracked.log"], { cwd: root });

    const report = cleanReleaseScratch(
      { root, version: "1" },
      { inUseChecker: NEVER_IN_USE },
    );

    assert.equal(existsSync(path.join(root, "tmp/release-build-1/tracked.log")), true);
    assert.equal(existsSync(path.join(root, "tmp/release-build-1/profiles/session.db")), true);
    assert.equal(existsSync(path.join(root, "tmp/release-build-1/untracked.log")), false);
    assert.ok(report.protected.some((p) => p.relativePath === "tmp/release-build-1/tracked.log" && p.reason === "git-tracked"));
    assert.ok(report.protected.some((p) => p.relativePath === "tmp/release-build-1/profiles" && p.reason === "rollback-protected"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("holds in-use directories and fails closed when lsof check is unavailable", () => {
  const root = makeTempWorkspace();
  try {
    writeFile(root, "apps/desktop/.next/chunk.js", "busy");
    writeFile(root, "apps/desktop/out/index.html", "idle");

    const partialInUse = {
      available: true,
      error: null,
      checkPath: (abs) =>
        abs.endsWith(".next")
          ? { inUse: true, reason: "in-use-by-process", pids: [99999], detail: "99999:next-dev" }
          : { inUse: false, reason: null, pids: [], detail: null },
    };

    const report = cleanReleaseScratch(
      { root, buildCaches: true, scope: "pc" },
      { tracked: EMPTY_TRACKED, inUseChecker: partialInUse },
    );

    assert.equal(existsSync(path.join(root, "apps/desktop/.next/chunk.js")), true);
    assert.equal(existsSync(path.join(root, "apps/desktop/out")), false);
    assert.ok(report.held.some((h) => h.relativePath === "apps/desktop/.next" && h.reason === "in-use-by-process"));

    // Fail closed when checker reports unavailable
    writeFile(root, "apps/desktop/out/index.html", "recreated");
    const unavailable = {
      available: false,
      error: "lsof failed",
      checkPath: () => ({ inUse: true, reason: "in-use-check-unavailable", pids: [], detail: "lsof failed" }),
    };
    const closedReport = cleanReleaseScratch(
      { root, buildCaches: true, scope: "pc" },
      { tracked: EMPTY_TRACKED, inUseChecker: unavailable },
    );
    assert.equal(existsSync(path.join(root, "apps/desktop/out/index.html")), true);
    assert.equal(closedReport.deleted.length, 0);
    assert.ok(closedReport.held.some((h) => h.reason === "in-use-check-unavailable"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("archive generations are protected by default and opt-in pruning always retains newest N>=2 generations", () => {
  const root = makeTempWorkspace();
  try {
    const builds = [
      { stamp: "1223-0800", build: "15", mtime: 1_700_000_100 },
      { stamp: "1224-1200", build: "16", mtime: 1_700_000_200 },
      { stamp: "1225-0600", build: "17", mtime: 1_700_000_300 },
      { stamp: "1225-1200", build: "18", mtime: 1_700_000_400 },
    ];
    for (const item of builds) {
      const plist = `<plist><dict><key>CFBundleShortVersionString</key><string>1.0</string><key>CFBundleVersion</key><string>${item.build}</string></dict></plist>`;
      const archDir = path.join(root, `tmp/ipad/launch-3/sigma-note-${item.stamp}.xcarchive`);
      const expDir = path.join(root, `tmp/ipad/launch-3/export-${item.stamp}`);
      writeFile(root, `tmp/ipad/launch-3/sigma-note-${item.stamp}.xcarchive/Info.plist`, plist);
      writeFile(root, `tmp/ipad/launch-3/export-${item.stamp}/SigmaNotebook.ipa`, "ipa");
      utimesSync(archDir, item.mtime, item.mtime);
      utimesSync(expDir, item.mtime, item.mtime);
    }

    // Add an older epoch-stamped export whose timestamp doesn't match any archive stamp
    const oldExpDir = path.join(root, "tmp/ipad/launch-3/export-1797945055");
    writeFile(
      root,
      "tmp/ipad/launch-3/export-1797945055/DistributionSummary.plist",
      "<plist><dict><key>buildNumber</key><string>6</string><key>versionNumber</key><string>1.0</string></dict></plist>",
    );
    writeFile(root, "tmp/ipad/launch-3/export-1797945055/SigmaNotebook.ipa", "ipa");
    utimesSync(oldExpDir, 1_700_000_050, 1_700_000_050);

    // Default mode: all 5 generations protected, none deleted, ranked newest first (18, 17, 16, 15, 6)
    const defaultReport = cleanReleaseScratch(
      { root, dirs: ["tmp/ipad/launch-3"] },
      { tracked: EMPTY_TRACKED, inUseChecker: NEVER_IN_USE },
    );
    assert.equal(defaultReport.deleted.length, 0);
    assert.equal(defaultReport.archiveGenerations.length, 5);
    assert.deepEqual(
      defaultReport.archiveGenerations.map((g) => g.generation),
      ["1.0 (18)", "1.0 (17)", "1.0 (16)", "1.0 (15)", "1.0 (6)"],
    );
    assert.equal(existsSync(path.join(root, "tmp/ipad/launch-3/sigma-note-1223-0800.xcarchive")), true);

    // Opt-in prune with keepGenerations=2: keeps 18 & 17, removes 16, 15, and old epoch export 6
    const prunedReport = cleanReleaseScratch(
      { root, dirs: ["tmp/ipad/launch-3"], pruneOldArchives: true, keepGenerations: 2 },
      { tracked: EMPTY_TRACKED, inUseChecker: NEVER_IN_USE },
    );
    assert.equal(existsSync(path.join(root, "tmp/ipad/launch-3/sigma-note-1225-1200.xcarchive")), true);
    assert.equal(existsSync(path.join(root, "tmp/ipad/launch-3/export-1225-1200")), true);
    assert.equal(existsSync(path.join(root, "tmp/ipad/launch-3/sigma-note-1225-0600.xcarchive")), true);
    assert.equal(existsSync(path.join(root, "tmp/ipad/launch-3/export-1225-0600")), true);
    assert.equal(existsSync(path.join(root, "tmp/ipad/launch-3/sigma-note-1224-1200.xcarchive")), false);
    assert.equal(existsSync(path.join(root, "tmp/ipad/launch-3/export-1224-1200")), false);
    assert.equal(existsSync(path.join(root, "tmp/ipad/launch-3/sigma-note-1223-0800.xcarchive")), false);
    assert.equal(existsSync(path.join(root, "tmp/ipad/launch-3/export-1223-0800")), false);
    assert.equal(existsSync(oldExpDir), false);
    assert.equal(prunedReport.deleted.length, 5);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("CLI --dry-run --json exits 0 and emits valid structured report", () => {
  const root = makeTempWorkspace();
  try {
    writeFile(root, "tmp/release-build-999/scratch/artifact.bin", "1234");
    const run = spawnSync(
      process.execPath,
      [SCRIPT_PATH, "--root", root, "--version", "999", "--dry-run", "--json"],
      { encoding: "utf8" },
    );
    assert.equal(run.status, 0, run.stderr);
    const parsed = JSON.parse(run.stdout);
    assert.equal(parsed.mode, "dry-run");
    assert.ok(parsed.diskBeforeBytes === null || parsed.diskBeforeBytes >= 0);
    if (process.platform === "darwin" || process.platform === "linux") {
      assert.equal(parsed.held.filter((h) => h.reason === "in-use-check-unavailable").length, 0);
      assert.equal(parsed.deleted.length, 1);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
