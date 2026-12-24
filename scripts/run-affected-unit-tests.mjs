#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DESKTOP_ROOT = path.join(REPO_ROOT, "apps/desktop");

const FULL_FALLBACK_EXACT = new Set([
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  ".pnpmfile.cjs",
  ".github/workflows/checks.yml",
  "scripts/run-affected-unit-tests.mjs",
  "scripts/test-concurrency.mjs",
  "scripts/test-concurrency.d.mts",
  "apps/desktop/package.json",
]);

const FULL_FALLBACK_PATTERNS = [
  /^patches\//u,
  /^scripts\/patch-/u,
  /^apps\/desktop\/vitest\.config\./u,
  /^apps\/desktop\/vitest\.setup\./u,
  /^apps\/desktop\/tsconfig.*\.json$/u,
  /^apps\/desktop\/next\.config\./u,
  /^apps\/desktop\/tests\/helpers\//u,
];

const isDesktopUnitTestFile = (file) =>
  file.startsWith("apps/desktop/") &&
  /\.(?:test|spec)\.(?:ts|tsx|js|jsx|mjs|cjs)$/u.test(file) &&
  !file.startsWith("apps/desktop/tests/e2e/") &&
  !file.startsWith("apps/desktop/tests/electron/") &&
  !file.startsWith("apps/desktop/tests/cli/");

const isDesktopNonCodePath = (file) =>
  file.startsWith("apps/desktop/docs/") ||
  file.startsWith("apps/desktop/tests/e2e/") ||
  file.startsWith("apps/desktop/tests/electron/") ||
  file.startsWith("apps/desktop/tests/cli/") ||
  (file.startsWith("apps/desktop/") &&
    file.endsWith(".md") &&
    !file.startsWith("apps/desktop/electron/official-skills/"));

const CHROME_I18N_SOURCE_FILES = new Set([
  "apps/desktop/src/components/editor/EditorSettings.tsx",
  "apps/desktop/src/components/editor/VersionHistoryPanel.tsx",
  "apps/desktop/src/components/editor/overlay-line-style-menus.tsx",
  "apps/desktop/src/components/editor/overlay-canvas/table-shape-editor.tsx",
  "apps/desktop/src/components/LinkConfirmationDialog.tsx",
  "apps/desktop/src/components/DiagnosticsReporting.tsx",
  "apps/desktop/src/features/ai-edit/application/use-ai-proposal-actions.ts",
]);

/**
 * Explicit non-import coupling rules for tests that read files via string paths,
 * scan directories/ASTs (`source-dependencies.ts`), or spawn CLI subprocesses
 * (`sigma.cjs`) that Vitest's static `--changed` import graph cannot trace.
 */
