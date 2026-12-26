#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmdirSync,
  rmSync,
  statfsSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const MIN_ARCHIVE_GENERATIONS_TO_KEEP = 2;

export const PC_BUILD_CACHE_PATHS = [
  "apps/desktop/.next",
  "apps/desktop/out",
  "apps/desktop/dist-electron",
  "apps/desktop/dist-electron-build",
  "apps/desktop/release/mac",
  "apps/desktop/release/mac-arm64",
  "apps/desktop/release/mac-universal",
  "apps/desktop/release/win-unpacked",
  "apps/desktop/release/linux-unpacked",
];

export const IPAD_BUILD_CACHE_PATHS = [
  "apps/ipad/DerivedData",
  "apps/ipad/build",
  "apps/ipad/Web",
];

const SHARED_CACHE_FORBIDDEN_SUBPATHS = [
  /(?:^|\/)\.git(?:\/|$)/u,
  /(?:^|\/)node_modules(?:\/|$)/u,
  /(?:^|\/)pnpm\/store(?:\/|$)/u,
  /(?:^|\/)Library\/pnpm(?:\/|$)/u,
  /(?:^|\/)Library\/Caches(?:\/|$)/u,
  /(?:^|\/)ModuleCache\.noindex(?:\/|$)/u,
];

const PROTECT_MARKERS = new Set([".release-keep", ".keep", ".preserve"]);

const EVIDENCE_EXTENSIONS = new Set([
  ".md",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".svg",
  ".pdf",
  ".mp4",
  ".mov",
]);

const SIGNING_EXTENSIONS = new Set([".p12", ".mobileprovision", ".cer", ".asc", ".key", ".pem"]);
const DISTRIBUTABLE_EXTENSIONS = new Set([".dmg", ".pkg", ".ipa", ".appx", ".msix", ".exe", ".msi", ".blockmap"]);
const TOOLING_EXTENSIONS = new Set([".op", ".bundle", ".patch"]);
const TEMP_LOG_EXTENSIONS = new Set([".log", ".out", ".xctestrun", ".tsbuildinfo"]);
const TEMP_MARKER_FILES = new Set(["archive-name", "export-name", "sim-id", "verified-path"]);
const ATOMIC_BUILD_DIR_NAMES = new Set([
  ".next",
  "dist-electron",
  "dist-electron-build",
  "DerivedData",
  "mac",
  "mac-arm64",
  "mac-universal",
  "win-unpacked",
  "linux-unpacked",
]);
const SCRATCH_ATOMIC_SUBDIR_NAMES = new Set([
  "profiles",
  "cli",
  "cliwork",
  "scratch",
  "unpacked",
  "staging",
]);
const SCRATCH_CONTAINER_DIR_NAMES = new Set(["prev", "new", "app", "out", "build", "dist", "next", "pc"]);
const PROTECTED_DIR_NAMES = new Set(["shots", "evidence", "reports", "private"]);

function toPosix(p) {
  return p.split(path.sep).join("/");
}

export function formatBytes(bytes) {
  const sign = bytes < 0 ? "-" : "";
  const abs = Math.abs(bytes);
  if (abs >= 1024 ** 3) return `${sign}${(abs / 1024 ** 3).toFixed(2)} GB`;
  if (abs >= 1024 ** 2) return `${sign}${(abs / 1024 ** 2).toFixed(1)} MB`;
  if (abs >= 1024) return `${sign}${(abs / 1024).toFixed(1)} KB`;
  return `${sign}${abs} B`;
}

