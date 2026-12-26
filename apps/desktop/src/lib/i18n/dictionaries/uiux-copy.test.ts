import { expect, it } from "vitest";
import { createTranslator } from "@/lib/i18n";

it.each([
  ["ja", "作成して開く", "作成のみ", "sigmaファイル"],
  ["en", "Create and open", "Create only", "sigma file"],
] as const)("keeps the %s workspace actions and the name of the material file in sync", (locale, createOpen, createOnly, fileName) => {
  const workspace = createTranslator(locale, "workspace");
  const chrome = createTranslator(locale, "chrome");
  expect(workspace("action.createAndOpen")).toBe(createOpen);
  expect(workspace("action.createOnly")).toBe(createOnly);
  expect(chrome("transfer.output.sigma")).toBe(fileName);
  expect(chrome("transfer.import.sigma")).toBe(fileName);
});
