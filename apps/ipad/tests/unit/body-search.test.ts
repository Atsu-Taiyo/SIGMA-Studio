import { describe, expect, it, vi } from "vitest";
import { documentSearchText, type SigmaBlock, type SigmaDocument } from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";
import { toIndexedText } from "@/lib/workspace-body-search";
import type { WorkspaceBodySearchUpdate } from "@/lib/workspace-body-search-contract";
import { createBodySearch, type SearchedFile, type SearchedLibrary } from "../../body-search";
import { noteText } from "../../note-text";
import type { callNative } from "../../shared/native";

const doc = (docId: string, ...lines: string[]): SigmaDocument => ({ ...createBlankDocument("題名"), docId,
  content: lines.map((text, i) => ({ id: "line-" + i, type: "paragraph", children: [{ type: "text", text }] })) as SigmaBlock[] });
const file = (fileId: string, modified: number, more?: Partial<SearchedFile>): SearchedFile =>
  ({ fileId, documentPath: "handle-" + fileId, title: "題名", updatedAt: new Date(modified).toISOString(), stamp: String(modified), shared: false, open: false, ...more });

/** The app around the page: the words it kept from earlier, by the date of their note, and what each note says now. */
function tablet({ kept = {}, notes = {} }: { kept?: Record<string, [modified: number, text: string]>; notes?: Record<string, SigmaDocument> }) {
  const asked: string[][] = [], read: string[] = [];
  const native = async (method: string, { bodies, id }: { bodies: string[]; id: string }) => {
    if (method === "libraryTexts") {
      asked.push(bodies);
      return bodies.flatMap(body => kept[body] ? [{ body, modified: kept[body][0], text: kept[body][1] }] : []);
    }
    expect(method).toBe("libraryText");
    read.push(id);
    return notes[id] ? noteText(JSON.stringify(notes[id])) : null;
  };
  return { asked, read, search: createBodySearch(native as unknown as typeof callNative) };
}
/** Looks for it, and waits until all of it has been looked through. */
async function find(search: ReturnType<typeof createBodySearch>, query: string, library: Partial<SearchedLibrary>) {
  const updates: WorkspaceBodySearchUpdate[] = [];
  const handle = search.open({ files: [], account: null, material: async () => { throw new Error("none"); }, ...library })(update => updates.push(update))!;
  handle.setQuery(1, query);
  await vi.waitFor(() => expect(updates.at(-1)?.pending).toBe(0));
  handle.close();
  const found = new Map<string, string>();
  for (const { hits, removed } of updates) {
    for (const { fileId, excerpt: { before, match, after } } of hits) found.set(fileId, `${before}[${match}]${after}`);
    for (const id of removed) found.delete(id);
  }
  return { first: updates[0].hits.map(hit => hit.fileId), found: Object.fromEntries(found) };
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
