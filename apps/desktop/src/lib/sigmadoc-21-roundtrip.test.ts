import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { ensurePageLayout, normalizePageLayout } from "@/features/document/application/page-layout";
import type { InkPin, OverlayShape, ParagraphNode, SigmaDocument } from "@/features/document";
import { isInk } from "@/features/drawing";
import { appendSheet, notebookSections, settleNotebookEdit } from "./notebook";
import { parseSigmaDocument, recoverSigmaDocument } from "./sigma-doc-schema";

/**
 * A note written on the iPad (tests/fixtures/sigmadoc-2.1) is opened, edited and saved on the PC,
 * and opened again: its sections, ink and figures keep their places. `SIGMA21_ROUNDTRIP_OUT` keeps the
 * PC's file, to open it with the iPad branch's own code as well.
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
const pins = (document: SigmaDocument) => new Map(shapes(document).filter(isInk).map((shape) => [shape.id, shape.props.ink.pin]));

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
    expect(notebookSections(note).map((section) => section.startBlockId).slice(0, 2)).toEqual(["p_1", "p_5"]);
    expect(shapes(note)).toHaveLength(8);
    expect(note.pageLayout?.background).toBe("lines");
  });

  it("keeps sections, ink and figure places through an edit, a new section, a paper change and a save", () => {
    const source = readFileSync(fixture, "utf8");
    const original = open(source);
    const originalPins = pins(original);

    let edited = typeAtStart(original, "p_6", "ああ");
    edited = appendSheet(edited);
    edited = {
      ...edited,
      pageLayout: {
        ...normalizePageLayout({ ...edited.pageLayout!, preset: "B5" }),
        overlay: {
          ...edited.pageLayout!.overlay,
          overlaySnapshot: {
            ...edited.pageLayout!.overlay!.overlaySnapshot!,
            shapes: shapes(edited).map((shape) => shape.id === "shape_graph_frame" ? { ...shape, x: shape.x + 10 } : shape),
          },
        },
      },
    };
    const written = save(edited);
    if (process.env.SIGMA21_ROUNDTRIP_OUT) writeFileSync(process.env.SIGMA21_ROUNDTRIP_OUT, written + "\n");
    const reopened = open(written);

    expect(reopened.version).toBe("2.1");
    expect(reopened.pageLayout?.preset).toBe("B5");
    expect(reopened.pageLayout?.background).toBe("lines");
    // The three sections of the iPad, in order and with their paper, and the PC's new one after them.
    const sections = notebookSections(reopened);
    expect(sections.slice(0, 3)).toEqual(original.pageLayout!.sections);
    expect(sections).toHaveLength(4);
    for (const section of sections.slice(1)) {
      expect(reopened.content.find((block) => block.id === section.startBlockId)?.pagination?.break).toBe(true);
    }

    // Every stroke is there with its pen, pressure samples and place; only the mark on the edited
    // line follows its characters.
    const reopenedPins = pins(reopened);
    expect([...reopenedPins.keys()].sort()).toEqual([...originalPins.keys()].sort());
    for (const [id, pin] of originalPins) {
      const expected: InkPin | undefined = pin?.type === "text" && pin.blockId === "p_6" ? { ...pin, offset: pin.offset + 2 } : pin;
      expect(reopenedPins.get(id)).toEqual(expected);
    }
    for (const shape of shapes(original)) {
      const now = shapes(reopened).find((candidate) => candidate.id === shape.id)!;
      if (shape.id === "shape_graph_frame") {
        expect(now).toEqual({ ...shape, x: shape.x + 10 });
      } else if (isInk(shape) && isInk(now)) {
        expect({ ...now, props: { ...now.props, ink: { ...now.props.ink, pin: undefined } } })
          .toEqual({ ...shape, props: { ...shape.props, ink: { ...shape.props.ink, pin: undefined } } });
      }
    }
  });

  it("writes nothing new when it is opened and saved unchanged", () => {
    const note = open(readFileSync(fixture, "utf8"));
    expect(parseSigmaDocument(JSON.parse(save(note)))).toEqual(note);
  });
});