export function isPathInside(parentRealpath, candidatePath) {
  const rel = path.relative(parentRealpath, candidatePath);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

export function isSharedCacheOrForbiddenPath(absPath) {
  const normalized = toPosix(absPath);
  return SHARED_CACHE_FORBIDDEN_SUBPATHS.some((pattern) => pattern.test(normalized));
}

export function normalizeVersion(rawVersion) {
  const value = String(rawVersion ?? "").trim();
  if (!value) throw new Error("--version must not be empty");
  if (/[/\\\0]|\.\./u.test(value)) {
    throw new Error(`Invalid --version value: ${value}`);
  }
  const withoutV = value.replace(/^v(?=\d)/iu, "");
  const parts = withoutV.split(".");
  const tail = parts.at(-1);
  const shortNum = tail && /^\d+$/u.test(tail) ? tail : null;
  return { raw: value, full: withoutV, vFull: `v${withoutV}`, shortNum };
}

export function resolveVersionScratchCandidates(rawVersion, scope = "all") {
  const { raw, full, vFull, shortNum } = normalizeVersion(rawVersion);
  const candidates = new Set();

  if (scope === "all" || scope === "pc") {
    candidates.add(`tmp/release-build-${full}`);
    candidates.add(`tmp/release-build-${vFull}`);
    candidates.add(`tmp/release-${full}`);
    candidates.add(`tmp/release-${vFull}`);
    if (shortNum) {
      candidates.add(`tmp/rel${shortNum}`);
      candidates.add(`tmp/release-build-${shortNum}`);
    }
  }
  if (scope === "all" || scope === "ipad") {
    candidates.add(`tmp/ipad-build-${full}`);
    candidates.add(`tmp/ipad-build-${vFull}`);
    candidates.add(`tmp/ipad/build-${full}`);
    if (raw !== full && raw !== vFull) {
      candidates.add(`tmp/ipad-build-${raw}`);
    }
    if (shortNum) {
      candidates.add(`tmp/ipad-build-${shortNum}`);
      candidates.add(`tmp/ipad/r${shortNum}`);
    }
  }
  return [...candidates];
}

export function resolveBuildCachePaths(scope = "all") {
  if (scope === "pc") return [...PC_BUILD_CACHE_PATHS];
  if (scope === "ipad") return [...IPAD_BUILD_CACHE_PATHS];
  return [...PC_BUILD_CACHE_PATHS, ...IPAD_BUILD_CACHE_PATHS];
}

export function parseArgs(argv) {
  const options = {
    root: DEFAULT_REPO_ROOT,
    version: null,
    dirs: [],
    buildCaches: false,
    scope: "all",
    dryRun: false,
    json: false,
    pruneOldArchives: false,
    keepGenerations: MIN_ARCHIVE_GENERATIONS_TO_KEEP,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      options.help = true;
    } else if (arg === "--dry-run") {
      options.dryRun = true;
    } else if (arg === "--json") {
      options.json = true;
    } else if (arg === "--build-caches") {
      options.buildCaches = true;
    } else if (arg === "--prune-old-archives") {
      options.pruneOldArchives = true;
    } else if (arg === "--root") {
      const value = argv[++i];
      if (!value) throw new Error("--root requires a path");
      options.root = path.resolve(value);
    } else if (arg === "--version") {
      const value = argv[++i];
      if (!value) throw new Error("--version requires a version string");
      options.version = value;
    } else if (arg === "--dir") {
      const value = argv[++i];
      if (!value) throw new Error("--dir requires a path");
      options.dirs.push(value);
    } else if (arg === "--scope") {
      const value = argv[++i];
      if (!["pc", "ipad", "all"].includes(value)) {
        throw new Error(`--scope must be pc, ipad, or all (got: ${value ?? ""})`);
      }
      options.scope = value;
    } else if (arg === "--keep-generations") {
      const value = argv[++i];
      const parsed = Number(value);
      if (!Number.isInteger(parsed) || parsed < MIN_ARCHIVE_GENERATIONS_TO_KEEP) {
        throw new Error(
          `--keep-generations must be an integer >= ${MIN_ARCHIVE_GENERATIONS_TO_KEEP} (latest + rollback protection)`,
        );
      }
      options.keepGenerations = parsed;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  return options;
}

export function getDiskFreeBytes(targetPath) {
  try {
    const stats = statfsSync(targetPath);
    return Number(stats.bavail) * Number(stats.bsize);
  } catch {
    return null;
  }
}

export function collectGitTrackedPaths(rootRealpath) {
  const hasGitMarker = existsSync(path.join(rootRealpath, ".git"));
  const result = spawnSync("git", ["ls-files", "-z"], {
    cwd: rootRealpath,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) {
    if (hasGitMarker) {
      const detail = result.error?.message || (result.stderr || "").trim() || `exit=${result.status}`;
      throw new Error(`git ls-files failed inside git repository (${detail}); aborting to protect tracked files`);
    }
    return { available: false, files: new Set(), ancestorDirs: new Set() };
  }
  const files = new Set();
  const ancestorDirs = new Set();
  for (const rel of result.stdout.split("\0")) {
    if (!rel) continue;
    const normalized = rel.replaceAll("\\", "/");
    files.add(normalized);
    let dir = path.posix.dirname(normalized);
    while (dir && dir !== "." && dir !== "/") {
      ancestorDirs.add(dir);
      dir = path.posix.dirname(dir);
    }
  }
  return { available: true, files, ancestorDirs };
}

/**
 * Snapshot all open file paths and process command lines once so in-use checks
 * are recursive across subdirectories and fail closed when inspection errors.
 */
export function createSystemInUseChecker({ excludePids = [process.pid, process.ppid] } = {}) {
  const excluded = new Set(excludePids.filter((pid) => Number.isInteger(pid) && pid > 0));
  const lsofResult = spawnSync("lsof", ["-n", "-P", "-l", "-F", "pcn"], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: 30_000,
  });

  // lsof exits 0 on matches, 1 when no files matched (rare), and >1 / error on failure.
  if (lsofResult.error || (lsofResult.status !== 0 && lsofResult.status !== 1)) {
    const detail = lsofResult.error?.message || `exit=${lsofResult.status}`;
    return {
      available: false,
      error: `lsof failed (${detail})`,
      checkPath: () => ({ inUse: true, reason: "in-use-check-unavailable", pids: [], detail }),
    };
  }

  const openEntries = [];
  let currentPid = null;
  let currentCommand = "";
  for (const line of lsofResult.stdout.split("\n")) {
    if (!line) continue;
    const tag = line[0];
    const value = line.slice(1);
    if (tag === "p") {
      currentPid = Number(value);
      currentCommand = "";
    } else if (tag === "c") {
      currentCommand = value;
    } else if (tag === "n" && value.startsWith("/") && currentPid && !excluded.has(currentPid)) {
      openEntries.push({ pid: currentPid, command: currentCommand, path: value });
    }
  }

  const psEntries = [];
  const psResult = spawnSync("ps", ["-axo", "pid=,command="], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    timeout: 5_000,
  });
  if (!psResult.error && psResult.status === 0) {
    for (const line of psResult.stdout.split("\n")) {
      const match = line.trim().match(/^(\d+)\s+(.+)$/u);
      if (!match) continue;
      const pid = Number(match[1]);
      if (excluded.has(pid)) continue;
      psEntries.push({ pid, command: match[2] });
    }
  }

  return {
    available: true,
    error: null,
    checkPath(absTargetPath) {
      const normalized = absTargetPath.endsWith(path.sep)
        ? absTargetPath.slice(0, -1)
        : absTargetPath;
      const prefix = normalized + path.sep;
      const matched = new Map();

      for (const entry of openEntries) {
        if (entry.path === normalized || entry.path.startsWith(prefix)) {
          matched.set(entry.pid, entry.command || "open-file");
        }
      }
      for (const proc of psEntries) {
        if (proc.command.includes(normalized)) {
          if (!matched.has(proc.pid)) {
            matched.set(proc.pid, proc.command.slice(0, 80));
          }
        }
      }

      if (matched.size > 0) {
        return {
          inUse: true,
          reason: "in-use-by-process",
          pids: [...matched.keys()],
          detail: [...matched.entries()].map(([pid, cmd]) => `${pid}:${cmd}`).join(", "),
        };
      }
      return { inUse: false, reason: null, pids: [], detail: null };
    },
  };
}

/**
 * Measure total bytes without following symlinks.
 */
export function measurePathBytes(absPath) {
  let stat;
  try {
    stat = lstatSync(absPath);
  } catch {
    return 0;
  }
  if (stat.isSymbolicLink() || stat.isFile()) {
    return stat.size;
  }
  if (!stat.isDirectory()) return 0;

  let total = 0;
  let entries;
  try {
    entries = readdirSync(absPath, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    const child = path.join(absPath, entry.name);
    if (entry.isSymbolicLink()) {
      try {
        total += lstatSync(child).size;
      } catch {
        // ignore unreadable symlink
      }
    } else if (entry.isDirectory()) {
      total += measurePathBytes(child);
    } else {
      try {
        total += lstatSync(child).size;
      } catch {
        // ignore unreadable entry
      }
    }
  }
  return total;
}

/**
 * Check whether an atomic build directory contains any symlink pointing outside
 * itself or any Git-tracked file or rollback marker.
 */
function inspectAtomicDirectorySafety(absDir, rootRealpath, tracked) {
  const queue = [absDir];
  while (queue.length > 0) {
    const current = queue.pop();
    const relCurrent = toPosix(path.relative(rootRealpath, current));
    if (tracked.files.has(relCurrent) || tracked.ancestorDirs.has(relCurrent)) {
      return { safe: false, reason: "git-tracked" };
    }
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      return { safe: false, reason: "unreadable-directory" };
    }
    for (const entry of entries) {
      if (PROTECT_MARKERS.has(entry.name)) {
        return { safe: false, reason: "rollback-protected" };
      }
      const child = path.join(current, entry.name);
      const relChild = toPosix(path.relative(rootRealpath, child));
      if (tracked.files.has(relChild)) {
        return { safe: false, reason: "git-tracked" };
      }
      if (entry.isSymbolicLink()) {
        let linkTarget;
        try {
          linkTarget = readlinkSync(child);
        } catch {
          return { safe: false, reason: "external-symlink" };
        }
        const resolvedLink = path.resolve(current, linkTarget);
        const insideAtomic = isPathInside(absDir, resolvedLink) || resolvedLink === absDir;
        const insideRoot = isPathInside(rootRealpath, resolvedLink);
        // Allow internal bundle symlinks (e.g. macOS .app Frameworks/Versions/Current) and
        // Next.js .next/node_modules/* symlinks pointing inside this worktree; rmSync unlinks
        // symlinks without traversing them. Reject any symlink escaping the worktree.
        if (!insideAtomic && !insideRoot) {
          return { safe: false, reason: "external-symlink" };
        }
      } else if (entry.isDirectory()) {
        queue.push(child);
      }
    }
  }
  return { safe: true, reason: null };
}

function isNextDistDir(absDir) {
  return (
    existsSync(path.join(absDir, "BUILD_ID")) ||
    existsSync(path.join(absDir, "build-manifest.json")) ||
    existsSync(path.join(absDir, "dev", "build-manifest.json")) ||
    existsSync(path.join(absDir, "dev", "turbopack"))
  );
}

function isXcodeDerivedDataDir(absDir, baseName) {
  if (/^DerivedData/u.test(baseName)) return true;
  if (baseName === "xcode") {
    return (
      existsSync(path.join(absDir, "info.plist")) &&
      (existsSync(path.join(absDir, "Build")) || existsSync(path.join(absDir, "ModuleCache.noindex")))
    );
  }
  return false;
}

function isSignedExportDir(absDir, baseName) {
  if (!/^export-/u.test(baseName)) return false;
  try {
    const names = readdirSync(absDir);
    return names.some(
      (n) => n.endsWith(".ipa") || n === "DistributionSummary.plist" || n === "ExportOptions.plist",
    );
  } catch {
    return false;
  }
}

function hasProtectMarker(absDir) {
  try {
    const names = readdirSync(absDir);
    return names.some((n) => PROTECT_MARKERS.has(n));
  } catch {
    return false;
  }
}

function readPlistStringValue(plistPath, key) {
  try {
    const content = readFileSync(plistPath, "utf8");
    const match = content.match(
      new RegExp(`<key>${key}</key>\\s*<string>([^<]+)</string>`, "u"),
    );
    return match ? match[1].trim() : null;
  } catch {
    return null;
  }
}

function extractGenerationInfo(absPath, baseName, stat) {
  const mtimeMs = stat.mtimeMs;
  if (baseName.endsWith(".xcarchive")) {
    const plistPath = path.join(absPath, "Info.plist");
    const shortVer = readPlistStringValue(plistPath, "CFBundleShortVersionString");
    const buildVer = readPlistStringValue(plistPath, "CFBundleVersion");
    const stampMatch = baseName.match(/^sigma-note-(.+)\.xcarchive$/u);
    const hasExplicitVersion = Boolean(buildVer);
    const versionPrefix = shortVer || "1.0";
    const key = buildVer
      ? `ipad:${versionPrefix}(${buildVer})`
      : stampMatch
        ? `stamp:${stampMatch[1]}`
        : `archive:${baseName}`;
    return {
      group: "ipad-archive",
      key,
      label: buildVer ? `${versionPrefix} (${buildVer})` : baseName,
      stamp: stampMatch ? stampMatch[1] : null,
      hasExplicitVersion,
      sortParts: hasExplicitVersion
        ? [...parseSortableVersion(versionPrefix), ...parseSortableVersion(buildVer)]
        : [],
      mtimeMs,
    };
  }
  const exportMatch = baseName.match(/^export-(.+)$/u);
  if (exportMatch) {
    const summaryPath = path.join(absPath, "DistributionSummary.plist");
    const versionNum = readPlistStringValue(summaryPath, "versionNumber");
    const buildNum = readPlistStringValue(summaryPath, "buildNumber");
    const hasExplicitVersion = Boolean(buildNum);
    const versionPrefix = versionNum || "1.0";
    return {
      group: hasExplicitVersion ? "ipad-archive" : "ipad-export",
      key: hasExplicitVersion ? `ipad:${versionPrefix}(${buildNum})` : `stamp:${exportMatch[1]}`,
      label: hasExplicitVersion ? `${versionPrefix} (${buildNum})` : baseName,
      stamp: exportMatch[1],
      hasExplicitVersion,
      sortParts: hasExplicitVersion
        ? [...parseSortableVersion(versionPrefix), ...parseSortableVersion(buildNum)]
        : [],
      mtimeMs,
    };
  }
  const desktopMatch = baseName.match(/^Sigma-Studio-(\d+\.\d+\.\d+)(?:-|\.)/u);
  if (desktopMatch) {
    return {
      group: "desktop-distributable",
      key: `desktop:${desktopMatch[1]}`,
      label: desktopMatch[1],
      stamp: null,
      hasExplicitVersion: true,
      sortParts: parseSortableVersion(desktopMatch[1]),
      mtimeMs,
    };
  }
  return {
    group: "other-distributable",
    key: `other:${baseName}`,
    label: baseName,
    stamp: null,
    hasExplicitVersion: false,
    sortParts: [],
    mtimeMs,
  };
}

function parseSortableVersion(str) {
  return String(str)
    .split(/[^0-9]+/u)
    .filter(Boolean)
    .map((n) => Number(n));
}

function compareGenerationDesc(a, b) {
  if (a.hasExplicitVersion && b.hasExplicitVersion) {
    const len = Math.max(a.sortParts.length, b.sortParts.length);
    for (let i = 0; i < len; i += 1) {
      const diff = (b.sortParts[i] ?? 0) - (a.sortParts[i] ?? 0);
      if (diff !== 0) return diff;
    }
  }
  return b.mtimeMs - a.mtimeMs;
}

export function classifyEntry({ absPath, relPosix, stat, isKnownBuildCache, insideScratch }) {
  const baseName = path.basename(absPath);
  const ext = path.extname(baseName).toLowerCase();

  if (stat.isSymbolicLink()) {
    return { action: "hold", reason: "symlink" };
  }

  if (PROTECT_MARKERS.has(baseName) || /^rollback/iu.test(baseName)) {
    return { action: "protect", reason: "rollback-protected" };
  }

  if (stat.isDirectory()) {
    if (hasProtectMarker(absPath)) {
      return { action: "protect", reason: "rollback-protected" };
    }
    if (baseName.endsWith(".xcarchive")) {
      return { action: "archive", reason: "archive-xcarchive", generation: extractGenerationInfo(absPath, baseName, stat) };
    }
    if (baseName.endsWith(".dSYM")) {
      return { action: "protect", reason: "debug-symbols" };
    }
    if (baseName.endsWith(".xcresult")) {
      return { action: "protect", reason: "verification-evidence" };
    }
    if (PROTECTED_DIR_NAMES.has(baseName) || /^report-/u.test(baseName)) {
      return { action: "protect", reason: baseName === "private" ? "release-tooling-or-backup" : "verification-evidence" };
    }
    if (isSignedExportDir(absPath, baseName)) {
      return { action: "archive", reason: "signed-export", generation: extractGenerationInfo(absPath, baseName, stat) };
    }
    if (isKnownBuildCache) {
      return { action: "delete-atomic", category: "build-cache", reason: "regenerable-build-cache" };
    }
    if (baseName.endsWith(".app")) {
      return { action: "delete-atomic", category: "unpacked-app", reason: "regenerable-unpacked-app" };
    }
    if (ATOMIC_BUILD_DIR_NAMES.has(baseName) || isXcodeDerivedDataDir(absPath, baseName) || (insideScratch && isNextDistDir(absPath))) {
      return { action: "delete-atomic", category: "build-cache", reason: "regenerable-build-cache" };
    }
    if (insideScratch && SCRATCH_ATOMIC_SUBDIR_NAMES.has(baseName)) {
      return { action: "delete-atomic", category: "release-scratch", reason: `regenerable-scratch-${baseName}` };
    }
    if (insideScratch || SCRATCH_CONTAINER_DIR_NAMES.has(baseName)) {
      return { action: "descend", reason: "inspect-children" };
    }
    return { action: "descend", reason: "inspect-children" };
  }

  // Regular files
  if (baseName.endsWith(".dSYM.zip")) {
    return { action: "protect", reason: "debug-symbols" };
  }
  if (SIGNING_EXTENSIONS.has(ext)) {
    return { action: "protect", reason: "signing-material" };
  }
  if (EVIDENCE_EXTENSIONS.has(ext) || /^testflight-.*\.json$/u.test(baseName)) {
    return { action: "protect", reason: "verification-evidence" };
  }
  if (TOOLING_EXTENSIONS.has(ext) || baseName === "release.sh") {
    return { action: "protect", reason: "release-tooling-or-backup" };
  }
  if (/^latest.*\.yml$/u.test(baseName)) {
    return { action: "protect", reason: "release-metadata" };
  }
  if (
    DISTRIBUTABLE_EXTENSIONS.has(ext) ||
    (ext === ".zip" && /^(?:Sigma-Studio|SigmaNotebook|sigma-note|SIGMA-iPad)/iu.test(baseName))
  ) {
    return {
      action: "archive",
      reason: "signed-distributable",
      generation: extractGenerationInfo(absPath, baseName, stat),
    };
  }
  if (insideScratch && (TEMP_LOG_EXTENSIONS.has(ext) || TEMP_MARKER_FILES.has(baseName))) {
    return { action: "delete-file", category: "build-log-or-temp", reason: "regenerable-temp-file" };
  }
  if (relPosix.startsWith("apps/desktop/release/") && ext === ".blockmap") {
    return { action: "protect", reason: "release-metadata" };
  }

  return { action: "hold", reason: "unknown-ownership" };
}

function linkExportsToArchiveGenerations(archiveCandidates) {
  const archiveByStamp = new Map();
  for (const item of archiveCandidates) {
    if (item.generation.group === "ipad-archive" && item.generation.stamp) {
      archiveByStamp.set(item.generation.stamp, item.generation);
    }
  }
  for (const item of archiveCandidates) {
    if (item.generation.group === "ipad-export" && item.generation.stamp) {
      const matched = archiveByStamp.get(item.generation.stamp);
      if (matched) {
        item.generation = { ...matched, group: "ipad-archive" };
      } else {
        item.generation.group = "ipad-archive";
      }
    }
  }
}

export function cleanReleaseScratch(rawOptions = {}, deps = {}) {
  const options = {
    root: DEFAULT_REPO_ROOT,
    version: null,
    dirs: [],
    buildCaches: false,
    scope: "all",
    dryRun: false,
    pruneOldArchives: false,
    keepGenerations: MIN_ARCHIVE_GENERATIONS_TO_KEEP,
    ...rawOptions,
  };

  if (
    !Number.isInteger(options.keepGenerations) ||
    options.keepGenerations < MIN_ARCHIVE_GENERATIONS_TO_KEEP
  ) {
    throw new Error(
      `keepGenerations must be an integer >= ${MIN_ARCHIVE_GENERATIONS_TO_KEEP}`,
    );
  }

  const rootResolved = path.resolve(options.root);
  if (!existsSync(rootResolved)) {
    throw new Error(`Root directory does not exist: ${rootResolved}`);
  }
  const rootRealpath = realpathSync(rootResolved);

  const hasExplicitTarget = Boolean(options.version) || options.dirs.length > 0 || options.buildCaches;
  if (!hasExplicitTarget) {
    throw new Error(
      "Specify at least one target: --version <ver>, --dir <path>, or --build-caches (broad clean is disallowed).",
    );
  }

  const getFreeBytes = deps.getDiskFreeBytes ?? getDiskFreeBytes;
  const diskBefore = getFreeBytes(rootRealpath);
  const tracked = deps.tracked ?? collectGitTrackedPaths(rootRealpath);
  const inUseChecker = deps.inUseChecker ?? createSystemInUseChecker();

  const report = {
    root: rootRealpath,
    mode: options.dryRun ? "dry-run" : "execute",
    timestamp: new Date().toISOString(),
    options: {
      version: options.version,
      dirs: options.dirs,
      buildCaches: options.buildCaches,
      scope: options.scope,
      pruneOldArchives: options.pruneOldArchives,
      keepGenerations: options.keepGenerations,
    },
    diskBeforeBytes: diskBefore,
    diskAfterBytes: diskBefore,
    reclaimedBytes: 0,
    plannedOrDeletedBytes: 0,
    deleted: [],
    held: [],
    protected: [],
    archiveGenerations: [],
    missingTargets: [],
  };

  const targetSpecs = [];
  const seenTargets = new Set();

  const addTarget = (relOrAbs, kind) => {
    const abs = path.isAbsolute(relOrAbs) ? path.resolve(relOrAbs) : path.resolve(rootRealpath, relOrAbs);
    if (seenTargets.has(abs)) return;
    seenTargets.add(abs);
    targetSpecs.push({ abs, raw: relOrAbs, kind });
  };

  for (const dir of options.dirs) {
    addTarget(dir, "explicit-dir");
  }
  if (options.version) {
    for (const rel of resolveVersionScratchCandidates(options.version, options.scope)) {
      if (existsSync(path.join(rootRealpath, rel))) {
        addTarget(rel, "version-scratch");
      }
    }
    for (const rel of resolveBuildCachePaths(options.scope)) {
      if (existsSync(path.join(rootRealpath, rel))) {
        addTarget(rel, "build-cache");
      }
    }
  }
  if (options.buildCaches) {
    for (const rel of resolveBuildCachePaths(options.scope)) {
      if (existsSync(path.join(rootRealpath, rel))) {
        addTarget(rel, "build-cache");
      }
    }
  }

  const deleteQueue = [];
  const archiveCandidates = [];
  const prunableParentDirs = [];

  function recordHold(absPath, bytes, reason, detail = null) {
    report.held.push({
      path: absPath,
      relativePath: toPosix(path.relative(rootRealpath, absPath)),
      bytes,
      reason,
      ...(detail ? { detail } : {}),
    });
  }

  function recordProtected(absPath, bytes, reason, extra = {}) {
    report.protected.push({
      path: absPath,
      relativePath: toPosix(path.relative(rootRealpath, absPath)),
      bytes,
      reason,
      ...extra,
    });
  }

  function inspectTarget(absPath, { isKnownBuildCache, insideScratch, isTopLevel }) {
    let stat;
    try {
      stat = lstatSync(absPath);
    } catch {
      if (isTopLevel) report.missingTargets.push(absPath);
      return;
    }

    if (stat.isSymbolicLink()) {
      recordHold(absPath, stat.size, "symlink");
      return;
    }

    let candidateReal;
    try {
      candidateReal = realpathSync(absPath);
    } catch {
      recordHold(absPath, 0, "unresolvable-path");
      return;
    }

    if (!isPathInside(rootRealpath, candidateReal)) {
      recordHold(absPath, 0, "outside-root");
      return;
    }

    if (isSharedCacheOrForbiddenPath(candidateReal)) {
      recordHold(absPath, 0, "shared-cache-or-forbidden");
      return;
    }

    const relPosix = toPosix(path.relative(rootRealpath, candidateReal));
    if (tracked.files.has(relPosix)) {
      recordProtected(candidateReal, measurePathBytes(candidateReal), "git-tracked");
      return;
    }

    const classification = classifyEntry({
      absPath: candidateReal,
      relPosix,
      stat,
      isKnownBuildCache,
      insideScratch,
    });

    if (classification.action === "hold") {
      recordHold(candidateReal, measurePathBytes(candidateReal), classification.reason);
      return;
    }

    if (classification.action === "protect") {
      recordProtected(candidateReal, measurePathBytes(candidateReal), classification.reason);
      return;
    }

    if (classification.action === "archive") {
      archiveCandidates.push({
        absPath: candidateReal,
        relPosix,
        bytes: measurePathBytes(candidateReal),
        reason: classification.reason,
        generation: classification.generation,
        isDirectory: stat.isDirectory(),
      });
      return;
    }

    if (classification.action === "delete-atomic") {
      const bytes = measurePathBytes(candidateReal);
      const safety = inspectAtomicDirectorySafety(candidateReal, rootRealpath, tracked);
      if (!safety.safe) {
        if (safety.reason === "git-tracked" || safety.reason === "rollback-protected") {
          recordProtected(candidateReal, bytes, safety.reason);
        } else {
          recordHold(candidateReal, bytes, safety.reason);
        }
        return;
      }
      const usage = inUseChecker.checkPath(candidateReal);
      if (usage.inUse) {
        recordHold(candidateReal, bytes, usage.reason, usage.detail);
        return;
      }
      deleteQueue.push({
        absPath: candidateReal,
        relPosix,
        bytes,
        category: classification.category,
        reason: classification.reason,
        isDirectory: true,
      });
      return;
    }

    if (classification.action === "delete-file") {
      const bytes = stat.size;
      const usage = inUseChecker.checkPath(candidateReal);
      if (usage.inUse) {
        recordHold(candidateReal, bytes, usage.reason, usage.detail);
        return;
      }
      deleteQueue.push({
        absPath: candidateReal,
        relPosix,
        bytes,
        category: classification.category,
        reason: classification.reason,
        isDirectory: false,
      });
      return;
    }

    // Descend into container directory
    if (stat.isDirectory()) {
      const usage = inUseChecker.checkPath(candidateReal);
      if (usage.inUse) {
        recordHold(candidateReal, measurePathBytes(candidateReal), usage.reason, usage.detail);
        return;
      }
      let entries;
      try {
        entries = readdirSync(candidateReal);
      } catch {
        recordHold(candidateReal, 0, "unreadable-directory");
        return;
      }
      for (const name of entries) {
        inspectTarget(path.join(candidateReal, name), {
          isKnownBuildCache: false,
          insideScratch: insideScratch || relPosix.startsWith("tmp/"),
          isTopLevel: false,
        });
      }
      if (insideScratch || relPosix.startsWith("tmp/")) {
        prunableParentDirs.push(candidateReal);
      }
    }
  }

  for (const spec of targetSpecs) {
    const isKnownBuildCache =
      spec.kind === "build-cache" ||
      resolveBuildCachePaths("all").some(
        (rel) => path.resolve(rootRealpath, rel) === spec.abs,
      );
    const relAttempt = toPosix(path.relative(rootRealpath, spec.abs));
    const insideScratch =
      spec.kind === "version-scratch" ||
      spec.kind === "explicit-dir" ||
      relAttempt.startsWith("tmp/");
    inspectTarget(spec.abs, {
      isKnownBuildCache,
      insideScratch,
      isTopLevel: true,
    });
  }

  // Evaluate archive / distributable generations
  linkExportsToArchiveGenerations(archiveCandidates);
  const byGroup = new Map();
  for (const item of archiveCandidates) {
    const g = item.generation.group;
    if (!byGroup.has(g)) byGroup.set(g, new Map());
    const byKey = byGroup.get(g);
    if (!byKey.has(item.generation.key)) {
      byKey.set(item.generation.key, {
        group: g,
        key: item.generation.key,
        label: item.generation.label,
        hasExplicitVersion: item.generation.hasExplicitVersion,
        sortParts: item.generation.sortParts,
        mtimeMs: item.generation.mtimeMs,
        items: [],
      });
    }
    const bucket = byKey.get(item.generation.key);
    bucket.items.push(item);
    bucket.mtimeMs = Math.max(bucket.mtimeMs, item.generation.mtimeMs);
  }

  for (const [, genMap] of byGroup) {
    const sorted = [...genMap.values()].sort(compareGenerationDesc);
    sorted.forEach((gen, index) => {
      const withinRetention = index < options.keepGenerations;
      const totalBytes = gen.items.reduce((sum, item) => sum + item.bytes, 0);
      const genRecord = {
        group: gen.group,
        generation: gen.label,
        rank: index + 1,
        bytes: totalBytes,
        paths: gen.items.map((i) => i.absPath),
        status: "protected",
      };

      if (!options.pruneOldArchives || withinRetention) {
        const protectReason = withinRetention && options.pruneOldArchives
          ? "retained-generation"
          : gen.items[0]?.reason || "archive-or-distributable";
        genRecord.status = withinRetention ? "protected-retained" : "protected-default";
        for (const item of gen.items) {
          recordProtected(item.absPath, item.bytes, protectReason, { generation: gen.label });
        }
      } else {
        genRecord.status = options.dryRun ? "eligible-for-prune" : "pruned";
        for (const item of gen.items) {
          if (item.isDirectory) {
            const safety = inspectAtomicDirectorySafety(item.absPath, rootRealpath, tracked);
            if (!safety.safe) {
              recordHold(item.absPath, item.bytes, safety.reason);
              genRecord.status = "held";
              continue;
            }
          }
          const usage = inUseChecker.checkPath(item.absPath);
          if (usage.inUse) {
            recordHold(item.absPath, item.bytes, usage.reason, usage.detail);
            genRecord.status = "held";
            continue;
          }
          deleteQueue.push({
            absPath: item.absPath,
            relPosix: item.relPosix,
            bytes: item.bytes,
            category: "pruned-old-archive",
            reason: `older-than-keep-${options.keepGenerations}`,
            isDirectory: item.isDirectory,
            generation: gen.label,
          });
        }
      }
      report.archiveGenerations.push(genRecord);
    });
  }

  // Re-verify immediately before deleting in execute mode
  const finalInUseChecker =
    !options.dryRun && deleteQueue.length > 0
      ? (deps.recheckInUseChecker ? deps.recheckInUseChecker() : deps.inUseChecker ?? createSystemInUseChecker())
      : inUseChecker;

  for (const item of deleteQueue) {
    if (!options.dryRun) {
      let currentStat;
      try {
        currentStat = lstatSync(item.absPath);
      } catch {
        continue;
      }
      if (currentStat.isSymbolicLink()) {
        recordHold(item.absPath, item.bytes, "symlink");
        continue;
      }
      const usage = finalInUseChecker.checkPath(item.absPath);
      if (usage.inUse) {
        recordHold(item.absPath, item.bytes, usage.reason, usage.detail);
        continue;
      }
      rmSync(item.absPath, { recursive: item.isDirectory, force: true });
    }
    report.deleted.push({
      path: item.absPath,
      relativePath: item.relPosix,
      bytes: item.bytes,
      category: item.category,
      reason: item.reason,
      ...(item.generation ? { generation: item.generation } : {}),
    });
    report.plannedOrDeletedBytes += item.bytes;
  }

  // Prune now-empty scratch directories (deepest first), never deleting tracked dirs
  if (!options.dryRun) {
    const uniqueParents = [...new Set(prunableParentDirs)].sort((a, b) => b.length - a.length);
    for (const dir of uniqueParents) {
      const rel = toPosix(path.relative(rootRealpath, dir));
      if (tracked.ancestorDirs.has(rel) || tracked.files.has(rel)) continue;
      if (!isPathInside(rootRealpath, dir)) continue;
      try {
        if (readdirSync(dir).length === 0) {
          rmdirSync(dir);
        }
      } catch {
        // leave non-empty or already-removed directory alone
      }
    }
  }

  const diskAfter = options.dryRun ? diskBefore : getFreeBytes(rootRealpath);
  report.diskAfterBytes = diskAfter;
  report.reclaimedBytes =
    diskBefore !== null && diskAfter !== null ? Math.max(0, diskAfter - diskBefore) : 0;

  return report;
}

export function formatReport(report) {
  const lines = [];
  lines.push(`=== Release Scratch Cleanup (${report.mode}) ===`);
  lines.push(`Root: ${report.root}`);
  lines.push(
    `Disk free before: ${report.diskBeforeBytes === null ? "unavailable" : formatBytes(report.diskBeforeBytes)}`,
  );
  lines.push(
    `Disk free after : ${report.diskAfterBytes === null ? "unavailable" : formatBytes(report.diskAfterBytes)}`,
  );
  lines.push(
    `${report.mode === "dry-run" ? "Estimated reclaimable" : "Deleted total"}: ${formatBytes(report.plannedOrDeletedBytes)} (disk delta: ${formatBytes(report.reclaimedBytes)})`,
  );

  lines.push("");
  lines.push(
    `${report.mode === "dry-run" ? "Would delete" : "Deleted"} (${report.deleted.length}):`,
  );
  if (report.deleted.length === 0) {
    lines.push("  (none)");
  } else {
    for (const item of report.deleted) {
      lines.push(
        `  - ${formatBytes(item.bytes).padStart(9)}  ${item.relativePath}  [${item.category}: ${item.reason}]`,
      );
    }
  }

  lines.push("");
  lines.push(`Protected (${report.protected.length}):`);
  if (report.protected.length === 0) {
    lines.push("  (none)");
  } else {
    for (const item of report.protected) {
      const gen = item.generation ? ` gen=${item.generation}` : "";
      lines.push(
        `  - ${formatBytes(item.bytes).padStart(9)}  ${item.relativePath}  [${item.reason}${gen}]`,
      );
    }
  }

  lines.push("");
  lines.push(`Held / Skipped (${report.held.length}):`);
  if (report.held.length === 0) {
    lines.push("  (none)");
  } else {
    for (const item of report.held) {
      const detail = item.detail ? ` (${item.detail})` : "";
      lines.push(
        `  - ${formatBytes(item.bytes).padStart(9)}  ${item.relativePath}  [${item.reason}${detail}]`,
      );
    }
  }

  if (report.archiveGenerations.length > 0) {
    lines.push("");
    lines.push(`Detected archive/distributable generations (${report.archiveGenerations.length}):`);
    for (const gen of report.archiveGenerations) {
      lines.push(
        `  - #${gen.rank} [${gen.group}] ${gen.generation}: ${formatBytes(gen.bytes)} (${gen.status})`,
      );
    }
  }

  return lines.join("\n");
}

function printHelp() {
  console.log(`Usage: node scripts/clean-release-scratch.mjs [options]

Safely clean regenerable temporary build outputs after a confirmed release.
Protected artifacts (*.xcarchive, *.dSYM, signed installers/exports, verification
reports/screenshots, Git-tracked files, symlinks, and in-use directories) are never deleted by default.

Options:
  --version <ver>         Target release version/build (e.g. 0.2026.1238, 18)
  --dir <path>            Explicit scratch directory inside --root (repeatable)
  --build-caches          Include regenerable local build caches (.next, out, dist-electron, DerivedData, etc.)
  --scope <pc|ipad|all>   Limit conventional path discovery (default: all)
  --root <path>           Target worktree root (default: repository root)
  --dry-run               Preview targets, sizes, and guards without deleting
  --json                  Print structured JSON report
  --prune-old-archives    Opt-in: prune archive/export generations older than --keep-generations
  --keep-generations <N>  Generations to keep when pruning archives (default: 2, minimum: 2)
  -h, --help              Show this help message`);
}

function isMainModule() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainModule()) {
  try {
    const options = parseArgs(process.argv.slice(2));
    if (options.help) {
      printHelp();
      process.exit(0);
    }
    const report = cleanReleaseScratch(options);
    if (options.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(formatReport(report));
    }
  } catch (error) {
    console.error(`release:clean-scratch error: ${error.message}`);
    process.exit(1);
  }
}
