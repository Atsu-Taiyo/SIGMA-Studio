import { afterEach, describe, expect, it } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { InkStroke, SigmaDocument } from "@/features/document";
import {
  acceptInkCommit, emptiedInkChunks, inkIntentOf, prepareInkCommit, readSharedNotebook, type PendingInkCommit, type SharedNotebook,
} from "@/features/collaboration/model/ink-commit";
import { createBlankDocument } from "@/lib/blank-document";
import { removeSheet, settleMergedNotebook, settleNotebookEdit } from "@/lib/notebook";
import { addInkStrokes, allInkStrokes, createInkStroke, mapInkStrokes } from "@/lib/notebook-ink";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { InkServer } from "../../tests/helpers/ink-server-role";
import { InkOutbox, sendFirstInkCommit, type InkCommitTransport } from "@/features/collaboration/client/ink-outbox";
import { inkFolder } from "./ink-folder";

const directories: string[] = [];
afterEach(async () => { await Promise.all(directories.splice(0).map((p) => fs.rm(p, { recursive: true, force: true }))); });
async function folder(): Promise<string> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "sigma-ink-outbox-"));
  directories.push(directory);
  return path.join(directory, "ink");
}

const p = (id: string) => ({ type: "paragraph", id, children: [{ type: "text", text: id }] });
const S = (id: string) => ({ type: "pageSection", id });
const material = () => parseSigmaDocument({ ...createBlankDocument("手書き"), docId: "doc_ink_outbox", version: "2.1", content: [S("s0"), p("a"), S("s1"), p("b")] });
const at = (id: string, section: string, dx: number): InkStroke => ({
  ...createInkStroke(Array.from({ length: 8 }, (_, k) => ({ x: k * 2, y: k, pressure: 0.5, time: k * 8 })), "pen", "#222222", 2,
    { type: "sheet", sectionId: section, leaf: 0, dx, dy: 40 }), id,
});
const ids = (document: SigmaDocument) => allInkStrokes(document).map((stroke) => stroke.id).sort();
const read = (shared: SharedNotebook) => settleMergedNotebook(readSharedNotebook(shared));

/** 端末が編集から作る送信待ち (共有の文書は変えない)。 */
function pending(shared: SharedNotebook, change: (document: SigmaDocument) => SigmaDocument, explicit = false): PendingInkCommit {
  const before = read(shared);
  const next = settleNotebookEdit(change(before), before);
  const unplace = explicit ? emptiedInkChunks(before, next) : [];
  const prepared = prepareInkCommit(shared, before, next, { unplace });
  return { version: 1, request: prepared.request, intent: inkIntentOf(before, next, unplace) };
}
/** サーバーに直接書く (ほかの端末)。 */
function other(server: InkServer, change: (document: SigmaDocument) => SigmaDocument, explicit = false) {
  const shared = server.fetch();
  const before = read(shared);
  const next = settleNotebookEdit(change(before), before);
  const prepared = prepareInkCommit(shared, before, next, { unplace: explicit ? emptiedInkChunks(before, next) : [] });
  const response = server.commit(prepared.request);
  expect(response.status).toBe("ok");
  if (response.status === "ok") acceptInkCommit(shared, prepared, response.accepted);
}
const transport = (server: InkServer, lose = 0): InkCommitTransport & { posts: number } => ({
  posts: 0,
  async post(request) {
    this.posts++;
    const response = server.commit(request);
    // 届いたが答えが失われた。
    if (lose-- > 0) throw new Error("socket hang up");
    return response;
  },
  async latest() { return server.fetch(); },
});

