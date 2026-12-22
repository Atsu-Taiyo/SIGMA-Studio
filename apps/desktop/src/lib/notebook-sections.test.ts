import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import { mergeEntity3 } from "@/features/document/application/three-way-merge";
import type { SigmaBlock, SigmaDocument } from "@/features/document";
import { sectionsOf, settleSections, type PageSectionBlock } from "@/features/document/model/page-section";
import { getNotebookIssues, INK_CHUNK_MAX_BYTES, INK_CHUNK_MAX_STROKES } from "@/features/document/model/notebook-validation";
import { createAiEditSessionDocumentDraft } from "@/lib/ai/sigma-doc-edit-schema";
import { decodeInkData } from "@/features/drawing/ink-data";
import { addInkStrokes, createInkStroke, moveOverlaySelection, settleInk } from "@/lib/notebook-ink";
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
const doc = (content: unknown[]): SigmaDocument =>
  parseSigmaDocument({ ...createBlankDocument("区間"), docId: "doc_sections", version: "2.1", content });
/** 区間ごとの中身。`s0:a,b | s1:c` の形。 */
const owners = (document: SigmaDocument) =>
  sectionsOf(document.content).map(({ section, blocks }) => `${section.id}:${blocks.map((b) => b.id).join(",")}`).join(" | ");
const ids = (document: SigmaDocument) => document.content.map((block) => block.id);
const hashed = (input: string) => `page_section_${createHash("sha256").update(input).digest("hex").slice(0, 16)}`;
const reload = (document: SigmaDocument) => parseSigmaDocument(JSON.parse(JSON.stringify(document)));
const pen = (pin: Parameters<typeof createInkStroke>[4]) => createInkStroke([{ x: 0, y: 0 }, { x: 5, y: 5 }], "pen", "#222222", 2, pin);
const allStrokes = (document: SigmaDocument) => document.ink?.chunks.flatMap((chunk) => chunk.strokes) ?? [];
const box = (id: string, blocks: unknown[]) => ({ type: "boxBlock", id, styleId: "plain", frame: {}, blocks });

