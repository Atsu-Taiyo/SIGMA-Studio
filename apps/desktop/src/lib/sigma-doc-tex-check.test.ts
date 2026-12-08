import { describe, expect, it } from "vitest";

import { sampleDocument } from "@/lib/sample-document";
import { createTexCheck, getDocumentIssues, getWriteIssues, getWrittenTexIssues, parseSigmaDocument } from "@/lib/sigma-doc-schema";
import type { SigmaDocument } from "@/types/sigma-doc";

import { PREAMBLE, PREAMBLE_TEX } from "../../tests/helpers/math-tex-drawability";

function documentWith(formulas: Record<string, string>, texPreamble?: string): SigmaDocument {
  return parseSigmaDocument({
    ...structuredClone(sampleDocument),
    metadata: { ...sampleDocument.metadata, ...(texPreamble ? { texPreamble } : {}) },
    content: Object.entries(formulas).map(([id, tex], index) => ({
      id: `p_${index}`, type: "paragraph",
      children: [{ type: "text", text: "式 " }, { type: "mathInline", id, tex, display: "inline" }],
    })),
  });
}

describe("checking the TeX a write adds or changes", () => {
  const before = documentWith({ m_old: String.raw`x=1\tag{1}` });

  it("does not refuse a formula that was already there, even under a new ID", () => {
    const check = createTexCheck(before);
    expect(getWrittenTexIssues(String.raw`x=1\tag{1}`, "m_old", check)).toEqual([]);
    expect(getWrittenTexIssues(String.raw`x=1\tag{1}`, "m_renamed", check)).toEqual([]);
  });

  it("refuses a new or changed formula the screen cannot draw, and accepts a fix that draws", () => {
    const check = createTexCheck(before);
    expect(getWrittenTexIssues(String.raw`x=1\label{a}`, "m_old", check).join()).toContain("\\label");
    expect(getWrittenTexIssues(String.raw`x=1 \quad \cdots\cdots ①`, "m_old", check)).toEqual([]);
  });

  it("checks with the material's preamble macros", () => {
    expect(getWrittenTexIssues(PREAMBLE_TEX, "m_new", createTexCheck(documentWith({}, PREAMBLE)))).toEqual([]);
    expect(getWrittenTexIssues(PREAMBLE_TEX, "m_new", createTexCheck(documentWith({})))).not.toEqual([]);
  });

  it("keeps formulas from before the write out of the issues that stop it, and lists them separately", () => {
    const after = documentWith({ m_old: String.raw`x=1\tag{1}`, m_new: String.raw`\nCr{5}{2}` });
    const report = getWriteIssues(after, createTexCheck(after, [before]));
    expect(report.issues).toHaveLength(1);
    expect(report.issues[0]).toContain("m_new");
    expect(report.existingTexIssues).toHaveLength(1);
    expect(report.existingTexIssues[0]).toContain("m_old");
    // 保存済みの教材の検査は、前からある式も含めてすべて挙げる。
    expect(getDocumentIssues(after)).toHaveLength(2);
  });
});
