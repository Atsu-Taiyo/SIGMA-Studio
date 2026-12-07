import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  compareBaselines,
  desktopESLint,
  desktopLint,
  findAddedViolations,
  inventoryMarkdown,
  lineMapping,
  screenOf,
  SUPPRESSIONS,
} from "./design-baseline.mjs";

const entry = (count) => ({ count });

test("a violation added to an already recorded file fails", () => {
  const { increases } = compareBaselines({
    base: { "src/a.css": { "design-system/color-token": entry(3) } },
    head: { "src/a.css": { "design-system/color-token": entry(4) } },
  });
  assert.deepEqual(increases, [{ file: "src/a.css", rule: "design-system/color-token", base: 3, head: 4 }]);
});

test("a new file may not start with recorded violations", () => {
  const { increases } = compareBaselines({
    base: {},
    head: { "src/new-screen.module.css": { "design-system/spacing-token": entry(1) } },
  });
  assert.equal(increases.length, 1);
});

test("fixed violations and renamed files pass", () => {
  const { increases } = compareBaselines({
    base: { "src/old.css": { "design-system/radius-token": entry(5) } },
    head: { "src/new.css": { "design-system/radius-token": entry(4) } },
    renames: new Map([["src/new.css", "src/old.css"]]),
  });
  assert.deepEqual(increases, []);
});

test("a rule added in the same change may record what it finds", () => {
  const { increases } = compareBaselines({
    base: {},
    head: { "src/a.tsx": { "design-system/use-new-thing": entry(7) } },
    newRules: new Set(["design-system/use-new-thing"]),
  });
  assert.deepEqual(increases, []);
});

test("only design-system rules may be bulk suppressed", () => {
  const { foreign } = compareBaselines({
    base: {},
    head: { "src/a.tsx": { "react-hooks/exhaustive-deps": entry(1) } },
  });
  assert.deepEqual(foreign, ["src/a.tsx: react-hooks/exhaustive-deps"]);
});

test("files group into the screens people see", () => {
  assert.equal(screenOf("src/app/styles/workspace.css"), "教材一覧");
  assert.equal(screenOf("src/components/workspace/WorkspaceCreateDialog.tsx"), "教材一覧");
  assert.equal(screenOf("src/features/ai-edit/view/FrameChat.module.css"), "AIチャット・AIの提案");
  assert.equal(screenOf("src/components/editor/SomeNewPanel.tsx"), "編集画面のその他のパネルとダイアログ");
});

test("the recorded baseline only holds design-system rules and every file maps to a named screen", () => {
  const suppressions = JSON.parse(readFileSync(new URL(`../${SUPPRESSIONS}`, import.meta.url), "utf8"));
  assert.deepEqual(compareBaselines({ base: suppressions, head: suppressions }).foreign, []);
  const unnamed = Object.keys(suppressions).filter((file) => screenOf(file).startsWith("src/"));
  assert.deepEqual(unnamed, [], "Add the directory to SCREENS in scripts/design-baseline.mjs");
  assert.match(inventoryMarkdown(suppressions), /\| \*\*合計\*\* \|/);
});

// ---------------------------------------------------------------------------
// Violations one by one
// ---------------------------------------------------------------------------

const DESKTOP = fileURLToPath(new URL("../apps/desktop/", import.meta.url));
const CSS_FILE = "src/app/styles/design-baseline-fixture.css";
const TSX_FILE = "src/components/editor/DesignBaselineFixture.tsx";
const COLOR = "design-system/color-token";
const ICON_BUTTON = "design-system/use-icon-button";

const lint = await desktopLint();
const addedIn = async (changes) => (await findAddedViolations({ changes, lint })).map(({ file, line, rule }) => ({ file, line, rule }));

test("head lines map back to base lines around added, removed and rewritten lines", () => {
  const toBase = lineMapping("a\nb\nc\nd\ne\n", "a\nnew\nb\nd\nE\ne\n");
  assert.deepEqual([1, 2, 3, 4, 5, 6].map(toBase), [1, undefined, 2, 4, undefined, 5]);
  assert.deepEqual([1, 2].map(lineMapping("same\n", "same\n")), [1, 2]);
});

