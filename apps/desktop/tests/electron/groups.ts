/**
 * 実アプリの試験 (このフォルダの `*.spec.ts`) を、CI のどの組で流すか。
 *
 * **新しいファイルは、何も書かなくても `electron-smoke` (Linux) で流れる。** ここに書くのは、macOS や Windows で
 * 流したいときと、CI では流さないと決めたときだけ。
 *
 * - 組の名前は、`checks.yml` のジョブの名前。ジョブは `SIGMA_ELECTRON_GROUP` で組を選び、`playwright.electron.config.ts` が
 *   それを読む。ワークフローにファイルの名前は並べない。
 * - `scripts/electron-test-groups.test.mjs` が、どの組でも飛ばされる試験を見つけて、普段の PR で落ちる。
 * - `scripts/check-electron-tests-ran.mjs` が、全部の検査の最後に、どの試験も1回は本当に動いたことを確かめる。
 */
export type TestSystem = "linux" | "macos" | "windows";

/** ファイルごとに、全部を流すか、題にどれかの言葉がある試験だけを流すか。 */
type Selected = "all" | readonly string[];

interface TestGroup {
  systems: readonly TestSystem[];
  /** この組だけで流す (`electron-smoke` では流さない)。 */
  only?: readonly string[];
  /** `electron-smoke` のほかに、この組でも流す。 */
  also?: Readonly<Record<string, Selected>>;
}

/** どの組も `only` で取らなかったファイルを、すべて流す組。 */
const REST = "electron-smoke";

export const ELECTRON_TEST_GROUPS: Readonly<Record<string, TestGroup>> = {
  [REST]: { systems: ["linux"] },

  // 紙面・保存した PDF・図の絵を、同じ基準の画像と比べる。
  "pdf-parity": {
    systems: ["macos", "windows"],
    only: [
      "cli-pdf-reference.spec.ts",
      "graph3d-card-name-fit.spec.ts",
      "graph3d-keep-picture.spec.ts",
      "pdf-b4-columns.spec.ts",
      "pdf-dense-graph3d.spec.ts",
      "pdf-editing-guides.spec.ts",
      "pdf-editor-parity.spec.ts",
      "pdf-export-save-dialog-focus.spec.ts",
      "pdf-late-frames.spec.ts",
      "pdf-output-regression.spec.ts",
      "pdf-split-lines.spec.ts",
      "print-asset-ready.spec.ts",
      "problem-number-page-break.spec.ts",
    ],
  },

  // 先生がたどる道すじを、先生が使う OS で。
  "user-journeys": {
    systems: ["macos", "windows"],
    only: [
      "ai-pdf-attachment.spec.ts",
      "apparatus.spec.ts",
      "box-design.spec.ts",
      "chemical-insertion.spec.ts",
      "crash-reporting-opt-out.spec.ts",
      "crash-reporting.spec.ts",
      "local-crash-records.spec.ts",
      "main-user-journey.spec.ts",
      "menu-roles.spec.ts",
      "new-material-destination.spec.ts",
      "pdf-export-failure-notice.spec.ts",
      "pdf-import.spec.ts",
      "pdf-missing-application-font.spec.ts",
      "problem-library-insert.spec.ts",
      "renderer-crash-recovery.spec.ts",
      "selection-direction.spec.ts",
      "shape-drag-undo.spec.ts",
      "shape-selection-pdf.spec.ts",
      "shared-stop-keeps-material.spec.ts",
      "shared-updated-time.spec.ts",
      "split-box-arrow-keys.spec.ts",
      "text-after-figure-click.spec.ts",
      "tikz.spec.ts",
      "unanchored-figure-beside-solution.spec.ts",
      "whiteboard-region.spec.ts",
      "workspace-search-links.spec.ts",
    ],
    also: {
      "clipboard-routing.spec.ts": "all",
      // ⌃ と ⌘ が別のキーなのは macOS だけ。
      "math-shortcut-type-ahead.spec.ts": ["Control shortcuts reach math on macOS"],
      // macOS のメニューは、画面より先に ⌘Z や ⌘C を受け取る。
      "undo-menu.spec.ts": "all",
    },
  },

  // 書体・クリップボード・TeX の表示は、Windows で中身が変わる。
  "windows-native": {
    systems: ["windows"],
    only: ["font-size-copy-pages.spec.ts", "font-size.spec.ts", "spreadsheet-paste.spec.ts"],
    also: {
      "empty-line-font-size.spec.ts": "all",
      "font-format-roundtrip.spec.ts": "all",
      "math-preamble-packages.spec.ts": "all",
      "pocket-shared-table.spec.ts": "all",
      "pocket.spec.ts": ["table pocket copies", "customised inner borders"],
      "problem-display.spec.ts": "all",
      "whiteboard-image-save.spec.ts": "all",
    },
  },

  // 配布物に入れる AI の実行環境そのもので。
  "sigma-ai-package": {
    systems: ["macos", "windows"],
    also: { "sigma-ai.spec.ts": ["the built-in AI edits through", "concurrent edit"] },
  },

  // LuaLaTeX を入れたジョブで。
  "tex-export-lualatex": {
    systems: ["linux"],
    also: { "tex-export.spec.ts": ["LuaLaTeX compiles"] },
  },
};

