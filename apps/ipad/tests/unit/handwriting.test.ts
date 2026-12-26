import { describe, expect, it, vi } from "vitest";
import type { InkChunk, InkPin, InkStroke, OverlayShape, SigmaBlock, SigmaDocument } from "@/features/document";
import { getDefaultPageLayout } from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";
import { handwriting, type Handwriting } from "../../handwriting";
import { noteInk } from "../../note-text";
import { handwritingReader } from "../../read-handwriting";
import type { callNative } from "../../shared/native";

const section = (id: string) => ({ type: "pageSection", id }) as SigmaBlock;
const line = (id: string, text: string, ...more: object[]) => ({ type: "paragraph", id, children: [{ type: "text", text }, ...more] }) as SigmaBlock;
const stroke = (id: string, pin: InkPin, more: Partial<InkStroke> = {}): InkStroke => ({ id, brush: "pen", color: "#111111", width: 2, data: "data-" + id, pin, ...more });
const onSheet = (id: string, sectionId: string, leaf: number, more?: Partial<InkStroke>) => stroke(id, { type: "sheet", sectionId, leaf, dx: 10, dy: 20 }, more);
const layer = (chunkId: string, more: object = {}) => ({ id: "layer-" + chunkId, type: "inkLayer", x: 0, y: 0, props: { chunkId }, ...more }) as OverlayShape;
const note = (content: SigmaBlock[], strokes: InkStroke[] | InkChunk[], shapes: OverlayShape[] = []): SigmaDocument => ({ ...createBlankDocument("ノート"), version: "2.1", content,
  pageLayout: { ...getDefaultPageLayout(), overlay: { overlaySnapshot: { version: 1, assets: {}, shapes } } } as SigmaDocument["pageLayout"],
  ink: { chunks: strokes.length && "strokes" in strokes[0] ? strokes as InkChunk[] : [{ id: "chunk", strokes: strokes as InkStroke[] }] } });
const said = (doc: SigmaDocument) => handwriting(doc).map(({ page, strokes }) => `${page ?? "?"}: ${strokes.map(({ id }) => id).join(" ")}`);

describe("what is written by hand in a note", () => {
  it("is told sheet by sheet, with the page each is on and where its strokes lie now", () => {
    const doc = note([section("one"), section("two"), section("three")], [onSheet("d", "three", 0), onSheet("a", "one", 0), onSheet("c", "two", 0), onSheet("b", "one", 0)]);
    expect(said(doc)).toEqual(["1: a b", "2: c", "3: d"]);
    expect(handwriting(doc)[1].strokes).toEqual([{ id: "c", x: 10, y: 20, data: "data-c" }]);
    // The text which made more pages is gone. What was written there is on the pages which come now, and makes none.
    expect(said(note([section("one"), section("two"), section("three")], [onSheet("c", "one", 2), onSheet("b", "two", 0), onSheet("d", "three", 0)]))).toEqual(["2: b", "3: c", "3: d"]);
  });

  it("does not name a page which only the text laid out would tell", () => {
    const long = Array.from({ length: 60 }, (_, i) => line("l" + i, "長い本文".repeat(30)));
    const doc = note([section("one"), ...long, section("two"), section("three")], [onSheet("a", "one", 1), onSheet("b", "two", 0), onSheet("c", "three", 0),
      stroke("d", { type: "text", blockId: "l59", offset: 3, dx: 1, dy: 2 })]);
    // The sheets of the first section are counted from its beginning. How many its text fills is not known, nor on which of them a line is.
    expect(said(doc)).toEqual(["?: d", "2: a", "?: b", "?: c"]);
    // A few words leave no doubt.
    expect(said(note([section("one"), line("l", "短い"), section("two")], [onSheet("b", "two", 0), stroke("d", { type: "text", blockId: "l", offset: 0, dx: 1, dy: 2 })]))).toEqual(["1: d", "2: b"]);
  });

  it("hangs on what it was written on: a line with its formulas, a figure, or nothing", () => {
    const formula = { type: "mathInline", id: "f", tex: "x^2", display: "inline" }, box = { id: "box", type: "text", x: 5, y: 6, props: { w: 200, h: 100, blocks: [] } } as unknown as OverlayShape;
    const doc = note([section("one"), line("l", "式", formula)], [
      stroke("a", { type: "text", blockId: "l", offset: 1, dx: 3, dy: -4 }), stroke("b", { type: "formula", mathInlineId: "f", rx: .5, ry: .5 }),
      stroke("c", { type: "text", blockId: "l", offset: 0, dx: 60, dy: 0, edge: true }), stroke("d", { type: "figure", shapeId: "box", rx: .5, ry: -.25 }), stroke("e", { type: "free" }),
    ], [box]);
    expect(handwriting(doc).map(({ strokes }) => strokes)).toEqual([
      [{ id: "a", x: 3, y: -4, on: "1", data: "data-a" }, { id: "b", data: "data-b" }, { id: "c", x: 60, y: 0, on: "0 edge", data: "data-c" }],
      [{ id: "d", x: 100, y: -25, data: "data-d" }], [{ id: "e", data: "data-e" }],
    ]);
  });

  it("leaves out markers and tapes, and the layers which are not shown", () => {
    const chunk = (id: string, ...more: Partial<InkStroke>[]): InkChunk => ({ id, strokes: [onSheet(id, "one", 0), ...more.map((some, i) => onSheet(id + i, "one", 0, some))] });
    const doc = note([section("one")], [chunk("seen", { brush: "highlighter" }, { brush: "tape" }, { brush: "fountain" }), chunk("away"), chunk("inGroup")],
      [{ id: "group", type: "group", x: 0, y: 0, props: { w: 1, h: 1 }, hidden: true } as unknown as OverlayShape, layer("seen"), layer("away", { hidden: true }), layer("inGroup", { parentId: "group" })]);
    expect(said(doc)).toEqual(["1: seen seen2"]);
  });

  it("is nothing in a note without strokes, or in a file which is no note", () => {
    expect(handwriting(note([section("one")], []))).toEqual([]);
    expect(handwriting(createBlankDocument("教材"))).toEqual([]);
    expect(["", "{", "null", "3", "{}", '{"content":3,"ink":{"chunks":[{"strokes":[{}]}]}}'].map(noteInk)).toEqual(Array(6).fill("[]"));
    const doc = note([section("one")], [onSheet("a", "one", 0)]);
    expect(JSON.parse(noteInk(JSON.stringify(doc)))).toEqual(handwriting(doc));
  });
});

