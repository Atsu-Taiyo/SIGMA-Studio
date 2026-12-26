// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { documentSearchText, type SigmaBlock, type SigmaDocument } from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";
import { toIndexedText } from "@/lib/workspace-body-search";
import type { WorkspaceBodySearchExcerpt, WorkspaceBodySearchUpdate } from "@/lib/workspace-body-search-contract";
import { createBodySearch, type SearchedFile, type SearchedLibrary } from "../../body-search";
import { noteText } from "../../note-text";
import type { callNative } from "../../shared/native";

const doc = (docId: string, ...lines: string[]): SigmaDocument => ({ ...createBlankDocument("題名"), docId,
  content: lines.map((text, i) => ({ id: "line-" + i, type: "paragraph", children: [{ type: "text", text }] })) as SigmaBlock[] });
const file = (fileId: string, modified: number, more?: Partial<SearchedFile>): SearchedFile =>
  ({ fileId, documentPath: "handle-" + fileId, title: "題名", updatedAt: new Date(modified).toISOString(), stamp: String(modified), shared: false, open: false, ...more });

/**
 * The app around the page: the words it kept from earlier, by the date of their note, and what each note says now. `written`: what it has read
 * of the handwriting in it, a line for each sheet. `left`: how many notes it still has to read when the search opens. `slow`: what it
 * answers waits, and is as it was when it was asked.
 */
function tablet({ kept = {}, notes = {}, written = {}, left = 0, slow = {}, sheet }: { kept?: Record<string, [modified: number, text: string]>; notes?: Record<string, SigmaDocument>;
  written?: Record<string, string>; left?: number; slow?: Record<string, Promise<unknown> | undefined>; sheet?(writing: { strokes: { id: string }[] }[], waits: boolean): Promise<unknown> }) {
  const asked: string[][] = [], read: string[] = [], searched: boolean[] = [];
  const answer = (method: string, { bodies, id, search, writing, waits }: { bodies: string[]; id: string; search: boolean; writing: string; waits: boolean }) => {
    switch (method) {
      case "libraryTexts":
        asked.push(bodies);
        return bodies.flatMap(body => kept[body] ? [{ body, modified: kept[body][0], text: kept[body][1] }] : []);
      case "libraryText":
        read.push(id);
        return notes[id] ? noteText(JSON.stringify(notes[id])) + (written[id] ?? "") : null;
      case "libraryInk":
        searched.push(search);
        return left;
      default:
        expect(method).toBe("handwriting");
        return sheet!(JSON.parse(writing), waits);
    }
  };
  const native = async (method: string, params: Parameters<typeof answer>[1]) => { const said = answer(method, params); await slow[method]; return said; };
  return { asked, read, searched, search: createBodySearch(native as unknown as typeof callNative) };
}
/** The app has read more of what is written by hand. */
const tell = (bodies: string[], left = 0) => window.dispatchEvent(new CustomEvent("sigma-handwriting", { detail: { bodies, left } }));
const shown = ({ before, match, after, written }: WorkspaceBodySearchExcerpt) => `${written ? `(${written.page ?? "?"}) ` : ""}${before}[${match}]${after}`;
/** Looks for it, for as long as it is not closed. */
function look(search: ReturnType<typeof createBodySearch>, query: string, library: Partial<SearchedLibrary>) {
  const updates: WorkspaceBodySearchUpdate[] = [];
  const handle = search.open({ files: [], account: null, material: async () => { throw new Error("none"); }, ...library })(update => updates.push(update))!;
  handle.setQuery(1, query);
  const found = () => {
    const found = new Map<string, string>();
    for (const { hits, removed } of updates) {
      for (const { fileId, excerpt } of hits) found.set(fileId, shown(excerpt));
      for (const id of removed) found.delete(id);
    }
    return Object.fromEntries(found);
  };
  return { updates, found, close: handle.close, setQuery: (query: string) => handle.setQuery(2, query), done: () => vi.waitFor(() => expect(updates.at(-1)?.pending).toBe(0)) };
}
/** Looks for it, and waits until all of it has been looked through. */
async function find(search: ReturnType<typeof createBodySearch>, query: string, library: Partial<SearchedLibrary>) {
  const { updates, found, close, done } = look(search, query, library);
  await done();
  close();
  return { first: updates[0].hits.map(hit => hit.fileId), found: found() };
}