describe("the shape of a section", () => {
  it("is the run of blocks from its start to the next start, and an empty run is a blank paper", () => {
    const note = doc([start("s0"), p("a"), start("s1"), start("s2", "grid"), p("b")]);
    expect(owners(note)).toBe("s0:a | s1: | s2:b");
    expect(note.version).toBe("2.1");
  });

  it("refuses a start inside a container, a repeated section id, and a body that does not open with one", () => {
    expect(() => doc([start("s0"), box("box", [p("b")])])).not.toThrow();
    expect(() => doc([start("s0"), box("box", [start("inner"), p("a")])])).toThrow();
    expect(() => doc([start("s0"), p("a"), start("s0"), p("b")])).toThrow();
    expect(() => doc([p("a"), start("s1"), p("b")])).toThrow();
  });

  it("repairs a hand-edited file that lost its first start, without moving any block to another section", () => {
    const result = recoverSigmaDocument({ ...createBlankDocument("区間"), version: "2.1", content: [p("a"), start("s1"), p("b")] });
    if (!result.ok) throw new Error(result.error);
    const [first] = sectionsOf(result.document.content);
    expect(first.blocks.map((b) => b.id)).toEqual(["a"]);
    // 二つの端末が同時に直しても同じ開始になるよう、ID は先頭のブロックから決まる。
    expect(first.section.id).toBe(hashed("lead\0a"));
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
    const before = note();
    expect(splitSheet(before, "c")).toBe(before);
  });

  it("moves a section with its blocks, and the first section by moving the next one up", () => {
    expect(owners(moveSheet(note(), "s1", -1))).toBe("s1:c | s0:a,b");
    expect(owners(moveSheet(note(), "s0", 1))).toBe("s1:c | s0:a,b");
  });

  it("removes a section with its blocks and the ink that belongs to it, and nothing of the other sections", () => {
    const figure = { id: "fig", type: "geo", x: 0, y: 0, anchor: { type: "block", blockId: "a", dx: 0, dy: 0 },
      props: { w: 40, h: 20, geo: "rectangle", fill: "none", color: "black", labelColor: "black", dash: "solid", size: "m" } };
    const kept = [
      pen({ type: "sheet", sectionId: "s0", leaf: 0, dx: 4, dy: 4 }),
      pen({ type: "text", blockId: "a", offset: 0, dx: 0, dy: -4 }),
      pen({ type: "figure", shapeId: "fig", rx: -0.2, ry: 0.5 }),
      pen({ type: "free" }),
    ];
    const gone = [pen({ type: "sheet", sectionId: "s1", leaf: 0, dx: 4, dy: 4 }), pen({ type: "text", blockId: "c", offset: 0, dx: 0, dy: 0 })];
    const base = note();
    const inked = reload({
      ...base,
      pageLayout: { ...base.pageLayout!, overlay: { overlaySnapshot: { version: 1, assets: {}, shapes: [figure] } } },
      ink: { chunks: [{ id: "chunk", strokes: [...kept, ...gone] }] },
    } as SigmaDocument);
    const next = reload(removeSheet(inked, "s1"));
    expect(owners(next)).toBe("s0:a,b");
    expect(allStrokes(next)).toEqual(kept);
    expect(next.pageLayout?.overlay?.overlaySnapshot?.shapes.map((shape) => shape.id)).toContain("fig");
    const last = removeSheet(removeSheet(note(), "s1"), "s0");
    expect(sectionsOf(last.content)).toHaveLength(1);
    expect(sectionsOf(last.content)[0].blocks).toEqual([]);
    expect(sectionsOf(last.content)[0].section.id).not.toBe("s0");
  });

  it("duplicates a section with fresh ids for what it holds and its ink, leaving the other sections alone", () => {
    const own = pen({ type: "text", blockId: "c", offset: 0, dx: 0, dy: 0 });
    const sheet = pen({ type: "sheet", sectionId: "s1", leaf: 0, dx: 1, dy: 1 });
    const other = pen({ type: "sheet", sectionId: "s0", leaf: 0, dx: 4, dy: 4 });
    const inked = reload({ ...note(), ink: { chunks: [{ id: "chunk", strokes: [other, own, sheet] }] } });
    const next = reload(duplicateSheet(inked, "s1"));
    const sections = sectionsOf(next.content);
    expect(sections).toHaveLength(3);
    const [copySection, copyBlock] = [sections[2].section.id, sections[2].blocks[0].id];
    expect(copySection).not.toBe("s1");
    expect(copyBlock).not.toBe("c");
    const strokes = allStrokes(next);
    expect(strokes.slice(0, 3)).toEqual([other, own, sheet]);
    const copies = strokes.slice(3);
    expect(copies.map((stroke) => stroke.pin)).toEqual([
      { type: "text", blockId: copyBlock, offset: 0, dx: 0, dy: 0 },
      { type: "sheet", sectionId: copySection, leaf: 0, dx: 1, dy: 1 },
    ]);
    expect(copies.map((stroke) => stroke.data)).toEqual([own.data, sheet.data]);
    expect(new Set(strokes.map((stroke) => stroke.id)).size).toBe(5);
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
    const note = { ...doc([start("s0"), p("a"), start("s1"), p("b"), p("c")]), ink: { chunks: [{ id: "chunk", strokes: [
      pen({ type: "sheet", sectionId: "s0", leaf: 0, dx: 4, dy: 4 }),
      pen({ type: "text", blockId: "a", offset: 0, dx: 0, dy: 0 }),
    ] }] } };
    const next = ai(note, { operation: "deleteBlocks", blockIds: ["a"] });
    expect(owners(next)).toBe("s0: | s1:b,c");
    expect(next.ink?.chunks[0].strokes[0].pin).toEqual({ type: "sheet", sectionId: "s0", leaf: 0, dx: 4, dy: 4 });
    // 組版の無い所で相手を消したので、付け替えずに参照の切れた置き場所を残す (描いた座標を紙の位置にしない)。
    expect(reload(next).ink?.chunks[0].strokes[1].pin).toEqual({ type: "text", blockId: "a", offset: 0, dx: 0, dy: 0 });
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
      content: [
        { ...p("a"), pagination: { break: true } },
        { ...p("b"), pagination: { break: true } },
        box("box", [{ ...p("c"), pagination: { break: true } }]),
      ],
    });
    const once = convertToSections(material);
    expect(once.version).toBe("2.1");
    expect(convertToSections(once)).toEqual(once);
    expect(convertToSections(reload(material))).toEqual(once);
    // 先頭のブロックの改ページでは開始を増やさない。枠の中の改ページでは分けない。
    expect(owners(once)).toBe(`${hashed("first\0doc_convert")}:a | ${hashed("break\0doc_convert\0b")}:b,box`);
    // 改ページは外さない (開始の直後なので紙は増えない。区間をつないでも元の改ページが残る)。
    expect(once.content.filter((block) => block.pagination?.break).map((block) => block.id)).toEqual(["a", "b"]);
    expect(JSON.stringify(once.content.find((block) => block.id === "box"))).toContain('"break":true');
  });

  it("does not let a block id collide with the first section's id", () => {
    const material = parseSigmaDocument({
      ...createBlankDocument("変換"), docId: "doc_convert",
      content: [p("start"), { ...p("first"), pagination: { break: true } }],
    });
    const converted = convertToSections(material);
    const sectionIds = sectionsOf(converted.content).map(({ section }) => section.id);
    expect(new Set(sectionIds).size).toBe(2);
  });

  it("makes one section of a material with two or more columns, and none of a whiteboard", () => {
    const material = parseSigmaDocument({
      ...createBlankDocument("段組"), docId: "doc_columns", content: [p("a"), { ...p("b"), pagination: { break: true } }],
      pageLayout: { ...createBlankDocument("段組").pageLayout, flow: twoColumns },
    });
    expect(sectionsOf(convertToSections(material).content)).toHaveLength(1);
    const board = parseSigmaDocument({ ...createBlankDocument("板"), docId: "doc_board", pageLayout: { preset: "whiteboard" }, content: [] });
    expect(convertToSections(board).content.some((block) => block.type === "pageSection")).toBe(false);
  });
});

