import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { InkPin, InkStroke, SigmaDocument } from "@/features/document";
import { InkOutbox, type InkCommitTransport } from "@/features/collaboration/client/ink-outbox";
import { InkSession } from "@/features/collaboration/client/ink-session";
import { emptiedInkChunks, inkIntentOf, splitInkEdit } from "@/features/collaboration/model/ink-commit";
import { splitInkForSharing } from "@/features/collaboration/model/ink-units";
import { SharedDocument } from "@/features/collaboration/model/shared-document";
import type { ObjectValue } from "@/features/collaboration/model/value";
import { createBlankDocument } from "@/lib/blank-document";
import { appendSheet, removeSheet, settleNotebookEdit } from "@/lib/notebook";
import { addInkStrokes, allInkStrokes, createInkStroke, mapInkStrokes } from "@/lib/notebook-ink";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { InkServer } from "../../tests/helpers/ink-server-role";
import { inkFolder } from "./ink-folder";

/**
 * A page and the strokes on it are two writes. When one person removes a page at the moment another writes on it, the strokes
 * reach the service after the removal, which knew nothing of them.
 */
const roots: string[] = [];
// The waiting is measured with the date. Everything else runs in real time.
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); });
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map(root => fs.rm(root, { recursive: true, force: true })));
});
const pass = (ms: number) => vi.setSystemTime(Date.now() + ms);
/** Longer than the edits of one change take to arrive one after the other. */
const LONG = 5000;

const p = (id: string) => ({ type: "paragraph", id, children: [{ type: "text", text: id }] });
const S = (id: string) => ({ type: "pageSection", id });
const material = () => parseSigmaDocument({ ...createBlankDocument("手書き"), docId: "doc_ink_pages", version: "2.1", content: [S("s0"), p("a"), S("s1"), p("b"), p("c")] });
const json = (value: unknown): ObjectValue => JSON.parse(JSON.stringify(value)) as ObjectValue;
const drawn = (id: string, pin: InkPin): InkStroke => ({
  ...createInkStroke(Array.from({ length: 8 }, (_, k) => ({ x: id.length + k * 2, y: k, pressure: 0.5, time: k * 8 })), "pen", "#222222", 2, pin), id,
});
const at = (id: string, sectionId: string, dx = 0) => drawn(id, { type: "sheet", sectionId, leaf: 0, dx, dy: 40 });
const on = (id: string, blockId: string) => drawn(id, { type: "text", blockId, offset: 0, dx: 1, dy: 2 });
const ids = (strokes: readonly InkStroke[]) => strokes.map(({ id }) => id).sort();
const kept = (server: InkServer) => ids(allInkStrokes(server.check()));

/** One device with the notebook. Opened again in the same `folder`, it is the same device. */
async function device(server: InkServer, folder?: string, more: Partial<InkCommitTransport> = {}) {
  if (!folder) roots.push(folder = await fs.mkdtemp(path.join(os.tmpdir(), "sigma-ink-pages-")));
  const session = await InkSession.open(inkFolder(path.join(folder, "ink")), server.fetch(), {
    post: async request => server.commit(request), latest: async () => server.fetch(), ...more,
  });
  const see = () => session.project(session.accepted.body);
  const change = async (edit: (now: SigmaDocument) => SigmaDocument) => {
    const now = see();
    await session.queue(inkIntentOf(now, settleNotebookEdit(edit(now), now)), null);
  };
  return {
    folder, session, see, change,
    write: async (...strokes: InkStroke[]) => { await change(now => addInkStrokes(now, strokes)); return session.flush(() => false); },
    /** What an exchange with the service does: reads what there is, sees to the strokes whose page went, and sends what waits. */
    sync: async () => { await session.refresh(); await session.settlePages(); return session.flush(() => false); },
  };
}

/** Another person, who edits the body from what they see. Strokes are erased by `ink`, after the body as in the app. */
async function person(server: InkServer) {
  const theirs = await device(server);
  const body = new SharedDocument(server.body.snapshot()), history = body.createUndoManager();
  const send = (edit: () => void) => {
    body.applyUpdate(server.body.snapshot());
    const known = body.vector();
    edit();
    expect(server.updates(body.difference(known))).toBeUndefined();
  };
  return {
    /** Removes a page as the app does, and returns the second half: the erasing of the strokes seen on it. */
    remove(section: string): () => Promise<unknown> {
      const now = theirs.see(), { intent, body: next } = splitInkEdit(now, settleNotebookEdit(removeSheet(now, section), now));
      send(() => body.change(json(splitInkForSharing(now).document), json(splitInkForSharing(next).document)));
      return async () => { await theirs.session.queue(intent, null); return theirs.session.flush(() => false); };
    },
    edit(change: (now: SigmaDocument) => SigmaDocument) {
      send(() => { const now = body.project() as unknown as SigmaDocument; body.change(json(now), json(change(now))); });
    },
    undo: () => send(() => { history.undo(); }),
    look: () => theirs.sync(),
  };
}