describe("the search in the notes", () => {
  it("answers from the words which were kept, and reads only the notes which changed since", async () => {
    const { search, asked, read } = tablet({
      kept: { same: [1, noteText(JSON.stringify(doc("doc-same", "三角関数")))], changed: [1, noteText(JSON.stringify(doc("doc-changed", "三角比")))] },
      notes: { "handle-changed": doc("doc-changed", "数列"), "handle-new": doc("doc-new", "正三角形の面積") },
    });
    const files = [file("same", 1), file("changed", 2), file("new", 3)];
    const { first, found } = await find(search, "三角", { files });
    // The old words are shown until the note has been read again.
    expect(first.sort()).toEqual(["changed", "same"]);
    expect(found).toEqual({ same: "[三角]関数", new: "正[三角]形の面積" });
    expect(read.sort()).toEqual(["handle-changed", "handle-new"]);
    expect(["same", "changed", "new"].map(search.docId)).toEqual(["doc-same", "doc-changed", "doc-new"]);
    // Later on, nothing is asked for again: only the note which came in.
    const later = await find(search, "数列", { files: [...files, file("late", 4)] });
    expect(later.found).toEqual({ changed: "[数列]" });
    expect(asked).toEqual([["same", "changed", "new"], ["late"]]);
    expect(read).toHaveLength(3);
  });

  it("asks for many kept words in several turns", async () => {
    const { search, asked } = tablet({});
    await find(search, "三角", { files: Array.from({ length: 450 }, (_, i) => file("note-" + i, 1)) });
    expect(asked.map(({ length }) => length)).toEqual([200, 200, 50]);
  });

  it("reads a note which is on a screen each time, as it may say more than its file", async () => {
    const { search, read } = tablet({ notes: { "handle-open": doc("doc-open", "三角"), "handle-shut": doc("doc-shut", "三角") } });
    const files = [file("open", 1, { open: true }), file("shut", 1)];
    await find(search, "三角", { files });
    await find(search, "三角", { files });
    expect(read.filter(id => id === "handle-open")).toHaveLength(2);
    expect(read.filter(id => id === "handle-shut")).toHaveLength(1);
  });

  it("reads a shared material with its account, and forgets it when someone else signs in", async () => {
    const { search, asked, read } = tablet({}), material = vi.fn(async (id: string) => doc("doc-" + id, "共有した三角形"));
    const files = [file("shared", 1, { shared: true, documentPath: undefined })];
    expect((await find(search, "三角", { files, account: "one", material })).found).toEqual({ shared: "共有した[三角]形" });
    expect((await find(search, "三角", { files, account: "one", material })).found).toEqual({ shared: "共有した[三角]形" });
    expect(material).toHaveBeenCalledTimes(1);
    expect(search.docId("shared")).toBe("doc-shared");
    // Nothing of it is kept by the app.
    expect([asked.flat(), read]).toEqual([[], []]);
    await find(search, "三角", { files, account: "two", material });
    expect(material).toHaveBeenCalledTimes(2);
  });
});