describe("where ink belongs and draws (layers, groups, pins)", () => {
  const geo = (id: string, extra: Record<string, unknown> = {}) => ({
    id, type: "geo", x: 0, y: 0, anchor: { type: "page" },
    props: { w: 40, h: 20, geo: "rectangle", fill: "none", color: "black", labelColor: "black", dash: "solid", size: "m" }, ...extra,
  });
  const layer = (id: string, chunkId: string, extra: Record<string, unknown> = {}) => ({ id, type: "inkLayer", x: 0, y: 0, props: { chunkId }, ...extra });
  const withOverlay = (shapes: unknown[], chunks: unknown[]) => {
    const base = doc([start("s0"), p("a")]);
    return { ...base, pageLayout: { ...base.pageLayout, overlay: { overlaySnapshot: { version: 1, assets: {}, shapes } } }, ink: { chunks } };
  };
  const shapeIds = (document: SigmaDocument) => document.pageLayout?.overlay?.overlaySnapshot?.shapes.map((shape) => shape.id) ?? [];

  it("keeps the order image, ink, text shape, and a layer behind the body text", () => {
    const input = withOverlay(
      [geo("image"), layer("layer_front", "front"), geo("label"), layer("layer_back", "back", { stackLayer: "background" })],
      [{ id: "front", strokes: [pen({ type: "free" })] }, { id: "back", strokes: [pen({ type: "free" })] }],
    );
    const opened = reload(parseSigmaDocument(input));
    expect(shapeIds(opened)).toEqual(["image", "layer_front", "label", "layer_back"]);
    expect(opened.pageLayout?.overlay?.overlaySnapshot?.shapes[3]).toMatchObject({ stackLayer: "background" });
  });

  it("groups ink with figures without changing what each stroke is pinned to, and refuses a group or layer as a pin", () => {
    const group = { id: "group", type: "group", x: 0, y: 0, anchor: { type: "page" }, props: { w: 40, h: 20 } };
    const shapes = [group, geo("member", { parentId: "group" }), layer("layer_g", "grouped", { parentId: "group" })];
    const onFigure = pen({ type: "figure", shapeId: "member", rx: 0.5, ry: 1.5 });
    const onAnswer = pen({ type: "text", blockId: "a", offset: 0, dx: 10, dy: 20 });
    const loose = pen({ type: "free" });
    const grouped = reload(parseSigmaDocument(withOverlay(shapes, [{ id: "grouped", strokes: [onFigure, onAnswer, loose] }])));
    expect(grouped.ink?.chunks[0].strokes).toEqual([onFigure, onAnswer, loose]);
    for (const shapeId of ["group", "layer_g"]) {
      const pinned = withOverlay(shapes, [{ id: "grouped", strokes: [pen({ type: "figure", shapeId, rx: 0, ry: 0 })] }]);
      expect(() => parseSigmaDocument(pinned)).toThrow();
    }

    // グループを動かすと、中の線は 1 回だけ動く。図形に固定した線は図形と一緒に動くので書き換えない。
    const moved = reload(moveOverlaySelection(grouped, ["group"], 30, 40));
    const member = moved.pageLayout?.overlay?.overlaySnapshot?.shapes.find((shape) => shape.id === "member");
    expect(member).toMatchObject({ x: 30, y: 40 });
    const [figureAfter, answerAfter, looseAfter] = moved.ink!.chunks[0].strokes;
    expect(figureAfter).toEqual(onFigure);
    expect(answerAfter.pin).toEqual({ type: "text", blockId: "a", offset: 0, dx: 40, dy: 60 });
    expect(looseAfter.pin).toEqual({ type: "free" });
    const decoded = decodeInkData(looseAfter.data);
    if (!decoded.ok) throw new Error(decoded.reason);
    expect(decoded.points.map(({ x, y }) => [x, y])).toEqual([[30, 40], [35, 45]]);
  });

  it("adds a missing layer on top and drops a layer without ink, and reports both", () => {
    const result = recoverSigmaDocument(withOverlay([geo("image"), layer("orphan", "nothing")], [{ id: "loose", strokes: [pen({ type: "free" })] }]));
    if (!result.ok) throw new Error(result.error);
    const shapes = result.document.pageLayout?.overlay?.overlaySnapshot?.shapes ?? [];
    expect(shapes.map((shape) => shape.type)).toEqual(["geo", "inkLayer"]);
    expect(shapes[1]).toMatchObject({ props: { chunkId: "loose" } });
    expect(result.issues.length).toBeGreaterThanOrEqual(2);
  });

  it("allows only free and figure pins on a whiteboard, and figure pins outside the frame", () => {
    const board = (pin: Parameters<typeof createInkStroke>[4]) => ({
      ...createBlankDocument("板"), version: "2.1", pageLayout: { preset: "whiteboard" }, content: [],
      ink: { chunks: [{ id: "chunk", strokes: [pen(pin)] }] },
    });
    expect(() => parseSigmaDocument(board({ type: "free" }))).not.toThrow();
    expect(() => parseSigmaDocument(board({ type: "sheet", sectionId: "s0", leaf: 0, dx: 0, dy: 0 }))).toThrow();
  });
});