export const NON_IMPORT_COUPLINGS = [
  {
    id: "design-system-and-layout-audit",
    match: (file) =>
      file === "DESIGN.md" ||
      file.startsWith("apps/desktop/eslint/") ||
      file === "apps/desktop/eslint-suppressions.json" ||
      file === "apps/desktop/document-values.json",
    tests: [
      "tests/layout-audit.test.ts",
      "eslint/design-system.test.mjs",
    ],
  },
  {
    id: "css-and-styles-sync",
    match: (file) =>
      (file.startsWith("apps/desktop/src/") && file.endsWith(".css")) ||
      (file.startsWith("packages/viewer/src/") && file.endsWith(".css")),
    tests: [
      "tests/layout-audit.test.ts",
      "src/app/editing-guides.test.ts",
    ],
    viewerTests: [
      "src/styles-sync.test.ts",
    ],
  },
  {
    id: "i18n-and-chrome-copy",
    match: (file) =>
      file.startsWith("apps/desktop/src/lib/i18n/") ||
      file.startsWith("apps/desktop/src/components/editor/editor-shell/") ||
      file.startsWith("apps/desktop/src/components/editor/chemistry/") ||
      CHROME_I18N_SOURCE_FILES.has(file),
    tests: [
      "src/components/editor/editor-shell/chrome/chrome-i18n.test.ts",
      "src/lib/i18n/runtime-japanese-literals.test.ts",
      "src/lib/i18n/dictionaries/workspace-resolution.test.ts",
      "src/lib/i18n/dictionaries/editor-resolution.test.ts",
      "src/lib/i18n/dictionaries/shape-resolution.test.ts",
      "src/components/editor/ai-surfaces-english.test.ts",
      "src/components/editor/shape-surfaces-english.test.ts",
      "electron/prompt-locale-flow.test.ts",
      "src/lib/ai/validation-locale.test.ts",
    ],
  },
  {
    id: "desktop-src-scanners",
    match: (file) =>
      file.startsWith("apps/desktop/src/") &&
      /\.(?:ts|tsx)$/u.test(file) &&
      !isDesktopUnitTestFile(file),
    tests: [
      "src/lib/i18n/runtime-japanese-literals.test.ts",
      "src/lib/mathlive-internals-boundary.test.ts",
    ],
  },
  {
    id: "feature-document-architecture",
    match: (file) => file.startsWith("apps/desktop/src/features/document/"),
    tests: ["src/features/document/architecture.test.ts"],
  },
  {
    id: "feature-rendering-architecture",
    match: (file) => file.startsWith("apps/desktop/src/features/rendering/"),
    tests: ["src/features/rendering/architecture.test.ts"],
  },
  {
    id: "feature-drawing-architecture",
    match: (file) => file.startsWith("apps/desktop/src/features/drawing/"),
    tests: ["src/features/drawing/architecture.test.ts"],
  },
  {
    id: "feature-text-editing-architecture",
    match: (file) => file.startsWith("apps/desktop/src/features/text-editing/"),
    tests: ["src/features/text-editing/architecture.test.ts"],
  },
  {
    id: "feature-editor-state-architecture",
    match: (file) => file.startsWith("apps/desktop/src/features/editor-state/"),
    tests: ["src/features/editor-state/architecture.test.ts"],
  },
  {
    id: "feature-pocket-architecture",
    match: (file) => file.startsWith("apps/desktop/src/features/pocket/"),
    tests: ["src/features/pocket/architecture.test.ts"],
  },
  {
    id: "feature-chatgpt-app-architecture",
    match: (file) => file.startsWith("apps/desktop/src/features/chatgpt-app/"),
    tests: ["src/features/chatgpt-app/architecture.test.ts"],
  },
  {
    id: "feature-webmcp-architecture",
    match: (file) => file.startsWith("apps/desktop/src/features/webmcp/"),
    tests: ["src/features/webmcp/architecture.test.ts"],
  },
  {
    id: "print-flow-architecture",
    match: (file) => file.startsWith("apps/desktop/src/components/print/print-flow/"),
    tests: ["src/components/print/print-flow/architecture.test.ts"],
  },
  {
    id: "editor-component-boundaries",
    match: (file) => file.startsWith("apps/desktop/src/components/editor/"),
    tests: [
      "src/components/editor/refactor-boundaries.test.ts",
      "src/components/editor/editor-shell/document-command-architecture.test.ts",
      "src/components/editor/editor-shell/material-library-boundaries.test.ts",
    ],
  },
  {
    id: "tiptap-architecture",
    match: (file) => file.startsWith("apps/desktop/src/components/tiptap/"),
    tests: [
      "src/components/tiptap/text-format-controller-architecture.test.ts",
      "src/components/tiptap/native-history-guard-wiring.test.ts",
    ],
  },
  {
    id: "electron-proposal-architecture",
    match: (file) =>
      file.startsWith("apps/desktop/electron/proposals/") ||
      /^apps\/desktop\/electron\/.*proposal/u.test(file),
    tests: [
      "electron/proposals/architecture.test.ts",
      "electron/proposal-approval-architecture.test.ts",
    ],
  },
  {
    id: "electron-collaboration-boundary",
    match: (file) => file.startsWith("apps/desktop/electron/collaboration/"),
    tests: ["electron/collaboration/boundary.test.ts"],
  },
  {
    id: "electron-runtime-boundaries",
    match: (file) =>
      file.startsWith("apps/desktop/electron/") &&
      !file.startsWith("apps/desktop/electron/official-skills/"),
    tests: [
      "electron/cli-bin-boundary.test.ts",
      "electron/cli-spawn-boundary.test.ts",
      "electron/no-cloud-residue.test.ts",
      "electron/preload-surface.test.ts",
      "electron/trusted-ipc.test.ts",
      "electron/ipc/handler-signature.test.ts",
      "electron/menu-accelerator-parity.test.ts",
      "electron/startup-order.test.ts",
    ],
  },
  {
    id: "official-skills-and-mcp",
    match: (file) =>
      file.startsWith("apps/desktop/electron/official-skills/") ||
      file === "apps/desktop/electron/official-skill-definitions.ts" ||
      file.startsWith("apps/desktop/mcp/"),
    tests: [
      "electron/official-skills.test.ts",
      "mcp/sigma-doc-mcp-official-skill-examples.test.ts",
      "mcp/sigma-doc-mcp-guidance-placement.test.ts",
    ],
  },
  {
    id: "cli-and-schema-subprocess",
    match: (file) =>
      file.startsWith("apps/desktop/cli/") ||
      file === "apps/desktop/scripts/build-sigma-cli.mjs" ||
      file === "apps/desktop/scripts/run-sigma.mjs" ||
      file === "apps/desktop/src/lib/sigma-doc-schema.ts" ||
      file === "apps/desktop/src/types/sigma-doc.ts" ||
      file === "apps/desktop/src/lib/ai/sigma-doc-edit-schema.ts" ||
      file.startsWith("apps/desktop/electron/local-"),
    tests: [
      "cli/sigma.test.ts",
      "cli/local.test.ts",
      "cli/local-writes.test.ts",
      "cli/batch-cli.test.ts",
      "cli/document-loss.test.ts",
      "cli/document-loss.former-formats.test.ts",
      "src/lib/sigma-doc-schema.union-parity.test.ts",
      "src/lib/sigmadoc-21-roundtrip.test.ts",
      "src/lib/sigma-doc-version.test.ts",
    ],
  },
  {
    id: "formal-generated-tables",
    match: (file) =>
      file === "formal/frames.json" ||
      file === "formal/shared-sync/saved-times.json",
    tests: ["electron/collaboration/catalog.test.ts"],
  },
  {
    id: "perf-docs-and-fixtures",
    match: (file) =>
      file.startsWith("apps/desktop/scripts/perf-") ||
      file.startsWith("apps/desktop/tests/fixtures/") ||
      file === "apps/desktop/playwright.docs-shots.config.ts" ||
      file === "apps/desktop/playwright.figma-capture.config.ts",
    tests: [
      "tests/perf-harness.test.ts",
      "tests/fixtures/perf-fixtures.test.ts",
      "tests/docs-shots-manifest.test.ts",
      "tests/figma-capture.test.ts",
    ],
  },
];

