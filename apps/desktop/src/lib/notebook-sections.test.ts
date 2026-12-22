import { describe, expect, it } from "vitest";

import { mergeEntity3 } from "@/features/document/application/three-way-merge";
import type { SigmaBlock, SigmaDocument } from "@/features/document";
import { sectionsOf, type PageSectionBlock } from "@/features/document/model/page-section";
import { createAiEditSessionDocumentDraft } from "@/lib/ai/sigma-doc-edit-schema";
import { createInkStroke } from "@/lib/notebook-ink";
import { createBlankDocument } from "./blank-document";
import {
  appendSheet, convertToSections, duplicateSheet, moveSheet, removeSheet, settleNotebookEdit, splitSheet,
} from "./notebook";
import { parseSigmaDocument, recoverSigmaDocument } from "./sigma-doc-schema";

/**
 * SigmaDoc 2.1 の区間 (docs/sigma-doc-schema.md「区間」)。review-sigmadoc-21 §2A・§2B の再現を、
 * 区間の開始要素の形で固定する。所属は本文の並びだけが決めるので、どの結果も正しい分け方になる。
 */
const p = (id: string, text = id): SigmaBlock => ({ type: "paragraph", id, children: [{ type: "text", text }] });
const start = (id: string, background?: PageSectionBlock["background"]): PageSectionBlock =>
  ({ type: "pageSection", id, ...(background && { background }) });
const doc = (content: unknown[]): SigmaDocument => parseSigmaDocument({ ...createBlankDocument("区間"), version: "2.1", content });
/** 区間ごとの中身。`s0:a,b | s1:c` の形。 */
const owners = (document: SigmaDocument) =>
  sectionsOf(document.content).map(({ section, blocks }) => `${section.id}:${blocks.map((b) => b.id).join(",")}`).join(" | ");
const ids = (document: SigmaDocument) => document.content.map((block) => block.id);

describe("the shape of a section", () => {
  it("is the run of blocks from its start to the next start, and an empty run is a blank paper", () => {
    const note = doc([start("s0"), p("a"), start("s1"), start("s2", "grid"), p("b")]);
    expect(owners(note)).toBe("s0:a | s1: | s2:b");
    expect(note.version).toBe("2.1");
  });

  it("refuses a start inside a container, a repeated section id, and a body that does not open with one", () => {
    const box = { type: "boxBlock", id: "box", blocks: [start("inner"), p("a")] };
    expect(() => doc([start("s0"), box])).toThrow();
    expect(() => doc([start("s0"), p("a"), start("s0"), p("b")])).toThrow();
    expect(() => doc([p("a"), start("s1"), p("b")])).toThrow();
  });

  it("repairs a hand-edited file that lost its first start, without moving any block to another section", () => {
    const result = recoverSigmaDocument({ ...createBlankDocument("区間"), version: "2.1", content: [p("a"), start("s1"), p("b")] });
    if (!result.ok) throw new Error(result.error);
    const [first] = sectionsOf(result.document.content);
    expect(first.blocks.map((b) => b.id)).toEqual(["a"]);
    expect(result.issues.length).toBeGreaterThan(0);
    // §2A: 後ろの区間を消しても、前の区間の本文は残る。
    expect(ids(removeSheet(result.document, "s1"))).toEqual([first.section.id, "a"]);
  });

  it("keeps a section's first paper when the documents are copied (§2B: no id derived from the docId)", () => {
    const note = doc([start("s0"), p("a")]);
    const copy = parseSigmaDocument({ ...JSON.parse(JSON.stringify(note)), docId: "another" });
    expect(sectionsOf(copy.content)[0].section.id).toBe("s0");
  });
});

describe("section operations", () => {
  const note = () => doc([start("s0"), p("a"), p("b"), start("s1"), p("c")]);

  it("adds a blank paper after a section without adding a paragraph, with the same paper", () => {
    const next = appendSheet(doc([start("s0", "lines"), p("a"), start("s1"), p("c")]), "s0");
    const sections = sectionsOf(next.content);
    expect(sections.map(({ blocks }) => blocks.length)).toEqual([1, 0, 1]);
    expect(sections[1].section.background).toBe("lines");
  });

  it("splits before a top-level block, and does nothing at a section's first block", () => {
    expect(owners(splitSheet(note(), "b"))).toMatch(/^s0:a \| [^:]+:b \| s1:c$/);
    expect(splitSheet(note(), "c")).toEqual(note());
  });

  it("moves a section with its blocks, and the first section by moving the next one up", () => {
    expect(owners(moveSheet(note(), "s1", -1))).toBe("s1:c | s0:a,b");
    expect(owners(moveSheet(note(), "s0", 1))).toBe("s1:c | s0:a,b");
  });

  it("removes a section with its blocks and the ink on its paper, and leaves one blank paper at the end", () => {
    const inked = { ...note(), ink: { chunks: [{ id: "chunk_s1", sectionId: "s1", strokes: [
      createInkStroke([{ x: 0, y: 0 }, { x: 5, y: 5 }], "pen", "#222222", 2, { type: "sheet", sectionId: "s1", leaf: 0, dx: 4, dy: 4 }),
    ] }] } };
    const next = removeSheet(inked, "s1");
    expect(owners(next)).toBe("s0:a,b");
    expect(next.ink?.chunks.flatMap((chunk) => chunk.strokes) ?? []).toEqual([]);
    const last = removeSheet(removeSheet(note(), "s1"), "s0");
    expect(sectionsOf(last.content)).toHaveLength(1);
    expect(sectionsOf(last.content)[0].blocks).toEqual([]);
    expect(sectionsOf(last.content)[0].section.id).not.toBe("s0");
  });

  it("duplicates a section with fresh ids for what it holds", () => {
    const next = duplicateSheet(note(), "s1");
    const sections = sectionsOf(next.content);
    expect(sections).toHaveLength(3);
    expect(sections[2].section.id).not.toBe("s1");
    expect(sections[2].blocks[0].id).not.toBe("c");
  });

  it("never deletes or moves a start through an ordinary block edit", () => {
    const before = note();
    const deleted = settleNotebookEdit({ ...before, content: before.content.filter((block) => block.id !== "c") }, before);
    expect(owners(deleted)).toBe("s0:a,b | s1:");
  });
});