describe("the unsent combined ink writes kept on the device", () => {
  it("keeps a write across a restart and sends it again with the same operation ID until it is answered", async () => {
    const directory = await folder();
    const server = new InkServer(material());
    const write = pending(server.fetch(), (document) => addInkStrokes(document, [at("k1", "s0", 0)]));
    await (await InkOutbox.open(inkFolder(directory))).add(write, "op-body-1");
    // 起動し直す。
    const outbox = await InkOutbox.open(inkFolder(directory));
    expect(outbox.list()).toEqual([{ ...write, sequence: 1, after: "op-body-1" }]);
    const lossy = transport(server, 1);
    expect(await sendFirstInkCommit(outbox, lossy)).toEqual({ status: "lost" });
    expect(outbox.list()).toHaveLength(1);
    // 受け付け済みの要求をもう一度送ると同じ答え (replayed) が返り、送信待ちから外れる。
    const result = await sendFirstInkCommit(await InkOutbox.open(inkFolder(directory)), lossy);
    expect(result).toMatchObject({ status: "accepted", accepted: { replayed: true }, reapplied: false });
    expect((await InkOutbox.open(inkFolder(directory))).list()).toEqual([]);
    expect(ids(server.check())).toEqual(["k1"]);
  });

  it("does not write strokes twice when the answer was lost, someone wrote there meanwhile, and the app restarted", async () => {
    const directory = await folder();
    const server = new InkServer(material());
    other(server, (document) => addInkStrokes(document, [at("k0", "s0", 0)]));
    const write = pending(server.fetch(), (document) => addInkStrokes(document, [at("k1", "s0", 20)]));
    await (await InkOutbox.open(inkFolder(directory))).add(write, "op-body-1");
    expect(await sendFirstInkCommit(await InkOutbox.open(inkFolder(directory)), transport(server, 1))).toEqual({ status: "lost" });
    // 答えを待つ間に、ほかの端末が同じまとまりに書く。
    other(server, (document) => addInkStrokes(document, [at("b1", "s0", 40)]));
    // 起動し直して送り直す: 同じ要求なので、サーバーは前の答えを返し、線は増えない。
    const result = await sendFirstInkCommit(await InkOutbox.open(inkFolder(directory)), transport(server));
    expect(result).toMatchObject({ status: "accepted", accepted: { replayed: true } });
    expect((await InkOutbox.open(inkFolder(directory))).list()).toEqual([]);
    expect(allInkStrokes(server.check()).map((stroke) => stroke.id)).toEqual(expect.arrayContaining(["k0", "k1", "b1"]));
    expect(allInkStrokes(server.check())).toHaveLength(3);
  });

  it("reapplies a refused write to the latest, keeps it in its place in the order, and keeps aside strokes whose page is gone", async () => {
    const directory = await folder();
    const server = new InkServer(material());
    other(server, (document) => addInkStrokes(document, [at("k1", "s0", 0), at("k2", "s1", 0)]));
    const outbox = await InkOutbox.open(inkFolder(directory));
    await outbox.add(pending(server.fetch(), (document) => addInkStrokes(document, [at("a1", "s0", 10), at("a2", "s1", 10)])), null);
    const second = await outbox.add(pending(server.fetch(), (document) => addInkStrokes(document, [at("a3", "s0", 30)])), null);
    // 送る前に、ほかの端末が s1 を消し、s0 の線も消して層を外した。
    other(server, (document) => removeSheet(mapInkStrokes(document, (stroke) => (stroke.id === "k1" ? null : stroke)), "s1"), true);
    const result = await sendFirstInkCommit(outbox, transport(server));
    expect(result).toMatchObject({ status: "accepted", reapplied: true });
    expect(ids(server.check())).toEqual(["a1"]);
    // 控えは起動し直しても残る。
    const reopened = await InkOutbox.open(inkFolder(directory));
    expect(reopened.stash().map((stroke) => stroke.id)).toEqual(["a2"]);
    // 2 つ目は順のまま残る。
    expect(reopened.list().map((item) => [item.sequence, item.request.operationId])).toEqual([[2, second.request.operationId]]);
    expect((await reopened.takeStash()).map((stroke) => stroke.id)).toEqual(["a2"]);
    expect((await InkOutbox.open(inkFolder(directory))).stash()).toEqual([]);
  });

  it("keeps concurrent strokes unseen by the person removing the layer, even across a restart", async () => {
    const server = new InkServer(material());
    const directory = await folder();
    const outbox = await InkOutbox.open(inkFolder(directory));
    other(server, d => addInkStrokes(d, [at("seen", "s1", 0)]));
    const removal = pending(server.fetch(), d => mapInkStrokes(d, () => null), true);
    await outbox.add(removal, null);
    other(server, d => addInkStrokes(d, [at("other", "s1", 12)]));
    const peer = transport(server);
    expect(await sendFirstInkCommit(outbox, peer)).toMatchObject({ status: "accepted", reapplied: true });
    expect(peer.posts).toBe(2);
    expect((await InkOutbox.open(inkFolder(directory))).stash().map(s => s.id)).toEqual(["other"]);
  });

  it("takes only the strokes of the removed page when someone wrote on another page of the layer meanwhile", async () => {
    const server = new InkServer(material());
    const directory = await folder();
    const outbox = await InkOutbox.open(inkFolder(directory));
    other(server, d => addInkStrokes(d, [at("seen", "s1", 0)]));
    const [layer] = server.placed();
    await outbox.add(pending(server.fetch(), d => removeSheet(d, "s1"), true), null);
    other(server, d => addInkStrokes(d, [at("stays", "s0", 12), at("goes", "s1", 12)]));
    expect(await sendFirstInkCommit(outbox, transport(server))).toMatchObject({ status: "accepted", reapplied: true });
    expect(server.placed()).toEqual([layer]);
    expect(ids(server.check())).toEqual(["stays"]);
    expect((await InkOutbox.open(inkFolder(directory))).stash().map(s => s.id)).toEqual(["goes"]);
  });

  it("does not take off a layer with a stroke which arrives while the strokes set aside are written to the disk", async () => {
    const server = new InkServer(material());
    const outbox = await InkOutbox.open(inkFolder(await folder()));
    other(server, d => addInkStrokes(d, [at("seen", "s1", 0)]));
    const [layer] = server.placed();
    await outbox.add(pending(server.fetch(), d => removeSheet(d, "s1"), true), null);
    other(server, d => addInkStrokes(d, [at("goes", "s1", 12)]));
    const latest = server.fetch(), setAside = outbox.addStash.bind(outbox);
    let arrived = false;
    outbox.addStash = async strokes => {
      if (strokes.length && !arrived) {
        arrived = true;
        // The socket brings it into the state which the write is being made again from.
        const known = latest.units.get(layer)!.vector();
        other(server, d => addInkStrokes(d, [at("late", "s0", 40)]));
        const { doc, seq } = server.units.get(layer)!;
        latest.units.get(layer)!.applyUpdate(doc.difference(known));
        (latest.revisions as Map<string, number>).set(layer, seq);
      }
      return setAside(strokes);
    };
    expect(await sendFirstInkCommit(outbox, { ...transport(server), latest: async () => latest })).toMatchObject({ status: "accepted", reapplied: true });
    expect(ids(server.check())).toEqual(["late"]);
    expect(outbox.stash().map(s => s.id)).toEqual(["goes"]);
  });

  it("stops with the reason when the server refuses for something it cannot reapply", async () => {
    const directory = await folder();
    const server = new InkServer(material());
    const outbox = await InkOutbox.open(inkFolder(directory));
    const kept = await outbox.add(pending(server.fetch(), (document) => addInkStrokes(document, [at("k1", "s0", 0)])), null);
    const readOnly: InkCommitTransport = { async post() { return { status: "refused", error: "READ_ONLY" }; }, async latest() { return server.fetch(); } };
    expect(await sendFirstInkCommit(outbox, readOnly)).toEqual({ status: "stopped", error: "READ_ONLY", operationId: kept.request.operationId });
    expect(outbox.list()).toHaveLength(1);
  });

  it("does not read a file torn while it was written", async () => {
    const directory = await folder();
    const server = new InkServer(material());
    const outbox = await InkOutbox.open(inkFolder(directory));
    const kept = await outbox.add(pending(server.fetch(), (document) => addInkStrokes(document, [at("k1", "s0", 0)])), null);
    await fs.writeFile(path.join(directory, `000000000002-${"0".repeat(8)}-0000-0000-0000-${"0".repeat(12)}.json`), "{\"version\":1,\"seq");
    expect((await InkOutbox.open(inkFolder(directory))).list()).toEqual([kept]);
  });
});
