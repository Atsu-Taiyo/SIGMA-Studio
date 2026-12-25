import { describe, expect, it } from "vitest";

import { createTranslator } from "@/lib/i18n";

import { OPTIONAL_PROBLEM_AREAS } from "./problem-area-model";
import { problemAreaMenuLabel } from "./problem-area-view";

describe("problem area names in the context menu", () => {
  it.each([
    ["ja", ["コメント欄を追加", "解答を追加"]],
    ["en", ["Add Comment area", "Add Answer"]],
  ] as const)("never reads like the add-comment item of the same menu (%s)", (locale, expected) => {
    const t = createTranslator(locale, "editor");
    const items = OPTIONAL_PROBLEM_AREAS.map((area) => (
      t("pageMenu.addArea", { replace: { area: problemAreaMenuLabel(area, t) } })
    ));
    expect(items).toEqual(expected);
    const addComment = [t("pageCanvas.addComment"), t("comment.addComment")].map((label) => label.toLowerCase());
    expect(items.filter((item) => addComment.includes(item.toLowerCase()))).toEqual([]);
  });
});
