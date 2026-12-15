import { describe, expect, it } from "vitest";

import { createTranslator } from "@/lib/i18n";

import { describeGraph3DStillProblems } from "./graph3d-still-problems";

const ja = createTranslator("ja", "shape");
const en = createTranslator("en", "shape");

describe("describeGraph3DStillProblems", () => {
  it("says what is printed in place of a figure that cannot be drawn", () => {
    const [blank] = describeGraph3DStillProblems([{ kind: "tooDense" }], { keptPicture: null, redrawnBy: "selecting" }, ja);
    const [older] = describeGraph3DStillProblems([{ kind: "tooDense" }], { keptPicture: "older", redrawnBy: "changing" }, ja);
    expect(blank).toContain("空欄");
    expect(older).toContain("前に保存した絵を使っています");
    expect(blank).toContain("図を選ぶと");
    // Selecting a figure leaves the picture it has as it is.
    expect(older).toContain("図を変えると");
  });

  it("names a few parts and counts the rest, in one sentence for each reason", () => {
    const sentences = describeGraph3DStillProblems([
      { kind: "missing", part: "直線", code: "directionVectorZero" },
      ...["球", "円柱", "円錐", "曲面", "平面"].map((part) => ({ kind: "rough" as const, part })),
      { kind: "missing", part: "共通部分", code: "commonPartObjectHasNoSurfaceOrInterior" },
    ], { keptPicture: null, redrawnBy: "selecting" }, ja);

    expect(sentences).toHaveLength(3);
    expect(sentences[0]).toContain("「球」・「円柱」・「円錐」ほか2個");
    expect(sentences[1]).toContain("「直線」");
    expect(sentences[1]).toContain(ja("graph3dError.directionVectorZero"));
    expect(sentences[2]).not.toContain("{{");
  });

  it("does not call a part nothing is seen of impossible to draw", () => {
    const [sentence, ...others] = describeGraph3DStillProblems([
      { kind: "unseen", part: "球" },
      { kind: "unseen", part: "曲面" },
    ], { keptPicture: null, redrawnBy: "selecting" }, ja);
    expect(others).toEqual([]);
    expect(sentence).toContain("「球」・「曲面」は、何も写っていません");
    expect(sentence).toContain("式に合う点が範囲の中に無いか、小さすぎて");
  });

  // Selecting the figure leaves such a picture as it is.
  it("neither sends the author to a figure whose picture may be the right one, nor says a part is left out of it", () => {
    const problems = [
      { kind: "tooDense" }, { kind: "failed" },
      { kind: "missing", part: "球", code: "directionVectorZero" }, { kind: "unseen", part: "曲面" },
    ] as const;
    const japanese = describeGraph3DStillProblems(problems, { keptPicture: "undated", redrawnBy: null }, ja);
    const english = describeGraph3DStillProblems(problems, { keptPicture: "undated", redrawnBy: null }, en);
    expect([japanese, english]).toEqual([expect.objectContaining({ length: 4 }), expect.objectContaining({ length: 4 })]);
    for (const sentence of japanese) {
      expect(sentence).toContain("前に保存した絵を使っています");
      expect(sentence).not.toMatch(/選[ぶん]|描かれていません|写っていません/);
    }
    for (const sentence of english) {
      expect(sentence).toContain("it still shows an earlier picture");
      expect(sentence).not.toMatch(/select|editor|missing/i);
    }
  });

  it("does not send the author to a figure that would keep its picture", () => {
    for (const t of [ja, en]) {
      const told = (redrawnBy: "selecting" | "changing" | null) => describeGraph3DStillProblems(
        [{ kind: "rough", part: "球" }], { keptPicture: null, redrawnBy }, t,
      );
      expect(told(null)).toHaveLength(1);
      expect(told(null)[0]).toContain("球");
      const told0 = `${told(null)[0]}${t === en ? " " : ""}`;
      expect(told("selecting")[0]).toBe(`${told0}${t("graph3dStill.redraw")}`);
      expect(told("changing")[0]).toBe(`${told0}${t("graph3dStill.redrawChanged")}`);
    }
  });

  it.each([null, "older", "undated"] as const)("is translated (picture kept: %s)", (keptPicture) => {
    expect(describeGraph3DStillProblems([
      { kind: "rough", part: "Ball" },
      { kind: "rough", part: "Cone" },
      { kind: "missing", part: "Line" },
      { kind: "unseen", part: "Speck" },
      { kind: "failed" },
    ], { keptPicture, redrawnBy: keptPicture === null ? "selecting" : keptPicture === "older" ? "changing" : null }, en).join(" ")).not.toMatch(/graph3d|\{\{|[ぁ-ん]/);
  });
});
