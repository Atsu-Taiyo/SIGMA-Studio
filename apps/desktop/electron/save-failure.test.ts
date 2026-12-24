import { afterEach, describe, expect, it } from "vitest";

import { createTranslator, setAppLocale } from "@/lib/i18n";
import { saveFailureMessage } from "./save-failure";

const failure = (code: string) => Object.assign(new Error(`${code}: open '/Users/someone/data/documents/file_a.tmp'`), { code });

describe("saveFailureMessage", () => {
  afterEach(() => setAppLocale("ja"));

  it.each([
    ["ENOSPC", "saveDiskFull"], ["EACCES", "saveRefused"], ["EPERM", "saveRefused"], ["EROFS", "saveRefused"],
    ["EBUSY", "saveRefused"], ["EIO", "saveFailed"], ["ENOENT", "saveFailed"],
  ] as const)("puts %s into the user's words", (code, key) => {
    for (const locale of ["ja", "en"] as const) {
      setAppLocale(locale);
      expect(saveFailureMessage(failure(code))).toBe(createTranslator(locale, "error")(`electron.storage.${key}`));
    }
  });

  it.each([new SyntaxError("Unexpected token } in JSON"), "disk full", null, undefined])("never repeats %s", (error) => {
    expect(saveFailureMessage(error)).toBe(createTranslator("ja", "error")("electron.storage.saveFailed"));
  });
});