/** A notebook with a stroke `first` on its first page, so that the layer stays when the second page goes. */
async function notebook() {
  const server = new InkServer(material()), writer = await device(server);
  await writer.write(at("first", "s0"));
  return { server, writer };
}

describe("a page removed at the moment this device writes on it", () => {
  it("takes its stroke out of the material and asks about it, once", async () => {
    const { server, writer } = await notebook(), other = await person(server);
    // The writer has not heard of the removal when the stroke goes.
    other.remove("s1");
    expect(await writer.write(at("late", "s1", 10))).toEqual({ status: "idle" });
    expect(kept(server)).toEqual(["first", "late"]);

    await writer.sync();
    // It would lie over what is on another page now. The person who removed the page may still be erasing it.
    expect(ids(allInkStrokes(writer.see()))).toEqual(["first"]);
    expect(writer.session.stash()).toEqual([]);
    pass(LONG);
    expect(await writer.sync()).toEqual({ status: "idle" });
    expect(kept(server)).toEqual(["first"]);
    expect(writer.session.stash()).toMatchObject([{ id: "late", pin: { sectionId: "s1", dx: 10 } }]);

    // Thrown away, it does not come back.
    await writer.session.takeStash();
    pass(LONG);
    await writer.sync();
    pass(LONG);
    await writer.sync();
    expect([kept(server), writer.session.stash()]).toEqual([["first"], []]);
  });

  it("asks to be woken when it is time to look, and once for each change", async () => {
    const server = new InkServer(material()), wake = vi.fn();
    const writer = await device(server, undefined, { wake });
    await writer.write(at("first", "s0"), at("second", "s1"));
    const other = await person(server);
    const before = server.body.vector();
    other.edit(now => ({ ...now, metadata: { ...now.metadata, title: "別の題" } }));
    writer.session.applyBody(server.body.difference(before));
    expect(wake).not.toHaveBeenCalled();
    const erase = other.remove("s1");
    writer.session.applyBody(server.body.difference(before));
    expect(wake).toHaveBeenCalledOnce();
    expect(wake.mock.calls[0][0]).toBeLessThan(LONG);
    other.edit(now => ({ ...now, metadata: { ...now.metadata, title: "また別の題" } }));
    writer.session.applyBody(server.body.difference(before));
    await erase();
    pass(LONG);
    await writer.sync();
    pass(LONG);
    await writer.sync();
    expect(wake).toHaveBeenCalledOnce();
  });

  it("leaves a page removed with its strokes to the person who removed it, whose erasing comes after the page", async () => {
    const { server, writer } = await notebook();
    await writer.write(at("seen", "s1"));
    const other = await person(server), erase = other.remove("s1");
    await writer.sync();
    pass(1000);
    await writer.sync();
    expect(kept(server)).toEqual(["first", "seen"]);
    await erase();
    pass(LONG);
    await writer.sync();
    expect([kept(server), writer.session.stash(), writer.session.list()]).toEqual([["first"], [], []]);
  });

  it("does nothing on the devices which did not send the stroke", async () => {
    const { server, writer } = await notebook(), third = await device(server), other = await person(server);
    other.remove("s1");
    await writer.write(at("late", "s1"));
    for (const each of [third, other]) await ("sync" in each ? each.sync() : each.look());
    pass(LONG);
    for (const each of [third, other]) await ("sync" in each ? each.sync() : each.look());
    expect(kept(server)).toEqual(["first", "late"]);
    expect(third.session.stash()).toEqual([]);
    // Nor do they see it over another page meanwhile, and their own edits leave it to its writer.
    expect(ids(allInkStrokes(third.see()))).toEqual(["first"]);
    await third.write(at("theirs", "s0", 30));
    await third.change(now => mapInkStrokes(now, stroke => stroke.id === "first" ? null : stroke));
    await third.sync();
    expect(kept(server)).toEqual(["late", "theirs"]);
    await writer.sync();
    pass(LONG);
    await writer.sync();
    expect(kept(server)).toEqual(["theirs"]);
    expect(ids(writer.session.stash())).toEqual(["late"]);
  });

  it("still has the stroke for its writer when someone else takes away the page of all others in its layer", async () => {
    const { server, writer } = await notebook(), other = await person(server);
    other.edit(now => appendSheet(now));
    other.remove("s1");
    await writer.write(at("late", "s1"));
    const third = await device(server), now = third.see(), next = settleNotebookEdit(removeSheet(now, "s0"), now);
    // To this person the layer is empty then, and goes with the page.
    expect(emptiedInkChunks(now, next)).toHaveLength(1);
    await third.session.queue(splitInkEdit(now, next, { unplace: emptiedInkChunks(now, next), revisions: third.session.accepted.revisions }).intent, null);
    expect(await third.sync()).toEqual({ status: "idle" });
    expect([kept(server), third.session.stash()]).toEqual([["late"], []]);
    await writer.sync();
    pass(LONG);
    await writer.sync();
    expect([kept(server), ids(writer.session.stash())]).toEqual([[], ["late"]]);
  });

  it("sees to it when the notebook is opened again, if the app was closed right after writing", async () => {
    const { server, writer } = await notebook(), other = await person(server);
    other.remove("s1");
    await writer.write(at("late", "s1"));
    const again = await device(server, writer.folder);
    await again.sync();
    expect(again.session.stash()).toEqual([]);
    pass(LONG);
    await again.sync();
    expect(kept(server)).toEqual(["first"]);
    expect(ids(again.session.stash())).toEqual(["late"]);
    expect(ids((await device(server, writer.folder)).session.stash())).toEqual(["late"]);
  });

  it("sees to a stroke whose answer never came, too", async () => {
    const { server, writer } = await notebook(), other = await person(server);
    let lost = true;
    const again = await device(server, writer.folder, { post: async request => {
      const answer = server.commit(request);
      if (lost) throw new Error("socket hang up");
      return answer;
    } });
    other.remove("s1");
    expect(await again.write(at("late", "s1"))).toEqual({ status: "lost" });
    lost = false;
    await again.sync();
    expect(kept(server)).toEqual(["first", "late"]);
    pass(LONG);
    await again.sync();
    expect([kept(server), ids(again.session.stash())]).toEqual([["first"], ["late"]]);
  });

  it("knows its strokes when it hears of the removal after the request was made and before it is sent", async () => {
    const { server, writer } = await notebook(), other = await person(server), { replace } = InkOutbox.prototype;
    await writer.change(now => addInkStrokes(now, [at("early", "s0", 5)]));
    await writer.change(now => addInkStrokes(now, [at("late", "s1"), on("onB", "b")]));
    other.remove("s1");
    vi.spyOn(InkOutbox.prototype, "replace").mockImplementationOnce(async function (this: InkOutbox, ...request) {
      const kept = await replace.apply(this, request);
      writer.session.applyBody(server.body.snapshot());
      return kept;
    });
    expect(await writer.session.flush(() => false)).toEqual({ status: "idle" });
    expect(kept(server)).toEqual(["early", "first", "late", "onB"]);
    pass(LONG);
    await writer.sync();
    expect([kept(server), ids(writer.session.stash())]).toEqual([["early", "first"], ["late", "onB"]]);
  });

  it("does not ask about a stroke which its writer erased, or moved to another page, before it was time", async () => {
    const { server, writer } = await notebook(), other = await person(server);
    await writer.write(at("moved", "s1"));
    await other.look();
    other.remove("s1");
    await writer.write(at("late", "s1", 20));
    await writer.change(now => mapInkStrokes(now, stroke => stroke.id === "late" ? null : stroke.id === "moved" ? { ...stroke, pin: { ...stroke.pin, sectionId: "s0" } as InkPin } : stroke));
    await writer.session.refresh();
    pass(LONG);
    await writer.session.settlePages();
    pass(LONG);
    await writer.sync();
    expect(kept(server)).toEqual(["first", "moved"]);
    expect(writer.session.stash()).toEqual([]);
  });

  it("goes by the page of the text which a stroke is written on, and leaves it when only that text went", async () => {
    const { server, writer } = await notebook(), other = await person(server);
    await writer.write(on("onB", "b"));
    other.edit(now => ({ ...now, content: now.content.filter(({ id }) => id !== "b") }));
    await writer.sync();
    pass(LONG);
    await writer.sync();
    expect([kept(server), writer.session.stash()]).toEqual([["first", "onB"], []]);

    const next = await person(server);
    next.remove("s1");
    await writer.write(on("onC", "c"));
    await writer.sync();
    pass(LONG);
    await writer.sync();
    expect([kept(server), ids(writer.session.stash())]).toEqual([["first"], ["onB", "onC"]]);
  });

  it("does the same for a page whose adding was taken back", async () => {
    const { server, writer } = await notebook(), other = await person(server);
    other.edit(now => appendSheet(now));
    await writer.sync();
    const added = writer.see().content.at(-1)!.id;
    expect(added).not.toBe("c");
    other.undo();
    await writer.write(at("late", added));
    await writer.sync();
    pass(LONG);
    await writer.sync();
    expect([kept(server), ids(writer.session.stash())]).toEqual([["first"], ["late"]]);
  });
});

