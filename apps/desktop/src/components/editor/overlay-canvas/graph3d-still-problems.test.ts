import { describe, expect, it } from "vitest";

import { createTranslator } from "@/lib/i18n";

import { describeGraph3DStillProblems } from "./graph3d-still-problems";

const ja = createTranslator("ja", "shape");
const en = createTranslator("en", "shape");

describe("describeGraph3DStillProblems", () => {
  it("says what is printed in place of a figure that cannot be drawn", () => {
    const [blank] = describeGraph3DStillProblems([{ kind: "tooDense" }], { oldPicture: false }, ja);
    const [old] = describeGraph3DStillProblems([{ kind: "tooDense" }], { oldPicture: true }, ja);
    expect(blank).toContain("空欄");
    expect(old).toContain("前に保存した絵");
  });

  it("names a few parts and counts the rest, in one sentence for each reason", () => {
    const sentences = describeGraph3DStillProblems([
      { kind: "missing", part: "直線", code: "directionVectorZero" },
      ...["球", "円柱", "円錐", "曲面", "平面"].map((part) => ({ kind: "rough" as const, part })),
      { kind: "missing", part: "共通部分", code: "commonPartObjectHasNoSurfaceOrInterior" },
    ], { oldPicture: false }, ja);

    expect(sentences).toHaveLength(3);
    expect(sentences[0]).toContain("「球」・「円柱」・「円錐」ほか2個");
    expect(sentences[1]).toContain("「直線」");
    expect(sentences[1]).toContain(ja("graph3dError.directionVectorZero"));
    expect(sentences[2]).not.toContain("{{");
  });

  it("is translated", () => {
    expect(describeGraph3DStillProblems([
      { kind: "rough", part: "Ball" },
      { kind: "rough", part: "Cone" },
      { kind: "missing", part: "Line" },
      { kind: "failed" },
    ], { oldPicture: false }, en).join(" ")).not.toMatch(/graph3d|\{\{|[ぁ-ん]/);
  });
});