describe("AI edits (§2B)", () => {
  const ai = (document: SigmaDocument, operation: Record<string, unknown>) => createAiEditSessionDocumentDraft(document, null, {
    summary: "編集", plan: ["編集"], operations: [], warnings: [],
    mutationOperations: [{ summary: "編集", ...operation }],
  } as never).nextDocument;

  it("keeps the paper and its pinned ink when the AI deletes its first block", () => {
    const note = { ...doc([start("s0"), p("a"), start("s1"), p("b"), p("c")]), ink: { chunks: [{ id: "chunk_s0", sectionId: "s0", strokes: [
      createInkStroke([{ x: 0, y: 0 }, { x: 5, y: 5 }], "pen", "#222222", 2, { type: "sheet", sectionId: "s0", leaf: 0, dx: 4, dy: 4 }),
    ] }] } };
    const next = ai(note, { operation: "deleteBlocks", blockIds: ["a"] });
    expect(owners(next)).toBe("s0: | s1:b,c");
    expect(next.ink?.chunks[0].strokes[0].pin).toEqual({ type: "sheet", sectionId: "s0", leaf: 0, dx: 4, dy: 4 });
  });

  it("moves only the block it was asked to move", () => {
    const note = doc([start("s0"), p("a"), start("s1"), p("b"), p("c")]);
    expect(owners(ai(note, { operation: "moveBlocks", blockIds: ["b"], targetId: "c", position: "after" }))).toBe("s0:a | s1:c,b");
    expect(owners(ai(note, { operation: "moveBlocks", blockIds: ["b"], targetId: "a", position: "after" }))).toBe("s0:a,b | s1:c");
  });

  it("cannot delete or move a start by its id", () => {
    const note = doc([start("s0"), p("a"), start("s1"), p("b")]);
    expect(() => ai(note, { operation: "deleteBlocks", blockIds: ["s1"] })).toThrow();
    expect(() => ai(note, { operation: "moveBlocks", blockIds: ["s1"], targetId: "s0", position: "before" })).toThrow();
  });
});

describe("the CLI's three-way merge (§2A)", () => {
  it("splits the same place twice into a blank paper, never into a block that starts two sections", () => {
    const base = doc([start("s0"), p("a"), p("b"), p("c")]);
    const local = splitSheet(base, "c");
    const remote = splitSheet(base, "c");
    const { value, report } = mergeEntity3(base, local, remote);
    const merged = parseSigmaDocument(settleNotebookEdit(value as SigmaDocument, local));
    expect(report.duplicateIds).toEqual([]);
    const sections = sectionsOf(merged.content);
    expect(sections.map(({ blocks }) => blocks.map((b) => b.id).join(","))).toEqual(["a,b", "", "c"]);
  });

  it("turns a split and a deletion of the same block into a blank paper", () => {
    const base = doc([start("s0"), p("a"), p("b"), p("c")]);
    const { value } = mergeEntity3(base, splitSheet(base, "c"), { ...base, content: base.content.filter((b) => b.id !== "c") });
    const merged = parseSigmaDocument(value);
    expect(sectionsOf(merged.content).map(({ blocks }) => blocks.map((b) => b.id).join(","))).toEqual(["a,b", ""]);
  });
});

describe("conversion from 2.0", () => {
  const twoColumns = { type: "columns", columnCount: 2, columnGapMm: 8 };
  it("makes a section at each top-level manual page break of a one-column material, with stable ids", () => {
    const material = parseSigmaDocument({
      ...createBlankDocument("変換"), docId: "doc_convert",
      content: [p("a"), { ...p("b"), pagination: { break: true } }, { type: "boxBlock", id: "box", blocks: [{ ...p("c"), pagination: { break: true } }] }],
    });
    const once = convertToSections(material);
    const twice = convertToSections(convertToSections(material));
    expect(once.version).toBe("2.1");
    expect(once).toEqual(twice);
    expect(sectionsOf(once.content).map(({ blocks }) => blocks.map((b) => b.id).join(","))).toEqual(["a", "b,box"]);
    expect(once.content.find((block) => block.id === "b")?.pagination?.break).toBeUndefined();
    // 枠の中の改ページは残す。
    expect(JSON.stringify(once.content)).toContain('"break":true');
    expect(convertToSections({ ...material }).content[0]).toEqual(convertToSections(material).content[0]);
  });

  it("makes one section of a material with two or more columns, and none of a whiteboard", () => {
    const material = parseSigmaDocument({
      ...createBlankDocument("段組"), content: [p("a"), { ...p("b"), pagination: { break: true } }],
      pageLayout: { ...createBlankDocument("段組").pageLayout, flow: twoColumns },
    });
    expect(sectionsOf(convertToSections(material).content)).toHaveLength(1);
    const board = parseSigmaDocument({ ...createBlankDocument("板"), pageLayout: { preset: "whiteboard" }, content: [] });
    expect(convertToSections(board).content.some((block) => block.type === "pageSection")).toBe(false);
  });
});