function findFullFallbackTrigger(files) {
  for (const file of files) {
    if (FULL_FALLBACK_EXACT.has(file)) return file;
    if (FULL_FALLBACK_PATTERNS.some((pattern) => pattern.test(file))) return file;
  }
  return null;
}

/**
 * Decide whether to run full desktop unit tests, affected tests (`vitest --changed`
 * plus non-import coupled tests), direct changed test files, or skip.
 */
export function planAffectedUnitTests(changedFiles, { forceAll = false, desktopDir = DESKTOP_ROOT } = {}) {
  if (forceAll) {
    return {
      mode: "full",
      reason: "full mode requested",
      runVitestChanged: false,
      directTests: [],
      extraTests: [],
      viewerTests: [],
      matchedRules: [],
    };
  }

  if (changedFiles == null) {
    return {
      mode: "full",
      reason: "changed files could not be determined; falling back to full suite",
      runVitestChanged: false,
      directTests: [],
      extraTests: [],
      viewerTests: [],
      matchedRules: [],
    };
  }

  const files = [...new Set(changedFiles.map((file) => String(file).trim().replaceAll("\\", "/")).filter(Boolean))];
  if (files.length === 0) {
    return {
      mode: "skip",
      reason: "no changed files detected",
      runVitestChanged: false,
      directTests: [],
      extraTests: [],
      viewerTests: [],
      matchedRules: [],
    };
  }

  const trigger = findFullFallbackTrigger(files);
  if (trigger) {
    return {
      mode: "full",
      reason: `shared config/dependency/helper changed (${trigger})`,
      runVitestChanged: false,
      directTests: [],
      extraTests: [],
      viewerTests: [],
      matchedRules: [],
    };
  }

  const extraTestsSet = new Set();
  const viewerTestsSet = new Set();
  const matchedRules = [];

  for (const rule of NON_IMPORT_COUPLINGS) {
    if (files.some((file) => rule.match(file))) {
      matchedRules.push(rule.id);
      for (const testPath of rule.tests ?? []) {
        if (!desktopDir || existsSync(path.join(desktopDir, testPath))) {
          extraTestsSet.add(testPath);
        }
      }
      for (const testPath of rule.viewerTests ?? []) {
        viewerTestsSet.add(testPath);
      }
    }
  }

  const desktopOrPackageFiles = files.filter((file) => {
    if (file.startsWith("packages/")) {
      return !file.endsWith(".md");
    }
    if (file.startsWith("apps/desktop/")) {
      return !isDesktopNonCodePath(file);
    }
    return false;
  });

  const changedDesktopTests = desktopOrPackageFiles
    .filter((file) => isDesktopUnitTestFile(file))
    .map((file) => file.slice("apps/desktop/".length))
    .filter((relPath) => !desktopDir || existsSync(path.join(desktopDir, relPath)));

  const hasNonTestDesktopOrPackageCode = desktopOrPackageFiles.some((file) => !isDesktopUnitTestFile(file));

  const extraTests = [...extraTestsSet].sort();
  const viewerTests = [...viewerTestsSet].sort();

  if (!hasNonTestDesktopOrPackageCode) {
    const directTests = [...new Set([...changedDesktopTests, ...extraTests])].sort();
    if (directTests.length === 0 && viewerTests.length === 0) {
      return {
        mode: "skip",
        reason: "no desktop or workspace package code affected",
        runVitestChanged: false,
        directTests: [],
        extraTests: [],
        viewerTests: [],
        matchedRules,
      };
    }
    return {
      mode: "direct",
      reason:
        changedDesktopTests.length > 0
          ? "only desktop test files changed; running changed and coupled tests directly"
          : "only non-import coupled files changed; running coupled tests directly",
      runVitestChanged: false,
      directTests,
      extraTests,
      viewerTests,
      matchedRules,
    };
  }

  return {
    mode: "affected",
    reason: "running vitest --changed plus non-import coupled tests",
    runVitestChanged: true,
    directTests: [],
    extraTests,
    viewerTests,
    matchedRules,
  };
}