describe("a page that comes back while its writer is still asked", () => {
  async function asked() {
    const { server, writer } = await notebook(), other = await person(server);
    other.remove("s1");
    await writer.write(at("late", "s1", 10));
    await writer.sync();
    pass(LONG);
    await writer.sync();
    expect([kept(server), ids(writer.session.stash())]).toEqual([["first"], ["late"]]);
    return { server, writer, other };
  }

  it("has the stroke again, where it was, and the question is gone", async () => {
    const { server, writer, other } = await asked();
    other.undo();
    await writer.sync();
    expect(ids(writer.session.stash())).toEqual(["late"]);
    pass(LONG);
    await writer.sync();
    expect(writer.session.stash()).toEqual([]);
    const back = allInkStrokes(server.check()).filter(({ id }) => id !== "first");
    // An erased id is never used again.
    expect(back).toMatchObject([{ pin: at("late", "s1", 10).pin, data: at("late", "s1").data }]);
    expect(back[0].id).not.toBe("late");
    pass(LONG);
    await writer.sync();
    expect(kept(server)).toHaveLength(2);
    expect((await device(server, writer.folder)).session.stash()).toEqual([]);

    // The page can go once more.
    other.remove("s1");
    await writer.sync();
    pass(LONG);
    await writer.sync();
    expect([kept(server), ids(writer.session.stash())]).toEqual([["first"], [back[0].id]]);
  });

  it("does not have it twice when the person who took the removal back put it there already", async () => {
    const { server, writer, other } = await asked();
    other.undo();
    const theirs = await device(server);
    await theirs.write({ ...at("late", "s1", 10), id: "same" });
    await writer.sync();
    pass(LONG);
    await writer.sync();
    expect([kept(server), writer.session.stash()]).toEqual([["first", "same"], []]);
    expect((await device(server, writer.folder)).session.stash()).toEqual([]);
  });

  it("does not have a stroke which its writer has thrown away or put on a new page", async () => {
    const { server, writer, other } = await asked();
    expect(ids(await writer.session.takeStash())).toEqual(["late"]);
    other.undo();
    await writer.sync();
    pass(LONG);
    await writer.sync();
    expect([kept(server), writer.session.stash()]).toEqual([["first"], []]);
  });

  it("also has a stroke which was never sent, because its page had gone first", async () => {
    const { server, writer } = await notebook(), other = await person(server);
    let connected = false;
    const away = await device(server, writer.folder, { post: async request => {
      if (!connected) throw new Error("socket hang up");
      return server.commit(request);
    } });
    expect(await away.write(at("unsent", "s1"))).toEqual({ status: "lost" });
    other.remove("s1");
    connected = true;
    await away.sync();
    expect([kept(server), ids(away.session.stash())]).toEqual([["first"], ["unsent"]]);
    other.undo();
    await away.sync();
    pass(LONG);
    await away.sync();
    expect(away.session.stash()).toEqual([]);
    expect(allInkStrokes(server.check())).toMatchObject([{ id: "first" }, { pin: { sectionId: "s1" } }]);
  });
});

