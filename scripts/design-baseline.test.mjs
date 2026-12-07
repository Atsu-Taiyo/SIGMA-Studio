import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { compareBaselines, inventoryMarkdown, screenOf, SUPPRESSIONS } from "./design-baseline.mjs";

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
