import { readFile } from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import { TEX_BODY_FONT_FAMILY } from "@/features/document";
import { buildMcpEditInvariantGuidance, buildMcpEditPrompt, buildMcpEditTurnPrompt } from "@/lib/ai/mcp-edit-prompt";
import { createTranslator } from "@/lib/i18n";
import { materialDesign as en } from "@/lib/i18n/dictionaries/en/material-design";
import { materialDesign as ja } from "@/lib/i18n/dictionaries/ja/material-design";
import { DESIGN_LIMITS } from "./design-report";
import { TEXTBOOK_SIZES } from "./local-typography";
import { readSkill } from "./skill";

it("gives the CLI manual and SIGMA AI the same guide, once each", async () => {
  const manual = await readSkill();
  expect(manual.split(ja)).toHaveLength(2);
  expect(manual).not.toContain("<!-- material-design -->");
  // The manual opens with it: a reader who stops early has still seen it.
  expect(manual.indexOf(ja)).toBeLessThan(300);
  // A pasted copy would go stale.
  expect(await readFile(path.join(__dirname, "skill", "SKILL.md"), "utf8")).not.toContain("### 書体と大きさ");
  for (const [locale, guide] of [["ja", ja], ["en", en]] as const) {
    const turn = { instruction: "x", fileId: "f" };
    const first = {
      claude: buildMcpEditPrompt({ locale, provider: "claude", ...turn }),
      antigravity: buildMcpEditPrompt({ locale, provider: "antigravity", ...turn }),
      sigma: buildMcpEditPrompt({ locale, provider: "sigma", ...turn }),
      // Codex gets the guidance as developer instructions when its thread starts.
      codex: buildMcpEditInvariantGuidance(createTranslator(locale, "prompt")) + buildMcpEditTurnPrompt("codex", turn, locale),
    };
    for (const [provider, prompt] of Object.entries(first)) expect(prompt.split(guide), `${provider} / ${locale}`).toHaveLength(2);
  }
});

it("states the numbers the review counts and the textbook preset sets", () => {
  const { title, heading, body, running } = TEXTBOOK_SIZES;
  for (const guide of [ja, en]) {
    expect(guide.split("\n").length).toBeLessThanOrEqual(60);
    for (const size of [title, heading, body, running]) expect(guide).toContain(`${size}pt`);
    expect(guide).toContain(TEX_BODY_FONT_FAMILY);
  }
  expect(ja).toContain(`この${DESIGN_LIMITS.families}種類で組む`);
  expect(ja).toContain(`${DESIGN_LIMITS.sizes}段階まで`);
  expect(ja).toContain(`1ページに${DESIGN_LIMITS.boxesPerPage}つまで`);
  expect(ja).toContain(`spaceAfterPx の${DESIGN_LIMITS.spacings}種類だけ`);
  expect(ja).toContain(`${DESIGN_LIMITS.colors}色まで`);
  expect(en).toContain("At most four sizes");
  expect(en).toContain(`At most ${DESIGN_LIMITS.boxesPerPage} per page`);
  expect(en).toContain(`up to ${DESIGN_LIMITS.colors} colors`);
  // The two languages list the same rules.
  const shape = (guide: string) => guide.split("\n").map(line => /^(#+|-)/u.exec(line)?.[0] ?? "");
  expect(shape(en)).toEqual(shape(ja));
});

it("collects answers for practice, and allows them below the question in material that explains", () => {
  const section = (guide: string, heading: string) => guide.split(`### ${heading}\n`)[1].split("\n###")[0];
  const answersJa = section(ja, "解答の場所"), answersEn = section(en, "Where answers go");
  expect(answersJa).toContain("問題演習が中心の教材は、解答をすべての問題のあとにまとめる");
  expect(answersJa).toMatch(/解説中心の教材.*solution に入れ、問題のすぐ下に置いてよい/u);
  expect(answersEn).toContain("In material mainly for practice, collect the answers after the last problem");
  expect(answersEn).toMatch(/mainly for reading and learning.*may go right below each question/u);
  // An answer below its question still needs the frame that shows where the question ends.
  expect(section(ja, "枠")).toContain('解答が問題の直後に来るときは、問題を problem の `frame:{"enabled":true}` で必ず囲み');
  expect(section(en, "Boxes")).toContain("always frame the problem with its `frame:{\"enabled\":true}`");
});