describe("the app stops while strokes are taken out or put back", () => {
  /** The next write that waits is not kept: the disk is full, or the app ends there. */
  const stop = () => vi.spyOn(InkOutbox.prototype, "add").mockRejectedValueOnce(new Error("ENOSPC"));

  it("neither loses a stroke nor asks about it twice", async () => {
    const { server, writer } = await notebook(), other = await person(server);
    other.remove("s1");
    await writer.write(at("late", "s1"));
    await writer.sync();
    pass(LONG);
    stop();
    await expect(writer.sync()).rejects.toThrow("ENOSPC");
    // Kept aside before it is taken out.
    expect(kept(server)).toEqual(["first", "late"]);
    const again = await device(server, writer.folder);
    expect(ids(again.session.stash())).toEqual(["late"]);
    await again.sync();
    pass(LONG);
    await again.sync();
    expect([kept(server), ids(again.session.stash())]).toEqual([["first"], ["late"]]);

    other.undo();
    await again.sync();
    pass(LONG);
    stop();
    await expect(again.sync()).rejects.toThrow("ENOSPC");
    expect(ids(again.session.stash())).toEqual(["late"]);
    // The app ends when the write is kept, and the stash still has the stroke.
    const folder = path.join(writer.folder, "ink"), stash = await fs.readFile(path.join(folder, "stash.json"), "utf8");
    await again.session.settlePages();
    expect(again.session.list()).toHaveLength(1);
    await fs.writeFile(path.join(folder, "stash.json"), stash);
    const last = await device(server, writer.folder);
    expect(last.session.stash()).toEqual([]);
    await last.sync();
    pass(LONG);
    await last.sync();
    expect(kept(server)).toHaveLength(2);
    expect((await device(server, writer.folder)).session.stash()).toEqual([]);
  });
});
