import { expect, it } from "vitest";
import { createTranslator } from "@/lib/i18n";

it("explains an undrawable formula in both app languages", () => {
  expect(createTranslator("ja", "chrome")("collaboration.sync.undrawableFormula"))
    .toBe("編集後の教材に、アプリで描画できない数式があります。数式をアプリで表示できる形に直して、編集を作り直してください。");
  expect(createTranslator("en", "chrome")("collaboration.sync.undrawableFormula"))
    .toBe("The edited material contains a formula this app cannot render. Fix the formula so it displays in the app, then redo the edit.");
});
