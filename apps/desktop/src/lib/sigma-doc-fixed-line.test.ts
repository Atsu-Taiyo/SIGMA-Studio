import { describe, expect, it } from "vitest";

import {
  fixedLineMatchesContent,
  mergeEntity3,
  normalizeFixedLine,
  splitAtFixedLineStarts,
  type FixedLine,
  type InlineNode,
  type ParagraphNode,
  type ProblemNode,
  type SigmaDocument,
} from "@/features/document";
import { releaseEditedFixedLines } from "@/features/text-editing";

import { mergeExternalDocumentChange } from "./document-block-merge";
import { ensurePageLayout } from "./page-layout";
import { parseSigmaDocument } from "./sigma-doc-schema";
import { areStructurallyEqual } from "./structural-equality";

/** 3 行の段落: "一二三四" | "五六七八" | "九十" + 数式。長さは 11。 */
const LINES: FixedLine["lines"] = [
  { start: 0, page: 0, baselinePx: 20 },
  { start: 4, page: 0, baselinePx: 50.5 },
  { start: 8, page: 1, column: 1, baselinePx: 12.25 },
];
const MATH: InlineNode = { type: "mathInline", id: "m1", tex: "x^2", display: "inline" };
const text = (value: string): InlineNode => ({ type: "text", text: value });

function fixedParagraph(children: InlineNode[] = [text("一二三四五六七八九十"), MATH], fixedLine: FixedLine | undefined = { length: 11, lines: LINES }): ParagraphNode {
  return { type: "paragraph", id: "p", children, ...(fixedLine ? { fixedLine } : {}) };
}

function documentWith(prompt: ParagraphNode[], version: "2.0" | "2.1" = "2.0"): SigmaDocument {
  const problem = { type: "problem", id: "q", tags: [], lead: [], prompt, hints: [], solution: [] } as unknown as ProblemNode;
  return ensurePageLayout({
    version,
    docId: "doc_fixed",
    metadata: { title: "fixed", styleUnits: { fontSize: "pt" } },
    content: [problem, { type: "paragraph", id: "outside", children: [text("外")] }],
    outputProfiles: { student: {}, teacher: {}, answerBook: {} },
  } as SigmaDocument);
}

const promptOf = (document: SigmaDocument) => (document.content[0] as ProblemNode).prompt as ParagraphNode[];

/** 残った固定はどれも中身と合い、形も正しい (崩れた形が残っていない)。 */
function expectWellFormed(document: SigmaDocument) {
  for (const block of promptOf(document)) {
    if (!block.fixedLine) continue;
    expect(normalizeFixedLine(block.fixedLine)).toEqual(block.fixedLine);
    expect(fixedLineMatchesContent(block.fixedLine, block.children)).toBe(true);
  }
}

describe("fixed lines in the saved document", () => {
  it("keeps the form through parse and save, rounding the baseline to 1/1024 px", () => {
    const parsed = parseSigmaDocument(documentWith([fixedParagraph(undefined, { length: 11, lines: [{ ...LINES[0], baselinePx: 20.00001 }, LINES[1], LINES[2]] })]));
    expect(promptOf(parsed)[0].fixedLine).toEqual({ length: 11, lines: LINES });
  });

  it("makes a document with a fixed line 2.1, and leaves one without it at its version", () => {
    expect(parseSigmaDocument(documentWith([fixedParagraph()])).version).toBe("2.1");
    expect(parseSigmaDocument(documentWith([fixedParagraph(undefined, null as never)])).version).toBe("2.0");
  });

  it.each([
    ["the first line not at 0", { length: 11, lines: [{ ...LINES[1] }] }],
    ["starts that do not increase", { length: 11, lines: [LINES[0], LINES[1], { ...LINES[2], start: 4 }] }],
    ["a start at or past the end", { length: 11, lines: [LINES[0], { ...LINES[1], start: 11 }] }],
    ["no lines", { length: 11, lines: [] }],
    ["a non-integer page", { length: 11, lines: [{ ...LINES[0], page: 0.5 }] }],
    ["a missing baseline", { length: 11, lines: [{ start: 0, page: 0 }] }],
    ["the old single-line form", { page: 0, baselinePx: 20 }],
  ])("drops %s and opens the paragraph as an ordinary one", (_label, fixedLine) => {
    const parsed = parseSigmaDocument(documentWith([fixedParagraph(undefined, fixedLine as FixedLine)]));
    expect(promptOf(parsed)[0].fixedLine).toBeUndefined();
    expect(promptOf(parsed)[0].children).toHaveLength(2);
  });

  it("drops a fixed line whose recorded length no longer matches the text", () => {
    const parsed = parseSigmaDocument(documentWith([fixedParagraph([text("一二三四五六七八九十十"), MATH])]));
    expect(promptOf(parsed)[0].fixedLine).toBeUndefined();
  });

  it("counts characters by code point and a formula as one", () => {
    const children = [text("𠀋あ"), MATH, text("い")];
    const parsed = parseSigmaDocument(documentWith([fixedParagraph(children, { length: 4, lines: [LINES[0], { ...LINES[1], start: 2 }] })]));
    expect(promptOf(parsed)[0].fixedLine?.length).toBe(4);
    expect(splitAtFixedLineStarts(children, promptOf(parsed)[0].fixedLine)).toEqual([[text("𠀋あ")], [MATH, text("い")]]);
  });

  it("splits the text at the line starts without changing it", () => {
    const segments = splitAtFixedLineStarts(fixedParagraph().children, { length: 11, lines: LINES });
    expect(segments).toEqual([[text("一二三四")], [text("五六七八")], [text("九十"), MATH]]);
    expect(segments.flat().map((node) => node.type === "text" ? node.text : "$").join("")).toBe("一二三四五六七八九十$");
  });
});

