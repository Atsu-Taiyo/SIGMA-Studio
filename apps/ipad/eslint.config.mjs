// iPad の画面にも、PC と同じデザインの決まりを掛ける (DESIGN.md > Checks)。ESLint は、ファイルにいちばん近い設定を読む。
// `pnpm lint` が、PC のコードと一緒にここも検査する (apps/desktop/scripts/run-eslint.mjs)。
import css from "@eslint/css";
import nextTypescript from "eslint-config-next/typescript";
import designSystem, { componentRules, cssRules, errorRules, jsxValueRules } from "../desktop/eslint/design-system.mjs";

// TSX を読むパーサーも、PC の lint と同じもの。
const { parser } = nextTypescript.find((config) => config.languageOptions?.parser).languageOptions;

export default [
  // ビルドの出力と、期待値や入力として直書きの値を書く試験。
  { ignores: ["Web/**", "DerivedData/**", "build/**", "tests/**"] },
  {
    files: ["**/*.css"],
    language: "css/css",
    plugins: { css, "design-system": designSystem },
    rules: cssRules,
  },
  {
    files: ["**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}"],
    languageOptions: { parser },
    plugins: { "design-system": designSystem },
    rules: { ...jsxValueRules, ...errorRules(componentRules), "design-system/explained-exception": "error" },
  },
];
