import nextVitals from "eslint-config-next/core-web-vitals";
import nextTypescript from "eslint-config-next/typescript";
import { fixupConfigRules } from "@eslint/compat";
import css from "@eslint/css";
import { readFileSync } from "node:fs";
import designSystem, { componentRules, errorRules, valueRules } from "./eslint/design-system.mjs";

// JS / TS だけに掛ける設定。CSS (@eslint/css) には JS のパーサーと規則を掛けない。
const JS_FILES = ["**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}"];
const isGlobalIgnores = (config) => Object.keys(config).every((key) => key === "ignores" || key === "name");
const scopeToJs = (config) => (config.files || isGlobalIgnores(config) ? config : { ...config, files: JS_FILES });

// ひらがな / カタカナ / CJK 統合漢字。コード中に直書きされた日本語を拾う。
const JAPANESE_CHARACTER = "[\\u3040-\\u309f\\u30a0-\\u30ff\\u4e00-\\u9fff]";
const UNTRANSLATED_JAPANESE_MESSAGE =
  "未翻訳の日本語リテラル。@/lib/i18n の t() 経由にするか、翻訳対象外なら対象パスから外す";

const noUntranslatedJapaneseLiteral = [
  "error",
  { selector: `Literal[value=/${JAPANESE_CHARACTER}/]`, message: UNTRANSLATED_JAPANESE_MESSAGE },
  { selector: `TemplateElement[value.raw=/${JAPANESE_CHARACTER}/]`, message: UNTRANSLATED_JAPANESE_MESSAGE },
  { selector: `JSXText[value=/${JAPANESE_CHARACTER}/]`, message: UNTRANSLATED_JAPANESE_MESSAGE },
];

/**
 * 値の規則 (色・余白・角丸・文字の大きさ・影・重なり順) から外すファイル。教材の中身 (紙面の色や組版) だけを描くと
 * 確かめたものを1つずつ書き、理由を付ける。フォルダごとには外さないので、新しく足したファイルは検査される側になる。
 * CSS は値の定義だけのファイル (:root に --doc-* を書くだけ) を外し、それを var() で読むルールの側は検査する。外した CSS には
 * かわりに design-system/document-value を掛け、定義だけであることと、名前と値が記録 (document-values.json) にあるものだけかを見る。
 * JS・TS のファイルに操作の要素 (ボタン・入力・イベントの処理など) やアプリの文言 (i18n) が入っていないことは、
 * scripts/design-baseline.test.mjs が確かめる。操作のUIを足すときは、別のコンポーネントのファイルに分ける。
 */
export const DOCUMENT_CONTENT_FILES = [
  {
    file: "src/app/document-surface-values.css",
    reason: "教材の紙面の値 (色・余白・角丸・文字の大きさ・影) を :root の --doc-* に定義するだけのファイル。読む側の document-surface.css は検査する",
  },
  {
    file: "src/features/rendering/adapters/react/OverlayTableStaticView.tsx",
    reason: "教材の表を印刷・書き出しと同じ組版で描く静的な表示。増減表の矢印と値の間隔は教材の表の値",
  },
];

/**
 * 教材の紙面の値の記録。値の定義のファイルごとに、`--doc-*`・`--shadow-doc-*` の名前と値を持つ。
 * 記録に無い定義は直書きの値と同じに落ち、記録を増やすと design:check が base と比べて落とす (DESIGN.md > Checks)。
 */
export const DOCUMENT_VALUES = JSON.parse(readFileSync(new URL("./document-values.json", import.meta.url), "utf8"));