function runGit(args, { allowFailure = false } = {}) {
  const result = spawnSync("git", args, { cwd: REPO_ROOT, encoding: "utf8" });
  if (result.error) {
    if (allowFailure) return null;
    throw result.error;
  }
  if (result.status !== 0) {
    if (allowFailure) return null;
    throw new Error(`git ${args.join(" ")} failed (${result.status}): ${(result.stderr || "").trim()}`);
  }
  return result.stdout;
}

function resolveDefaultBaseRef() {
  for (const candidate of ["origin/main", "main", "HEAD"]) {
    if (runGit(["rev-parse", "--verify", "--quiet", candidate], { allowFailure: true }) !== null) {
      return candidate;
    }
  }
  return null;
}

function collectChangedFilesFromGit(baseRef) {
  const targetBase = baseRef || resolveDefaultBaseRef();
  if (!targetBase) return { files: null, vitestSince: null };

  let mergeBase = runGit(["merge-base", targetBase, "HEAD"], { allowFailure: true })?.trim() || "";
  if (!mergeBase && targetBase === "HEAD") {
    mergeBase = "HEAD";
  }
  if (!mergeBase) {
    return { files: null, vitestSince: null };
  }

  const committed = runGit(["diff", "--name-only", `${mergeBase}...HEAD`], { allowFailure: true });
  const unstaged = runGit(["diff", "--name-only"], { allowFailure: true });
  const staged = runGit(["diff", "--name-only", "--cached"], { allowFailure: true });
  const untracked = runGit(["ls-files", "--others", "--exclude-standard"], { allowFailure: true });
  if (committed === null || unstaged === null || staged === null || untracked === null) {
    return { files: null, vitestSince: null };
  }

  const files = [committed, unstaged, staged, untracked]
    .flatMap((chunk) => chunk.split(/\r?\n/u))
    .map((line) => line.trim())
    .filter(Boolean);

  return { files: [...new Set(files)], vitestSince: mergeBase };
}

