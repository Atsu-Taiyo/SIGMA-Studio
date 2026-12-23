import { describe, expect, it } from "vitest";
import { photoShapes } from "@/components/editor/notebook/photos";
import type { OverlayShape, SigmaDocument } from "@/features/document";
import { inkChunkSharedId, joinInkFromSharing, sharedTextPositions, splitInkForSharing, type SharedInkChunk } from "@/features/collaboration/model/ink-units";
import { SharedDocument } from "@/features/collaboration/model/shared-document";
import type { ObjectValue } from "@/features/collaboration/model/value";
import { appendSheet, notebookSections, setSheetBackground } from "@/lib/notebook";
import { createInkLine, inkShapes, withInkShapes } from "@/lib/notebook-ink";
import { addVideo, parseVideoUrl, videoFrame, videoOf } from "@/lib/notebook-video";
import { addReference, inkOwner, referencesOf } from "@/lib/object-references";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { newDocument, storedChoices } from "../../new-note";

const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as ObjectValue;
/** What another device reads of a note after it went through the shared documents of its body and its ink. */
function shared(doc: SigmaDocument): SigmaDocument {
  const room = (value: unknown, sharedDocumentId: string) => {
    const document = new SharedDocument();
    document.initialize(json(value), { sharedDocumentId, epoch: 1 });
    return document;
  };
  const body = room(splitInkForSharing(doc).document, "shared_test");
  const units = splitInkForSharing(doc, sharedTextPositions(body)).units.map(unit => room(unit, inkChunkSharedId("shared_test", unit.id)));
  const there = new SharedDocument(body.snapshot());
  return parseSigmaDocument(joinInkFromSharing(there.project() as unknown as SigmaDocument,
    units.map(unit => new SharedDocument(unit.snapshot()).project() as unknown as SharedInkChunk), undefined, sharedTextPositions(there)));
}

describe("iPad のノートを共有の形にして戻す", () => {
  it("書き込み・図形・写真・動画・参照先・赤シートのテープがそのまま残る", () => {
    let doc = appendSheet(newDocument("手書き", { ...storedChoices(), kind: "note", paper: "lines" }));
    const [first, second] = notebookSections(doc);
    const block = doc.content.find(each => each.type === "paragraph")!.id;
    const stroke = (brush: "pen" | "highlighter" | "tape" | "pencil", x: number, pin: Parameters<typeof createInkLine>[4]) => createInkLine([{ x, y: 10, pressure: .4, time: 0 }, { x: x + 80, y: 26, pressure: .8, time: 40 }], brush, "#1f4e9e", 3, pin);
    const sheet = (sectionId: string, dx: number) => ({ type: "sheet" as const, sectionId, leaf: 0, dx, dy: 40 });
    const { shapes: [photo], assets } = photoShapes([{ src: "data:image/png;base64,iVBORw0KGgo=", mimeType: "image/png", width: 120, height: 90, bytes: 8 }], [{ left: 40, top: 80, width: 120, height: 90 }]);
    const graph = { id: "box", type: "geo", x: 200, y: 80, props: { geo: "rectangle", w: 60, h: 40, fill: "none", color: "#111111", labelColor: "#111111", dash: "solid", size: "m" } } as unknown as OverlayShape;
    const strokes = [stroke("pen", 10, sheet(first.id, 10)), stroke("tape", 30, { type: "text", blockId: block, offset: 0, dx: 0, dy: 12 }), stroke("pencil", 50, { type: "figure", shapeId: "box", rx: .2, ry: .3 }),
      stroke("highlighter", 70, sheet(second.id, 30))];
    doc = withInkShapes(doc, [photo, strokes[0], graph, ...strokes.slice(1)]);
    doc = { ...doc, pageLayout: { ...doc.pageLayout!, overlay: { ...doc.pageLayout!.overlay, overlaySnapshot: { ...doc.pageLayout!.overlay!.overlaySnapshot!, assets } } } };
    const source = parseVideoUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s")!;
    doc = addVideo(doc, videoFrame(source, { x: 40, y: 200 }, "video", "動画"), source);
    const written = inkOwner(doc, [strokes[0].id]);
    doc = addReference(written.doc, written.owner, { kind: "url", url: "https://example.com/", title: "例" }, "ref_ink");
    doc = addReference(doc, { type: "block", blockId: block }, { kind: "place", sectionId: second.id, label: "2枚目" }, "ref_text");
    doc = addReference(doc, { type: "shape", shapeId: "box" }, { kind: "source", title: "教科書", page: "12" }, "ref_figure");
    doc = parseSigmaDocument(json(setSheetBackground(doc, second.id, "dots")));

    const there = shared(doc);
    expect(there).toEqual(doc);
    expect(inkShapes(there).map(shape => shape.id)).toEqual(inkShapes(doc).map(shape => shape.id));
    expect(videoOf(there, "video")).toEqual(source);
    expect([written.owner, { type: "block", blockId: block } as const, { type: "shape", shapeId: "box" } as const].map(owner => referencesOf(there, owner).map(row => row.key))).toEqual([["ref_ink"], ["ref_text"], ["ref_figure"]]);
  });
});