describe("fixed lines under concurrent edits", () => {
  const base = parseSigmaDocument(documentWith([fixedParagraph()]));
  /** 編集面の編集: 本文を直すと、直した行から後ろの固定が外れる (`releaseEditedFixedLines`)。 */
  const edit = (document: SigmaDocument, children: InlineNode[]): SigmaDocument => {
    const problem = document.content[0] as ProblemNode;
    const next = { ...problem, prompt: [{ ...problem.prompt[0], children }] } as ProblemNode;
    return { ...document, content: [releaseEditedFixedLines(problem, next, areStructurallyEqual), ...document.content.slice(1)] };
  };
  const mergeAndParse = (ours: SigmaDocument, theirs: SigmaDocument) => {
    const external = mergeExternalDocumentChange(base, ours, theirs, { resolution: "merge-both" });
    if (!external.ok) throw new Error("merge failed");
    return { external: parseSigmaDocument(external.merged), entity: parseSigmaDocument(mergeEntity3(base, ours, theirs).value) };
  };

  it("leaves no fixed line when one side edits the first line and the other keeps the fixed lines", () => {
    const ours = edit(base, [text("一X二三四五六七八九十"), MATH]);
    expect(promptOf(ours)[0].fixedLine).toBeUndefined();
    const theirs = { ...base, content: [...base.content.slice(0, 1), { type: "paragraph", id: "outside", children: [text("外側")] }] } as SigmaDocument;
    for (const merged of Object.values(mergeAndParse(ours, theirs))) {
      expect(promptOf(merged)[0].fixedLine).toBeUndefined();
      expect(promptOf(merged)[0].children[0]).toEqual(text("一X二三四五六七八九十"));
      expectWellFormed(merged);
    }
  });

  it("keeps only the lines before the edit when one side edits a later line and the other keeps them", () => {
    const ours = edit(base, [text("一二三四五六七八九X十"), MATH]);
    for (const merged of Object.values(mergeAndParse(ours, base))) {
      expect(promptOf(merged)[0].fixedLine).toEqual({ length: 12, lines: LINES.slice(0, 2) });
      expectWellFormed(merged);
    }
  });

  it("drops the fixed lines when both sides edit the text (the merged text matches neither length)", () => {
    const ours = edit(base, [text("一二三四五六七八九X十"), MATH]);
    const theirs = edit(base, [text("一二三四五Y六七八九十"), MATH]);
    for (const merged of Object.values(mergeAndParse(ours, theirs))) {
      expect(promptOf(merged)[0].children[0]).toEqual(text("一二三四五Y六七八九X十"));
      expect(promptOf(merged)[0].fixedLine).toBeUndefined();
      expectWellFormed(merged);
    }
  });

  it("drops the fixed lines when a side changed the text without releasing them", () => {
    const theirs = { ...base, content: [{ ...base.content[0], prompt: [fixedParagraph([text("一二三四五六七八九十と追記"), MATH])] }, ...base.content.slice(1)] } as SigmaDocument;
    for (const merged of Object.values(mergeAndParse(base, theirs))) {
      expect(promptOf(merged)[0].fixedLine).toBeUndefined();
      expectWellFormed(merged);
    }
  });
});
