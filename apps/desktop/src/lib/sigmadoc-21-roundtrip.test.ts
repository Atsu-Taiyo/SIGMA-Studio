import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { ensurePageLayout, normalizePageLayout } from "@/features/document/application/page-layout";
import type { InkPin, OverlayShape, ParagraphNode, SigmaDocument } from "@/features/document";
import { allInkStrokes, inkShapes, withInkShapes } from "./notebook-ink";
import { appendSheet, notebookSections, settleNotebookEdit } from "./notebook";
import { parseSigmaDocument, recoverSigmaDocument } from "./sigma-doc-schema";

/**
 * A note written on the iPad (tests/fixtures/sigmadoc-2.1) is opened, edited and saved on the PC,
 * and opened again: its sections, ink and figures keep their places. `SIGMA21_ROUNDTRIP_OUT` keeps the
 * PC's file, to open it with the iPad's own code as well.
 */
const fixture = new URL("../../tests/fixtures/sigmadoc-2.1/ipad-note.sigma", import.meta.url);
const open = (text: string): SigmaDocument => {
  const result = recoverSigmaDocument(JSON.parse(text));
  if (!result.ok) throw new Error(result.error);
  expect(result.issues).toEqual([]);
  return result.document;
};
const save = (document: SigmaDocument) => JSON.stringify(ensurePageLayout(document), null, 2);
const shapes = (document: SigmaDocument): OverlayShape[] => document.pageLayout?.overlay?.overlaySnapshot?.shapes ?? [];
const pins = (document: SigmaDocument) => new Map(allInkStrokes(document).map((stroke) => [stroke.id, stroke.pin]));

function typeAtStart(document: SigmaDocument, blockId: string, text: string): SigmaDocument {
  const content = document.content.map((block) => {
    if (block.id !== blockId || block.type !== "paragraph") return block;
    const [first, ...rest] = (block as ParagraphNode).children;
    if (first?.type !== "text") throw new Error("the fixture starts the paragraph with text");
    return { ...block, children: [{ ...first, text: text + first.text }, ...rest] };
  });
  return settleNotebookEdit({ ...document, content }, document);
}

describe("an iPad note on the PC", () => {
  it("opens as 2.1 with every section, stroke and figure", () => {
    const note = open(readFileSync(fixture, "utf8"));
    expect(note.version).toBe("2.1");
    const sections = notebookSections(note);
    expect(sections.map((section) => section.firstBlockId)).toEqual(["p_1", "p_5", undefined, "p_02af73aa-a246-43f1-a2d4-33066b5a08ca"]);
    expect(sections[3].background).toBe("grid");
    expect(shapes(note).map((shape) => shape.type)).toEqual(["geo", "inkLayer"]);
    expect(allInkStrokes(note)).toHaveLength(7);
    expect(note.pageLayout?.background).toBe("lines");
  });

  it("keeps sections, ink and figure places through an edit, a new section, a moved figure, a paper change and a save", () => {
    const source = readFileSync(fixture, "utf8");
    const original = open(source);
    const originalPins = pins(original);

    let edited = typeAtStart(original, "p_6", "ああ");
    edited = appendSheet(edited);
    // The figure layer edits the expanded lines and the figure; EditorShell folds them back.
    edited = withInkShapes(edited, inkShapes(edited).map((shape) => shape.id === "shape_graph_frame" ? { ...shape, x: shape.x + 10 } : shape));
    edited = { ...edited, pageLayout: { ...normalizePageLayout({ ...edited.pageLayout!, preset: "B5" }), overlay: edited.pageLayout!.overlay } };
    const written = save(edited);
    if (process.env.SIGMA21_ROUNDTRIP_OUT) writeFileSync(process.env.SIGMA21_ROUNDTRIP_OUT, written + "\n");
    const reopened = open(written);

    expect(reopened.version).toBe("2.1");
    expect(reopened.pageLayout?.preset).toBe("B5");
    expect(reopened.pageLayout?.background).toBe("lines");
    // The four sections of the iPad, in order and with their paper, and the PC's new one after them.
    const sections = notebookSections(reopened);
    expect(sections.slice(0, 4)).toEqual(notebookSections(original));
    expect(sections).toHaveLength(5);
    expect(sections[4].firstBlockId).toBeUndefined();

    // Every stroke is there with its pen, pressure samples and place; only the mark on the edited
    // line follows its characters. The data of the strokes is not rewritten.
    const reopenedPins = pins(reopened);
    expect([...reopenedPins.keys()]).toEqual([...originalPins.keys()]);
    for (const [id, pin] of originalPins) {
      const expected: InkPin = pin.type === "text" && pin.blockId === "p_6" ? { ...pin, offset: pin.offset + 2 } : pin;
      expect(reopenedPins.get(id)).toEqual(expected);
    }
    expect(allInkStrokes(reopened).map((stroke) => stroke.data)).toEqual(allInkStrokes(original).map((stroke) => stroke.data));
    expect(reopened.ink?.chunks.map((chunk) => chunk.id)).toEqual(original.ink?.chunks.map((chunk) => chunk.id));
    const [frameBefore, layerBefore] = shapes(original);
    expect(shapes(reopened)).toEqual([{ ...frameBefore, x: frameBefore.x + 10 }, layerBefore]);
  });

  it("writes nothing new when it is opened and saved unchanged", () => {
    const note = open(readFileSync(fixture, "utf8"));
    expect(parseSigmaDocument(JSON.parse(save(note)))).toEqual(note);
    expect(JSON.parse(save(note))).toEqual(JSON.parse(readFileSync(fixture, "utf8")));
  });
});