describe("the handwriting of an open note, for the search in it", () => {
  /** The app: it knows some sheets, and reads the others when the page waits for them. A stroke is read as its name. */
  function app(known: string[] = []) {
    const asked: string[] = [], held: (() => void)[] = [];
    const native = vi.fn(async (_method: string, { session, writing, waits }: Record<string, unknown>) => {
      const sheets = (JSON.parse(writing as string) as Handwriting[]).map(({ strokes }) => strokes.map(({ id }) => id));
      asked.push(`${session ?? "shared"} ${sheets.join(" ")}${waits ? " waits" : ""}`);
      if (waits) await new Promise<void>(done => held.push(done));
      return sheets.map(ids => waits || ids.every(id => known.includes(id)) ? { text: ids.join(""), at: ids.map((_, i) => i) } : null);
    });
    return { asked, held, native: native as unknown as typeof callNative };
  }
  const told = (tell: ReturnType<typeof vi.fn>) => tell.mock.calls.map(([sheets, reading]) => [sheets.map(({ text, strokes, at }: { text: string; strokes: string[]; at: number[] }) => `${text}: ${strokes} at ${at}`), reading]);
  const three = (...more: InkStroke[]) => note([section("one")], [onSheet("a", "one", 0), onSheet("b", "one", 0), onSheet("c", "one", 1), onSheet("d", "one", 2), ...more]);

  it("is told at once as far as the app knows it, and then sheet by sheet as it is read", async () => {
    const { asked, held, native } = app(["c"]), tell = vi.fn();
    handwritingReader("the-note", native)(three(), tell);
    await vi.waitFor(() => expect(held).toHaveLength(1));
    expect(told(tell)).toEqual([[["c: c at 0"], true]]);
    held[0]();
    await vi.waitFor(() => expect(held).toHaveLength(2));
    held[1]();
    await vi.waitFor(() => expect(tell).toHaveBeenCalledTimes(3));
    expect(told(tell).slice(1)).toEqual([[["ab: a,b at 0,1", "c: c at 0"], true], [["ab: a,b at 0,1", "c: c at 0", "d: d at 0"], false]]);
    expect(asked).toEqual(["the-note a,b c d", "the-note a,b waits", "the-note d waits"]);
  });

  it("is asked for again only where it has changed, and not at all where it has not", async () => {
    const { asked, native } = app(["a", "b", "c", "d", "e"]), read = handwritingReader(undefined, native), first = vi.fn(), second = vi.fn(), third = vi.fn();
    read(three(), first);
    await vi.waitFor(() => expect(first).toHaveBeenCalledTimes(1));
    read(three(), second);
    // Nobody waits for the app then: the words are there with the first letter.
    expect(told(second)).toEqual([[["ab: a,b at 0,1", "c: c at 0", "d: d at 0"], false]]);
    read(three(onSheet("e", "one", 1)), third);
    await vi.waitFor(() => expect(told(third)).toEqual([[["ab: a,b at 0,1", "ce: c,e at 0,1", "d: d at 0"], false]]));
    // A stroke which was moved may stand in another word.
    const moved = note([section("one")], [onSheet("a", "one", 0), stroke("b", { type: "sheet", sectionId: "one", leaf: 0, dx: 90, dy: 20 })]), last = vi.fn();
    read(moved, last);
    await vi.waitFor(() => expect(last).toHaveBeenCalledTimes(1));
    expect(asked).toEqual(["shared a,b c d", "shared c,e", "shared a,b"]);
  });

  it("goes nowhere once nobody looks any more, and ends where nothing reads it", async () => {
    const { asked, held, native } = app(), tell = vi.fn(), stop = handwritingReader("the-note", native)(three(), tell);
    await vi.waitFor(() => expect(held).toHaveLength(1));
    stop();
    held[0]();
    await new Promise(done => setTimeout(done));
    expect([tell.mock.calls.length, asked.length]).toEqual([1, 2]);

    const none = vi.fn();
    handwritingReader("the-note", async () => { throw new Error("COLLABORATION_NOT_CONFIGURED"); })(three(), none);
    await vi.waitFor(() => expect(told(none).at(-1)).toEqual([[": a,b at ", ": c at ", ": d at "], false]));
    const empty = vi.fn();
    handwritingReader("the-note", native)(createBlankDocument("教材"), empty);
    expect(told(empty)).toEqual([[[], false]]);
  });
});