// Reviewer の再現手順: CSS の色の直書き1件を記録 → 古い1件をトークンに直し、別の箇所に1件足す。
test("fixing a recorded violation does not make room for a new one", async () => {
  const baseText = ".title {\n  color: #ffffff;\n}\n.body {\n  padding: var(--space-sm);\n}\n";
  const headText = ".title {\n  color: var(--text-primary);\n}\n.body {\n  padding: var(--space-sm);\n  color: #000000;\n}\n";
  const record = { [CSS_FILE]: { [COLOR]: { count: 1 } } };

  // 件数だけの比べ方ではすり抜ける: 記録を当てた lint は通り、記録の JSON も変わらない。
  const directory = mkdtempSync(path.join(os.tmpdir(), "sigma-design-suppressions-"));
  try {
    const suppressionsLocation = path.join(directory, "eslint-suppressions.json");
    writeFileSync(suppressionsLocation, JSON.stringify(record));
    const ESLint = await desktopESLint();
    const eslint = new ESLint({ cwd: DESKTOP, applySuppressions: true, suppressionsLocation });
    const [result] = await eslint.lintText(headText, { filePath: path.join(DESKTOP, CSS_FILE) });
    assert.equal(result.errorCount, 0);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
  assert.deepEqual(compareBaselines({ base: record, head: record }).increases, []);

  assert.deepEqual(await addedIn([{ file: CSS_FILE, baseText, headText }]), [{ file: CSS_FILE, line: 6, rule: COLOR }]);
});

test("the same declaration moved to another place counts as new", async () => {
  const baseText = ".title {\n  color: #ffffff;\n}\n.body {\n  padding: var(--space-sm);\n}\n";
  const headText = ".title {\n  color: var(--text-primary);\n}\n.body {\n  padding: var(--space-sm);\n  color: #ffffff;\n}\n";
  assert.deepEqual(await addedIn([{ file: CSS_FILE, baseText, headText }]), [{ file: CSS_FILE, line: 6, rule: COLOR }]);
});

test("a violation rewritten in place counts as new", async () => {
  const baseText = ".title {\n  color: #ffffff;\n}\n";
  const headText = ".title {\n  color: #eeeeee;\n}\n";
  assert.deepEqual(await addedIn([{ file: CSS_FILE, baseText, headText }]), [{ file: CSS_FILE, line: 2, rule: COLOR }]);
});

test("violations left as they were pass, even when lines around them change or the file is renamed", async () => {
  const baseText = ".title {\n  color: #ffffff;\n}\n.body {\n  padding: var(--space-sm);\n}\n.note {\n  color: #000000;\n}\n";
  const headText = "/* 見出し */\n.title {\n  color: #ffffff;\n  margin: 0;\n}\n.note {\n  color: #000000;\n}\n";
  assert.deepEqual(await addedIn([{ file: CSS_FILE, baseText, headText }]), []);
  assert.deepEqual(await addedIn([{ file: "src/app/styles/renamed-fixture.css", baseText, headText: baseText }]), []);
});

test("a new file starts without violations", async () => {
  assert.deepEqual(await addedIn([{ file: CSS_FILE, headText: ".title {\n  color: #ffffff;\n}\n" }]), [{ file: CSS_FILE, line: 2, rule: COLOR }]);
});

test("replacing one raw icon button and adding another in TSX fails", async () => {
  const component = (body) => `import { Plus, X } from "lucide-react";\nimport { IconButton } from "@/components/ui/Button";\nexport function Panel() {\n  return (\n    <div>\n${body}\n    </div>\n  );\n}\n`;
  const raw = (icon) => `      <button type="button" aria-label="${icon}"><${icon} /></button>`;
  const shared = '      <IconButton label="X"><X /></IconButton>';
  const baseText = component([raw("X"), "      <p>本文</p>"].join("\n"));
  const headText = component([shared, "      <p>本文</p>", raw("Plus")].join("\n"));
  assert.deepEqual(await addedIn([{ file: TSX_FILE, baseText, headText }]), [{ file: TSX_FILE, line: 8, rule: ICON_BUTTON }]);
  // 書き換えていない素のボタンは、そのままなら通る。
  const untouched = component([raw("X"), "      <p>本文を書き換えた</p>"].join("\n"));
  assert.deepEqual(await addedIn([{ file: TSX_FILE, baseText, headText: untouched }]), []);
});
