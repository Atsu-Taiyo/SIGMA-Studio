import { describe, expect, it } from "vitest";
import { SharedDocument } from "@/features/collaboration/model/shared-document";
import type { ObjectValue } from "@/features/collaboration/model/value";
import { ensurePageLayout, mergeOverlaySnapshot, normalizeOverlaySnapshot, recoverOverlaySnapshot, type OverlayShape, type SigmaDocument } from "@/features/document";
import { inkShapes } from "@/lib/notebook-ink";
import { createBlankDocument } from "./blank-document";
import { createInkLine, eraseInkLine, withInkShapes } from "./notebook-ink";
import {
  addReference, copyReferences, findPlace, followIntoShape, followShapes, followStrokes, inkMembers, ownerOfChoice, placeOfChoice, readReferenceRow, referencedOwners,
  referencesOf, referencesToCopy, REFERENCES_EXTENSION, removeReference, safeWebUrl, withoutLostReferences,
} from "./object-references";
import { parseSigmaDocument } from "./sigma-doc-schema";

const box: OverlayShape = { id: "box", type: "geo", x: 40, y: 40, props: { w: 100, h: 60, geo: "rectangle", fill: "none", color: "#222222", labelColor: "#222222", dash: "solid", size: "m" } };
const line = (y: number) => createInkLine([{ x: 20, y }, { x: 220, y: y + 4 }], "pen", "#222222", 3);
const reopen = (doc: unknown) => parseSigmaDocument(JSON.parse(JSON.stringify(doc)));
function note(shapes: OverlayShape[] = [box]): SigmaDocument {
  return withInkShapes(parseSigmaDocument({
    ...createBlankDocument("ノート"),
    content: [{ type: "paragraph", id: "a", children: [{ type: "text", text: "本文" }] }],
  }), shapes);
}
const web = { kind: "url", url: "https://example.com/a" } as const;
const book = { kind: "source", title: "数学の本", page: "12", problem: "3" } as const;