const eslintConfig = [
  // Next's React rules still use context methods removed by ESLint 10.
  ...fixupConfigRules([...nextVitals, ...nextTypescript]).map(scopeToJs),
  {
    ignores: [
      ".next/**",
      ".next-electron/**",
      "node_modules/**",
      "coverage/**",
      "dist/**",
      "dist-electron/**",
      "dist-cli/**",
      "release/**",
      "build/**",
      // 計測用ビルドの退避先とレポート出力先 (どちらもビルド成果物 / 生成物)。
      "perf-out/**",
      "perf-reports/**",
    ],
  },
  {
    // OSネイティブダイアログ禁止 (DESIGN.md > Components > Dialogs)。
    // 確認・入力・通知はアプリ内ダイアログコンポーネントで表示する。
    // OSファイルピッカー (dialog.showOpenDialog / showSaveDialog) だけが例外。
    files: JS_FILES,
    plugins: { "design-system": designSystem },
    rules: {
      "no-alert": "error",
      // OSが描くドロップダウン・カラーパネル・日付ピッカー禁止 (DESIGN.md > Components > Selects And Pickers)。
      // no-restricted-syntax は下の日本語検出が同じ規則名で上書きするので、専用の規則で止める。
      "design-system/no-os-picker": "error",
      // design-system の規則を止めるコメントには理由を求める。design-system の規則が走るファイルにはすべて掛ける。
      "design-system/explained-exception": "error",
      "no-restricted-properties": [
        "error",
        {
          object: "dialog",
          property: "showMessageBox",
          message: "OSダイアログは使わない。アプリ内ダイアログUIへ (DESIGN.md > Dialogs)",
        },
        {
          object: "dialog",
          property: "showErrorBox",
          message: "OSダイアログは使わない。アプリ内ダイアログUIへ (DESIGN.md > Dialogs)",
        },
      ],
    },
  },
  ...designSystemConfigs(),
  {
    // 未翻訳の日本語検出。編集時の即時フィードバック用に renderer / Electron の
    // ランタイム全体へ適用する。文脈を判定できる網羅的なゲートは Vitest 側。
    files: [
      "src/**/*.ts",
      "src/**/*.tsx",
      "electron/**/*.ts",
      "electron/**/*.tsx",
    ],
    ignores: [
      // 辞書そのものは翻訳データ。英語辞書にも言語名の endonym (「日本語」) が入る。
      "src/lib/i18n/dictionaries/**",
      // テストは期待値として ja / en 双方の文言を直接書く。
      "**/*.test.ts",
      "**/*.test.tsx",
      "**/*.spec.ts",
      "**/*.spec.tsx",
      // 教材文法・外部形式の照合トークンと、日本語を含む安定サンプル。
      "src/lib/heading-numbering.ts",
      "src/lib/tex-command-reference.ts",
      "src/lib/tex-environment-examples.ts",
      "src/lib/tex-import.ts",
      "src/lib/inline-math-symbol-buttons.ts",
      // OSフォント名、永続化互換値、教材内容・二言語検索語。
      "src/components/editor/editor-shell/constants.ts",
      "src/components/editor/editor-shell/material-metadata-draft.ts",
      "src/components/editor/materials/MaterialEditSurface.tsx",
      "src/components/editor/page-canvas/popover-anchors.ts",
      "src/lib/document-title.ts",
      "src/app/layout.tsx",
      // AI/MCP向けプロンプト・ツール契約・照合語彙。ユーザー可視UIは含めない。
      "src/lib/ai/sigma-doc-agent-tools.ts",
      "src/lib/ai/comment-mention.ts",
      "src/lib/ai/ai-rejection-prompt.ts",
      "src/lib/ai/applied-document-diff.ts",
      "src/lib/ai/ai-edit-attachment-names.ts",
      "src/lib/ai/ai-edit-reference.ts",
      "src/lib/ai/sigma-doc-edit-schema.ts",
      "electron/ai-skill-draft.ts",
      "electron/ai-edit.ts",
      // ひな形が教材へ書き込む図形名・共通部分名。作者がその場で書き換える教材の中身。
      "src/features/drawing/graph3d-presets.ts",
      // 公式テンプレート。参考書・入試の紙面を写した教材の中身と、その題名 (新しい教材の題名になる)。
      "src/lib/official-templates/**",
      // 教材へ挿入する記号、未使用の互換ラベル、開発者向け不変条件、モデルへの検証文。
      "src/components/editor/TextFlowEditor.tsx",
      "src/features/document/application/line-height.ts",
      "src/features/editor-state/react.tsx",
      "src/lib/document-tree.ts",
      // 別プロセス間の機械契約と開発者向け運用ログ。Vitest側では値単位で監査する。
      "electron/ai-edit-run-context.ts",
      "electron/ai-render-bridge.ts",
      "electron/main.ts",
      "electron/ipc/ai-edit.ts",
      // 保存される日本語既定名と提案summary、索引ログ、開発時invariantを含む。
      // Vitest側の INTENTIONAL_RUNTIME_JAPANESE がパス+値の組み合わせで限定監査する。
      "electron/local-sigma-doc-proposal-store.ts",
      "electron/local-sigma-doc-store.ts",
      "electron/local-library-record.ts",
      "electron/local-document-reconciler.ts",
    ],
    rules: {
      "no-restricted-syntax": noUntranslatedJapaneseLiteral,
    },
  },
  {
    // Hidden PDF worker windows run in parallel with IPC capture; disallow floating Promises
    // so aborting export can never leak an unhandledRejection into the Electron main process.
    files: ["electron/pdf-output-session.ts"],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      "@typescript-eslint/no-floating-promises": "error",
    },
  },
];