/** CI では流さないと決めた試験と、その理由。`title` は題の一部で、無ければファイルごと。 */
export const NOT_RUN_IN_CI: readonly { file: string; title?: string; reason: string }[] = [
  {
    file: "pdf-export-benchmark.spec.ts",
    reason: "PDF を作る速さを、手元の Mac で測るため (docs/pdf-export-performance.md)。CI のマシンの速さは毎回違う",
  },
  {
    file: "pdf-speed-benchmark.spec.ts",
    reason: "PDF を作る速さを、手元の Mac で測るため (docs/pdf-export-performance.md)。CI のマシンの速さは毎回違う",
  },
  {
    file: "pdf-import.spec.ts",
    title: "a real PDF given by SIGMA_PDF_IMPORT_FILE",
    reason: "手元にある本物の教材の PDF で確かめるため。著作権があり、リポジトリに置けない",
  },
  {
    file: "sigma-ai.spec.ts",
    title: "live: the built-in AI",
    reason: "本物の AI につなぐため。料金がかかり、答えも毎回違う",
  },
  {
    file: "svg-crop-conversion.spec.ts",
    title: "reference SVG converts",
    reason: "手元にある本物の教材で確かめるため。リポジトリに置けない",
  },
  {
    file: "svg-to-sigma.spec.ts",
    title: "reference SVG converts",
    reason: "手元にある本物の教材で確かめるため。リポジトリに置けない",
  },
];

const wholeFilesNotRun = NOT_RUN_IN_CI.filter(({ title }) => !title).map(({ file }) => file);
const takenFiles = Object.values(ELECTRON_TEST_GROUPS).flatMap(({ only = [] }) => only);

/** `file` を流す組。CI で流さないファイルなら空。 */
export function groupsRunning(file: string): { name: string; systems: readonly TestSystem[]; selected: Selected }[] {
  if (wholeFilesNotRun.includes(file)) return [];
  return Object.entries(ELECTRON_TEST_GROUPS).flatMap(([name, { systems, only, also }]) => {
    const all = name === REST ? !takenFiles.includes(file) : only?.includes(file);
    const selected = all ? "all" : also?.[file];
    return selected ? [{ name, systems, selected }] : [];
  });
}

/** `name` の組の試験だけを選ぶ、Playwright の設定。 */
export function selectElectronTests(name: string): { testMatch?: string[]; testIgnore?: string[]; grep?: RegExp } {
  const group = ELECTRON_TEST_GROUPS[name];
  if (!group) {
    throw new Error(`SIGMA_ELECTRON_GROUP の組「${name}」はありません。あるのは: ${Object.keys(ELECTRON_TEST_GROUPS).join(", ")}`);
  }
  const anywhere = (file: string) => `**/${file}`;
  if (name === REST) return { testIgnore: [...takenFiles, ...wholeFilesNotRun].map(anywhere) };
  const chosen: [string, Selected][] = [
    ...(group.only ?? []).map((file): [string, Selected] => [file, "all"]),
    ...Object.entries(group.also ?? {}),
  ];
  const literally = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return {
    testMatch: chosen.map(([file]) => anywhere(file)),
    // Playwright は「ファイルの名前、describe、試験の題」を空白でつないだものと突き合わせる。
    grep: new RegExp(chosen.map(([file, selected]) => (
      `(?:^|\\s)${literally(file)}\\s${selected === "all" ? "" : `.*(?:${selected.map(literally).join("|")})`}`
    )).join("|"), "u"),
  };
}