describe("references on the paper", () => {
  it("keeps rows in order by their own keys, and reads back what was written", () => {
    let doc = addReference(note(), { type: "shape", shapeId: "box" }, web, "r1");
    doc = addReference(doc, { type: "shape", shapeId: "box" }, book, "r0");
    expect(referencesOf(doc, { type: "shape", shapeId: "box" })).toEqual([
      { ...web, order: 0, key: "r1", owner: "shape:box" }, { ...book, order: 1, key: "r0", owner: "shape:box" },
    ]);
    const stored = doc.pageLayout?.overlay?.overlaySnapshot?.extensions?.[REFERENCES_EXTENSION];
    expect(stored).toEqual({ r1: { owner: "shape:box", ...web, order: 0 }, r0: { owner: "shape:box", ...book, order: 1 } });
    expect(JSON.stringify(stored)).not.toContain('"id"');
    doc = removeReference(doc, "r1");
    expect(referencesOf(doc, "shape:box").map(r => r.key)).toEqual(["r0"]);
    doc = removeReference(doc, "r0");
    expect(doc.pageLayout?.overlay?.overlaySnapshot?.extensions).toBeUndefined();
  });

  it("refuses links that could run something, and rows it cannot read", () => {
    expect(safeWebUrl("javascript:alert(1)")).toBeUndefined();
    expect(safeWebUrl("https://user:pw@example.com")).toBeUndefined();
    expect(safeWebUrl(" https://example.com/x?y=1 ")).toBe("https://example.com/x?y=1");
    expect(readReferenceRow({ kind: "url", url: "data:text/html,x", order: 0 })).toBeUndefined();
    expect(readReferenceRow({ kind: "source", order: 0 })).toBeUndefined();
    expect(readReferenceRow({ kind: "place", order: 1, shapeId: "x", other: 1 })).toEqual({ kind: "place", order: 1, shapeId: "x" });
    const plain = note();
    expect(addReference(plain, { type: "shape", shapeId: "box" }, { kind: "url", url: "file:///etc" })).toBe(plain);
  });

  it("keeps the version and survives the desktop's load, recovery, figure merge and save", () => {
    const plain = parseSigmaDocument({ ...createBlankDocument("教材"), pageLayout: { ...ensurePageLayout(createBlankDocument("教材")).pageLayout,
      overlay: { overlaySnapshot: { version: 1, shapes: [box], assets: {} } } } });
    expect(plain.version).toBe("2.0");
    const doc = addReference(plain, { type: "shape", shapeId: "box" }, web, "r1");
    expect(doc.version).toBe("2.0");
    const loaded = reopen(ensurePageLayout(doc));
    expect(loaded.version).toBe("2.0");
    expect(referencesOf(loaded, "shape:box")).toHaveLength(1);
    const snapshot = loaded.pageLayout!.overlay!.overlaySnapshot!;
    expect(normalizeOverlaySnapshot(snapshot).extensions).toEqual(snapshot.extensions);
    expect(recoverOverlaySnapshot(snapshot).snapshot.extensions).toEqual(snapshot.extensions);
    // The desktop's figure layer moves the box while the iPad adds a row.
    const base = plain.pageLayout!.overlay!.overlaySnapshot!;
    const moved = { ...base, shapes: [{ ...box, x: 90 }] };
    const merged = mergeOverlaySnapshot(base, moved, snapshot);
    expect(merged.shapes[0].x).toBe(90);
    expect(merged.extensions).toEqual(snapshot.extensions);
  });

  it("keeps rows two devices add at once to the same figure", () => {
    // A note which has had a reference: the map of rows is there.
    const start = removeReference(addReference(addReference(note(), { type: "shape", shapeId: "box" }, book, "r0"), { type: "shape", shapeId: "box" }, web, "r1"), "r1");
    const a = new SharedDocument();
    a.initialize(JSON.parse(JSON.stringify(start)) as ObjectValue, { sharedDocumentId: "shared-1", epoch: 1 });
    const b = new SharedDocument(a.snapshot());
    const edit = (replica: SharedDocument, change: (doc: SigmaDocument) => SigmaDocument) => {
      const before = replica.project();
      replica.change(before, JSON.parse(JSON.stringify(change(reopen(before)))) as ObjectValue);
    };
    edit(a, doc => addReference(doc, { type: "shape", shapeId: "box" }, web, "ra"));
    edit(b, doc => addReference(doc, { type: "shape", shapeId: "box" }, book, "rb"));
    const first = a.snapshot(), second = b.snapshot();
    a.applyUpdate(second);
    b.applyUpdate(first);
    expect(a.project()).toEqual(b.project());
    expect(referencesOf(reopen(a.project()), "shape:box").map(r => r.key).sort()).toEqual(["r0", "ra", "rb"]);
  });

  it("names handwriting by a key of its own that follows the eraser and the lasso", () => {
    const strokes = [line(100), line(120)];
    const chosen = ownerOfChoice(note([box, ...strokes]), strokes)!;
    expect(chosen.owner.type).toBe("ink");
    let doc = addReference(chosen.doc, chosen.owner, web);
    // The same strokes chosen again are the same handwriting.
    expect(ownerOfChoice(doc, strokes.slice().reverse())!.owner).toEqual(chosen.owner);
    // The eraser cuts the first stroke in two.
    const pieces = eraseInkLine(strokes[0], { x: 120, y: 102 }, 6, false);
    expect(pieces).toHaveLength(2);
    doc = followStrokes(withInkShapes(doc, [box, ...pieces, strokes[1]]), new Map([[strokes[0].id, pieces]]));
    const key = chosen.owner.type === "ink" ? chosen.owner.key : "";
    expect(new Set(inkMembers(doc, key))).toEqual(new Set([...pieces.map(p => p.id), strokes[1].id]));
    // Moved by the lasso: the ids stay.
    doc = withInkShapes(doc, inkShapes(doc).map(s => s.type === "line" ? { ...s, x: s.x + 30 } : s));
    expect(referencedOwners(doc)).toHaveLength(1);
    expect(referencedOwners(doc)[0].shapes).toHaveLength(3);
    // Erased as a whole: passed over, kept for an undo elsewhere, and left out of a copy of the note.
    const erased = followStrokes(withInkShapes(doc, [box]), new Map([...pieces, strokes[1]].map(s => [s.id, []])));
    expect(referencedOwners(erased)).toEqual([]);
    expect(referencesOf(erased, chosen.owner)).toHaveLength(1);
    expect(referencesOf(reopen(withInkShapes(erased, inkShapes(doc))), chosen.owner)).toHaveLength(1);
    expect(referencesOf(withoutLostReferences(erased), chosen.owner)).toEqual([]);
  });

  it("goes on with a figure which was cut into pieces, on it and to it", () => {
    let doc = addReference(note(), { type: "shape", shapeId: "box" }, web, "r1");
    doc = addReference(doc, { type: "block", blockId: "a" }, { kind: "place", shapeId: "box" }, "r2");
    // The box of another note is another box.
    doc = addReference(doc, { type: "block", blockId: "a" }, { kind: "place", shapeId: "box", note: "doc_other" }, "r3");
    const cut = followShapes(withInkShapes(doc, [{ ...box, id: "rest" }]), new Map([["box", "rest"]]));
    expect(referencesOf(cut, "shape:rest")).toMatchObject([{ ...web, key: "r1" }]);
    expect(referencesOf(cut, "shape:box")).toEqual([]);
    expect(referencesOf(cut, "block:a").map(r => r.kind === "place" && r.shapeId)).toEqual(["rest", "box"]);
    expect(reopen(cut)).toEqual(cut);
    expect(followShapes(doc, new Map([["other", "rest"]]))).toBe(doc);
  });

  it("goes on with the figure which handwriting becomes, once all that is left of it has become that", () => {
    const strokes = [line(100), line(120)], other = line(300);
    const made = ownerOfChoice(note([box, ...strokes, other]), strokes)!, place = placeOfChoice(made.doc, strokes)!.place;
    let doc = addReference(made.doc, made.owner, web, "r1");
    doc = addReference(doc, { type: "shape", shapeId: "box" }, { kind: "place", ...place }, "r2");
    // The handwriting of another note is not this one.
    doc = addReference(doc, { type: "shape", shapeId: "box" }, { kind: "place", ...place, note: "doc_other" }, "r3");
    expect(followIntoShape(doc, new Set([strokes[0].id, other.id]), "formula")).toBe(doc);
    const became = followIntoShape(doc, new Set([...strokes, other].map(s => s.id)), "formula");
    expect(referencesOf(became, "shape:formula")).toMatchObject([{ ...web, key: "r1" }]);
    expect(referencesOf(became, made.owner)).toEqual([]);
    expect(referencesOf(became, "shape:box").map(r => r.kind === "place" && [r.shapeId, r.ink, r.note]))
      .toEqual([["formula", undefined, undefined], [undefined, place.ink, "doc_other"]]);
    expect(reopen(became)).toEqual(became);
    const erased = withInkShapes(doc, inkShapes(doc).filter(s => s.id !== strokes[1].id));
    expect(referencesOf(followIntoShape(erased, new Set([strokes[0].id]), "formula"), "shape:formula")).toHaveLength(1);
  });

  it("does not tidy rows of what was deleted, so that an undo brings them back", () => {
    const doc = addReference(note(), { type: "shape", shapeId: "box" }, web);
    const gone = withInkShapes(doc, []);
    expect(referencedOwners(gone)).toEqual([]);
    expect(referencesOf(gone, "shape:box")).toHaveLength(1);
    expect(referencedOwners(withInkShapes(gone, [box]))).toHaveLength(1);
    expect(findPlace(gone, { shapeId: "box" })).toBe("missing");
    expect(findPlace(doc, { shapeId: "box" })).toBe("found");
    expect(findPlace(doc, { blockId: "a" })).toBe("found");
  });

  it("gives copies the rows with new keys, pointing a copy in another note back to this one", () => {
    const strokes = [line(100), line(120)];
    const made = ownerOfChoice(note([box, ...strokes]), strokes)!;
    let doc = addReference(made.doc, made.owner, book, "ink-row");
    const place = placeOfChoice(doc, [box])!;
    doc = addReference(place.doc, made.owner, { kind: "place", ...place.place }, "to-box");
    doc = addReference(doc, { type: "shape", shapeId: "box" }, web, "box-row");
    const copied = referencesToCopy(doc, ["box", ...strokes.map(s => s.id)])!;
    expect(copied.owners).toHaveLength(2);
    const renamed = new Map([["box", "box2"], [strokes[0].id, "s1"], [strokes[1].id, "s2"]]);
    const here = copyReferences(withInkShapes(doc, [...inkShapes(doc), { ...box, id: "box2" }]), copied, renamed);
    const copy = referencesOf(here, "shape:box2");
    expect(copy).toHaveLength(1);
    expect(copy[0].key).not.toBe("box-row");
    const other = copyReferences({ ...note([]), docId: "other" }, copied, renamed);
    const inkCopy = referencedOwners(withInkShapes(other, [line(1), line(2)].map((s, i) => ({ ...s, id: `s${i + 1}` }))));
    expect(inkCopy).toHaveLength(1);
    expect(inkCopy[0].references.find(r => r.kind === "place")).toMatchObject({ shapeId: "box", note: doc.docId, noteTitle: "ノート" });
    // Only part of the handwriting copied: it does not go along.
    expect(referencesToCopy(doc, [strokes[0].id])).toBeUndefined();
  });
});