export default eslintConfig;

/**
 * デザインの決まり (DESIGN.md) の検査。すでにある違反は eslint-suppressions.json に記録してあり、
 * 新しく増えた違反だけが落ちる。手順は DESIGN.md > Checks。
 */
function designSystemConfigs() {
  // UI のコードが置かれうる src 以下の JS・TS。値の規則も部品の規則も、拡張子によらずそろえて掛ける
  // (.ts・.js の CSS.registerProperty も、.jsx の style={{…}} も同じ決まりで見る)。
  const uiSourceFiles = ["src/**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}"];
  // テストは、期待値や入力として直書きの値や素の要素を書く (色の変換の期待値、素のボタンを描いて確かめるなど) ので掛けない。
  const testFiles = ["**/*.test.*", "**/*.spec.*"];
  const documentContentFiles = DOCUMENT_CONTENT_FILES.map(({ file }) => file);
  const documentValueFiles = documentContentFiles.filter((file) => file.endsWith(".css"));
  return [
    {
      files: ["src/**/*.css"],
      // 教材の中身を描くファイルには、アプリのUIの決まりを持ち込まない (DESIGN.md > Do's and Don'ts)。一覧と理由は DOCUMENT_CONTENT_FILES。
      ignores: documentContentFiles,
      language: "css/css",
      plugins: { css, "design-system": designSystem },
      rules: { ...errorRules(valueRules), "design-system/closable-tab": "error", "design-system/floating-radius": "error", "design-system/focus-ring": "error", "design-system/explained-exception": "error" },
    },
    {
      // 教材の紙面の値を定義するだけのファイル。値の規則のかわりに、:root の --doc-* の定義だけで、名前と値が記録にあるものだけかを見る。
      files: documentValueFiles,
      language: "css/css",
      plugins: { css, "design-system": designSystem },
      rules: { "design-system/explained-exception": "error" },
    },
    ...documentValueFiles.map((file) => ({
      files: [file],
      rules: { "design-system/document-value": ["error", { recorded: DOCUMENT_VALUES[file] ?? {} }] },
    })),
    {
      // 教材の紙面の太さ (見出し・問題番号・囲み枠の題) は組版で決めた値で、画面の文字の2段階 (400・650) に寄せると紙面と PDF の見た目が変わる。
      files: ["src/app/document-surface.css"],
      rules: { "design-system/font-weight-scale": "off" },
    },
    {
      // トークンを定義する場所。:root のカスタムプロパティにだけ色の値を書いてよい。
      files: ["src/app/styles/controls.css", "src/app/palette.css"],
      rules: { "design-system/color-token": ["error", { allowRootTokens: true }] },
    },
    {
      // JSX の style={{…}} と CSS.registerProperty の初期値も、CSS と同じ値の決まりで見る。
      // 教材の中身だけを描くと確かめたファイル (DOCUMENT_CONTENT_FILES) は対象にしない。
      files: uiSourceFiles,
      ignores: [...testFiles, ...documentContentFiles],
      plugins: { "design-system": designSystem },
      rules: { ...errorRules(valueRules), "design-system/icon-scale": "error" },
    },
    {
      // 共通部品で組むUI。components/ui/ は共通部品そのものなので対象にしない。
      files: uiSourceFiles,
      ignores: [...testFiles, "src/components/ui/**"],
      plugins: { "design-system": designSystem },
      rules: errorRules(Object.fromEntries(Object.entries(componentRules).filter(([name]) => name !== "no-os-picker"))),
    },
  ];
}