describe("the search in what is written by hand", () => {
  const files = [file("one", 1), file("two", 1)];
  it("finds it behind the words of the text, and says on which page it is", async () => {
    const { search } = tablet({ kept: { one: [1, noteText(JSON.stringify(doc("doc-one", "本文の三角"))) + "\n1\t三角比\n3\tきれいな正三角形をここにかく\n\t円周率ｚ"], two: [1, noteText(JSON.stringify(doc("doc-two", "数列")))] } });
    // The words of the text come first, as they do in the note which is opened then.
    expect((await find(search, "三角", { files })).found).toEqual({ one: "本文の[三角]" });
    expect((await find(search, "正三角 本文", { files })).found).toEqual({ one: "[本文]の三角" });
    expect((await find(search, "正三角", { files })).found).toEqual({ one: "(3) きれいな[正三角]形をここにかく" });
    expect((await find(search, "Ｚ", { files })).found).toEqual({ one: "(?) 円周率[z]" });
    expect(search.docId("one")).toBe("doc-one");
  });

  it("finds a note as soon as it has been read, and looks at no other one again for that", async () => {
    const notes = { "handle-one": doc("doc-one", "本文"), "handle-two": doc("doc-two", "三角") }, written: Record<string, string> = {};
    const { search, read, searched } = tablet({ notes, written, left: 2 }), unread: number[] = [];
    const leave = search.watch(() => unread.push(search.unread()));
    const { found, close, done, updates } = look(search, "三角", { files });
    await done();
    expect([found(), search.unread(), searched]).toEqual([{ two: "[三角]" }, 2, [true]]);
    const before = updates.length;
    written["handle-one"] = "\n2\t三角比";
    tell(["one"], 1);
    await vi.waitFor(() => expect(found()).toEqual({ one: "(2) [三角]比", two: "[三角]" }));
    expect(updates.slice(before)).toMatchObject([{ reset: false, pending: 0, hits: [{ fileId: "one" }] }]);
    // The other one has none of it. What was read of a note may also be gone again.
    tell(["two"]);
    written["handle-one"] = "";
    tell(["one"]);
    await vi.waitFor(() => expect(found()).toEqual({ two: "[三角]" }));
    expect([read.sort(), unread.at(-1)]).toEqual([["handle-one", "handle-one", "handle-one", "handle-two", "handle-two"], 0]);
    close();
    leave();
    expect(searched).toEqual([true, false]);
    // Read while nothing was searched, it is there the next time.
    written["handle-two"] = "\n1\t円";
    tell(["two"]);
    expect((await find(search, "円", { files })).found).toEqual({ two: "(1) [円]" });
    expect((await find(search, "円", { files })).found).toEqual({ two: "(1) [円]" });
    expect(read).toHaveLength(6);
  });

  it("keeps to what was read last, when that comes while the words of the note are still on their way", async () => {
    const wait = () => { let done!: () => void; return { until: new Promise<void>(resolve => { done = resolve; }), done }; };
    const notes = { "handle-one": doc("doc-one", "本文") }, written: Record<string, string> = {}, slow: Record<string, Promise<unknown> | undefined> = {};
    const text = wait(), kept = wait(), open = [file("one", 1, { open: true })];
    slow.libraryText = text.until;
    const { search } = tablet({ notes, written, left: 1, slow }), handle = look(search, "三", { files: open });
    expect(search.unread()).toBeUndefined();
    await vi.waitFor(() => expect(search.unread()).toBe(1));
    // The app was at it twice: as the note was written in, and as the library was gone through.
    written["handle-one"] = "\n1\t三角";
    tell(["one"], 1);
    tell(["one"]);
    // It is still among those which are missing, until it is among the results.
    await vi.waitFor(() => expect(search.unread()).toBe(2));
    expect(handle.found()).toEqual({});
    slow.libraryText = undefined;
    text.done();
    await vi.waitFor(() => expect(search.unread()).toBe(0));
    expect(handle.found()).toEqual({ one: "(1) [三]角" });
    handle.setQuery("三角");
    await vi.waitFor(() => expect(handle.updates.at(-1)).toMatchObject({ queryId: 2, hits: [{ fileId: "one" }], pending: 0 }));
    handle.close();

    // The same for the words which were kept from earlier.
    slow.libraryTexts = kept.until;
    const later = tablet({ kept: { one: [1, "doc-one\n本文"] }, notes, written, left: 1, slow }), other = look(later.search, "三角", { files: [file("one", 1)] });
    await vi.waitFor(() => expect(later.asked).toHaveLength(1));
    tell(["one"]);
    await vi.waitFor(() => expect(later.search.unread()).toBe(0));
    kept.done();
    await other.done();
    expect(other.found()).toEqual({ one: "(1) [三角]" });
    other.close();
    // Each search asks anew how many there are, unless it only goes on with another listing.
    expect(later.search.unread()).toBe(0);
    await vi.waitFor(() => expect(later.search.unread()).toBeUndefined());
  });

  it("reads a shared material after the notes, with its words at hand, and nothing of another account", async () => {
    const stroke = { id: "s", brush: "pen", color: "#111111", width: 2, data: "", pin: { type: "free" } };
    const material = vi.fn(async (id: string) => ({ ...doc("doc-" + id, "共有した本文"), ink: { chunks: [{ id: "c", strokes: [stroke] }] } }) as SigmaDocument);
    const answers: (() => void)[] = [], sheet = vi.fn((_: unknown, waits: boolean) => waits ? new Promise(done => answers.push(() => done([{ text: "手で書いた三角", at: [0] }]))) : Promise.resolve([null]));
    const { search } = tablet({ left: 1, sheet }), files = [file("shared", 1, { shared: true, documentPath: undefined })];
    const first = look(search, "本文", { files, account: "one", material });
    await first.done();
    expect([first.found(), search.unread(), answers.length]).toEqual([{ shared: "共有した[本文]" }, 2, 0]);
    first.close();
    const { found, close, done } = look(search, "三角", { files, account: "one", material });
    await done();
    expect(found()).toEqual({});
    tell([], 0);
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    answers[0]();
    await vi.waitFor(() => expect(found()).toEqual({ shared: "(?) 手で書いた[三角]" }));
    expect([search.unread(), material.mock.calls.length, sheet.mock.calls.length]).toEqual([0, 1, 2]);
    close();
    // What is read for the one who has left goes nowhere: the next one has the material read anew.
    const other = look(search, "三角", { files, account: "two", material });
    await other.done();
    tell([], 0);
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    other.close();
    const third = look(search, "三角", { files, account: "three", material });
    answers[1]();
    await third.done();
    expect([search.unread(), material.mock.calls.length, third.found()]).toEqual([2, 3, {}]);
    third.close();
  });

  it("goes on without it where nothing reads handwriting", async () => {
    const material = async () => ({ ...doc("doc", "共有した本文"), ink: { chunks: [{ id: "c", strokes: [{ id: "s", brush: "pen", data: "", pin: { type: "free" } }] }] } }) as unknown as SigmaDocument;
    const search = createBodySearch(async () => { throw new Error("COLLABORATION_NOT_CONFIGURED"); });
    const { found, done, close } = look(search, "本文", { files: [file("shared", 1, { shared: true })], account: "one", material });
    await done();
    expect(found()).toEqual({ shared: "共有した[本文]" });
    await vi.waitFor(() => expect(search.unread()).toBe(0));
    close();
  });
});

describe("the words of a note, as the app reads them", () => {
  it("are its identifier and what the desktop app finds in it", () => {
    const note = doc("the-note", "式は\n２次", "次の行");
    expect(noteText(JSON.stringify(note))).toBe("the-note\n" + toIndexedText(documentSearchText(note)));
    expect(noteText(JSON.stringify(note)).split("\n")).toHaveLength(2);
  });

  it.each(["", "{", "null", "[]", "{}", '{"docId":3,"content":"x"}'])("are none in a file which is no note: %s", json => {
    expect(noteText(json)).toBe("\n");
  });
});