describe("settling and the limits of a chunk", () => {
  const settle = (content: SigmaBlock[]) => settleSections(content, { docId: "doc_sections", version: "2.1", whiteboard: false });

  it("moves an existing start with the derived id to the front instead of adding a second one, and settles idempotently", () => {
    // R = lead(x). AaRx → Rx merged with AaxR gives xR; settling it gives Rx, never RxR.
    const R = hashed("lead\0x");
    const merged = [p("x"), start(R)];
    const once = settle(merged);
    expect(once.content.map((block) => block.id)).toEqual([R, "x"]);
    expect(settle(once.content).content).toEqual(once.content);
    expect(settle(once.content).repairs).toEqual([]);
    // Without such a start, the derived start goes in front; settling again changes nothing.
    const fresh = settle([p("x"), p("y"), start("s1")]);
    expect(fresh.content.map((block) => block.id)).toEqual([R, "x", "y", "s1"]);
    // A body without sections (2.0) is left alone.
    expect(settle([p("x")]).content.map((block) => block.id)).toEqual(["x"]);
    expect(settle(fresh.content).content).toEqual(fresh.content);
  });

  it("opens a new chunk and layer right above a full one, with the same layer attributes", () => {
    const base = doc([start("s0"), p("a")]);
    const strokes = Array.from({ length: INK_CHUNK_MAX_STROKES + 1 }, () => pen({ type: "free" }));
    const added = addInkStrokes(base, strokes, { layer: { stackLayer: "background" } });
    expect(added.ink?.chunks.map((chunk) => chunk.strokes.length)).toEqual([INK_CHUNK_MAX_STROKES, 1]);
    const layers = added.pageLayout?.overlay?.overlaySnapshot?.shapes ?? [];
    expect(layers.map((shape) => shape.type === "inkLayer" && shape.props.chunkId)).toEqual(added.ink?.chunks.map((chunk) => chunk.id));
    expect(layers.every((shape) => shape.stackLayer === "background")).toBe(true);
    expect(getNotebookIssues(reload(added))).toEqual([]);
  });

  it("keeps a single stroke over 512 KiB in a chunk of its own", () => {
    // 65,535 points far apart, with samples: about 0.9 MB of data.
    const points = Array.from({ length: 65_535 }, (_, i) => ({ x: (i * 7919) % 20_000, y: (i * 104_729) % 20_000, pressure: (i % 100) / 100, time: i * 8 }));
    const huge = createInkStroke(points, "pen", "#222222", 2);
    expect(huge.data.length).toBeGreaterThan(INK_CHUNK_MAX_BYTES);
    const base = doc([start("s0"), p("a")]);
    const small = () => pen({ type: "free" });
    const crowded = { ...base, ink: { chunks: [{ id: "chunk", strokes: [small(), huge, small()] }] } } as SigmaDocument;
    const settled = settleInk(crowded);
    expect(settled.ink?.chunks.map((chunk) => chunk.strokes.length)).toEqual([1, 1, 1]);
    expect(settled.ink?.chunks[1].strokes[0]).toBe(huge);
    expect(getNotebookIssues(settled)).toEqual([]);
  });

  it("finds every fault of the shape in one pass", () => {
    const stroke = pen({ type: "free" });
    const faulty = {
      ...doc([start("s0"), p("a")]),
      ink: { chunks: [{ id: "one", strokes: [stroke, stroke] }, { id: "one", strokes: [] }, { id: "bare", strokes: [pen({ type: "free" })] }] },
      pageLayout: {
        ...doc([start("s0"), p("a")]).pageLayout!,
        overlay: { overlaySnapshot: { version: 1 as const, assets: {}, shapes: [
          { id: "l1", type: "inkLayer" as const, x: 0, y: 0, props: { chunkId: "one" } },
          { id: "l2", type: "inkLayer" as const, x: 0, y: 0, props: { chunkId: "one" } },
          { id: "l3", type: "inkLayer" as const, x: 0, y: 0, props: { chunkId: "gone" } },
        ] } },
      },
    } as SigmaDocument;
    const messages = getNotebookIssues(faulty).map((issue) => issue.message);
    expect(messages).toEqual(expect.arrayContaining([
      "ink chunk id one is repeated",
      `ink stroke id ${stroke.id} is repeated`,
      "ink chunk one has two layers",
      "ink layer l3 has no chunk",
      "ink chunk bare has no layer",
    ]));
  });
});