function runCommand(command, args) {
  const display = [command, ...args].join(" ");
  console.log(`> ${display}`);
  const result = spawnSync(command, args, {
    cwd: REPO_ROOT,
    stdio: "inherit",
    env: process.env,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

function main() {
  const argv = process.argv.slice(2);
  let baseRef = "";
  let filesPath = "";
  let forceAll = false;
  let dryRun = false;
  const passthrough = [];

  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "--") {
      passthrough.push(...argv.slice(index + 1));
      break;
    }
    if (arg === "--base") baseRef = argv[++index] ?? "";
    else if (arg === "--files") filesPath = argv[++index] ?? "";
    else if (arg === "--all" || arg === "--full") forceAll = true;
    else if (arg === "--dry-run") dryRun = true;
    else passthrough.push(arg);
  }

  let changedFiles = null;
  let vitestSince = null;

  if (!forceAll) {
    if (filesPath) {
      changedFiles = readFileSync(filesPath, "utf8")
        .split(/\r?\n/u)
        .map((line) => line.trim())
        .filter(Boolean);
      const targetBase = baseRef || resolveDefaultBaseRef();
      vitestSince = targetBase
        ? runGit(["merge-base", targetBase, "HEAD"], { allowFailure: true })?.trim() || null
        : null;
    } else {
      const collected = collectChangedFilesFromGit(baseRef);
      changedFiles = collected.files;
      vitestSince = collected.vitestSince;
    }
  }

  let plan = planAffectedUnitTests(changedFiles, { forceAll });
  if (plan.mode === "affected" && !vitestSince) {
    plan = {
      ...plan,
      mode: "full",
      reason: "merge-base unavailable for vitest --changed; falling back to full suite",
      runVitestChanged: false,
    };
  }

  console.log(
    `[affected-unit-tests] mode=${plan.mode} reason="${plan.reason}" rules=${plan.matchedRules.join(",") || "none"}`,
  );
  if (process.env.GITHUB_STEP_SUMMARY) {
    const lines = [
      "### Desktop unit tests scope",
      "",
      `- Mode: \`${plan.mode}\` (${plan.reason})`,
      `- Matched non-import rules: ${plan.matchedRules.length > 0 ? plan.matchedRules.map((id) => `\`${id}\``).join(", ") : "none"}`,
      `- Extra coupled tests: ${plan.extraTests.length}`,
      "",
    ];
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join("\n")}\n`);
  }

  if (dryRun) {
    console.log(JSON.stringify({ ...plan, vitestSince, passthrough }, null, 2));
    return;
  }

  if (plan.mode === "skip") {
    console.log("No affected desktop unit tests to run.");
    return;
  }

  if (plan.mode === "full") {
    runCommand("pnpm", ["--filter", "@sigma-studio/desktop", "run", "test", ...passthrough]);
    return;
  }

  if (plan.mode === "direct") {
    if (plan.directTests.length > 0) {
      runCommand("pnpm", [
        "--filter",
        "@sigma-studio/desktop",
        "exec",
        "vitest",
        "run",
        ...passthrough,
        ...plan.directTests,
      ]);
    }
    if (plan.viewerTests.length > 0) {
      runCommand("pnpm", [
        "--filter",
        "@sigma-studio/viewer",
        "exec",
        "vitest",
        "run",
        ...plan.viewerTests,
      ]);
    }
    return;
  }

  // mode === "affected"
  runCommand("pnpm", [
    "--filter",
    "@sigma-studio/desktop",
    "exec",
    "vitest",
    "run",
    "--changed",
    vitestSince,
    "--passWithNoTests",
    ...passthrough,
  ]);

  if (plan.extraTests.length > 0) {
    runCommand("pnpm", [
      "--filter",
      "@sigma-studio/desktop",
      "exec",
      "vitest",
      "run",
      ...passthrough,
      ...plan.extraTests,
    ]);
  }

  if (plan.viewerTests.length > 0) {
    runCommand("pnpm", [
      "--filter",
      "@sigma-studio/viewer",
      "exec",
      "vitest",
      "run",
      ...plan.viewerTests,
    ]);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
