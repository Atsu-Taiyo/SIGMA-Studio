import { afterEach, describe, expect, it } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { InkStroke, SigmaDocument } from "@/features/document";
import {
  emptiedInkChunks, inkIntentOf, readSharedNotebook, splitInkEdit, type SharedNotebook,
} from "@/features/collaboration/model/ink-commit";
import { splitInkForSharing } from "@/features/collaboration/model/ink-units";
import { SharedDocument } from "@/features/collaboration/model/shared-document";
import type { ObjectValue } from "@/features/collaboration/model/value";
import { createBlankDocument } from "@/lib/blank-document";
import { removeSheet, settleMergedNotebook, settleNotebookEdit } from "@/lib/notebook";
import { addInkStrokes, allInkStrokes, createInkStroke } from "@/lib/notebook-ink";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { InkServer } from "../../tests/helpers/ink-server-role";
import { InkSession } from "./ink-session";
import type { InkCommitTransport } from "./ink-outbox";

const directories: string[] = [];
afterEach(async () => { await Promise.all(directories.splice(0).map((p) => fs.rm(p, { recursive: true, force: true }))); });
async function folder(): Promise<string> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "sigma-ink-session-"));
  directories.push(directory);
  return path.join(directory, "ink");
}

const p = (id: string, text = id) => ({ type: "paragraph", id, children: [{ type: "text", text }] });
const S = (id: string) => ({ type: "pageSection", id });
const material = () => parseSigmaDocument({ ...createBlankDocument("手書き"), docId: "doc_ink_session", version: "2.1", content: [S("s0"), p("a"), S("s1"), p("b")] });
const at = (id: string, section: string, dx: number): InkStroke => ({
  ...createInkStroke(Array.from({ length: 8 }, (_, k) => ({ x: k * 2, y: k, pressure: 0.5, time: k * 8 })), "pen", "#222222", 2,
    { type: "sheet", sectionId: section, leaf: 0, dx, dy: 40 }), id,
});
const ids = (document: SigmaDocument) => allInkStrokes(document).map((stroke) => stroke.id).sort();
const read = (shared: SharedNotebook) => settleMergedNotebook(readSharedNotebook(shared));
const json = (value: unknown): ObjectValue => JSON.parse(JSON.stringify(value)) as ObjectValue;
const transport = (server: InkServer, lose = 0): InkCommitTransport => ({
  async post(request) {
    const response = server.commit(request);
    if (lose-- > 0) throw new Error("socket hang up");
    return response;
  },
  async latest() { return server.fetch(); },
});

describe("the ink side of a shared 2.1 session in main", () => {
  it("retains an erase of a still-unsent line across restart", async () => {
    const server = new InkServer(material());
    const directory = await folder();
    const session = await InkSession.open(directory, server.fetch(), transport(server));
    const before = read(session.accepted);
    const drawn = addInkStrokes(before, [at("k1", "s0", 0)]);
    await session.queue(inkIntentOf(before, drawn), null);
    await session.queue(inkIntentOf(drawn, before), null);
    const reopened = await InkSession.open(directory, server.fetch(), transport(server));
    expect(await reopened.flush(() => false)).toEqual({ status: "idle" });
    expect(ids(server.check())).toEqual([]);
    expect(reopened.pending()).toEqual([]);
  });

  it("sends an ink write after the body updates made before it, and keeps the accepted state without unsent body updates", async () => {
    const server = new InkServer(material());
    const session = await InkSession.open(await folder(), server.fetch(), transport(server));
    // 本文の更新 b1 (送信待ち) のあとに描いた。
    const before = read(session.accepted);
    const drawn = inkIntentOf(before, addInkStrokes(before, [at("k1", "s0", 0)]));
    await session.queue(drawn, "b1");
    expect(session.bodyLimit()).toBe("b1");
    expect(await session.flush((id) => id === "b1")).toEqual({ status: "waiting", for: "b1" });
    expect(server.placed()).toEqual([]);
    // b1 が受け付けられたら送る。
    expect(await session.flush(() => false)).toEqual({ status: "idle" });
    expect(session.bodyLimit()).toBeUndefined();
    expect(ids(server.check())).toEqual(["k1"]);
    expect(ids(read(session.accepted))).toEqual(["k1"]);
    expect(session.pending()).toEqual([]);
  });

  it("sends a write again with the same operation ID after the answer was lost and the app restarted, without doubling it", async () => {
    const server = new InkServer(material());
    const directory = await folder();
    const first = await InkSession.open(directory, server.fetch(), transport(server, 1));
    const before = read(first.accepted);
    const stored = await first.queue(inkIntentOf(before, addInkStrokes(before, [at("k1", "s0", 0)])), null);
    expect(await first.flush(() => false)).toEqual({ status: "lost" });
    // 起動し直す: 受け付けられた状態はサーバーから取り直す。
    const again = await InkSession.open(directory, server.fetch(), transport(server));
    expect(again.list().map((item) => item.request.operationId)).toEqual([stored!.request.operationId]);
    expect(await again.flush(() => false)).toEqual({ status: "idle" });
    expect(ids(server.check())).toEqual(["k1"]);
    expect(allInkStrokes(read(again.accepted))).toHaveLength(1);
  });

  it("sets a stroke aside when its page was removed before a write that had not arrived is sent again", async () => {
    const server = new InkServer(material());
    let connected = false;
    const session = await InkSession.open(await folder(), server.fetch(), { ...transport(server),
      async post(request) { if (!connected) throw new Error("socket hang up"); return server.commit(request); } });
    const before = read(session.accepted);
    await session.queue(inkIntentOf(before, addInkStrokes(before, [at("k1", "s1", 0)])), null);
    expect(await session.flush(() => false)).toEqual({ status: "lost" });
    // つながらない間に、ほかの人がページ s1 を消した。
    const other = new SharedDocument(server.body.snapshot());
    const vector = other.vector();
    other.change(other.project(), json(splitInkForSharing(settleNotebookEdit(removeSheet(before, "s1"), before)).document));
    expect(server.updates(other.difference(vector))).toBeUndefined();
    connected = true;
    await session.refresh();
    expect(await session.flush(() => false)).toEqual({ status: "idle" });
    // 同じ要求のまま送ると、消えたページの線が残ったページの上に出る。
    expect(ids(server.check())).toEqual([]);
    expect(session.stash().map(({ id }) => id)).toEqual(["k1"]);
    expect(session.pending()).toEqual([]);
  });

  it("does not set a stroke aside when only the answer to its write was lost", async () => {
    const server = new InkServer(material());
    const session = await InkSession.open(await folder(), server.fetch(), transport(server, 1));
    const before = read(session.accepted);
    await session.queue(inkIntentOf(before, addInkStrokes(before, [at("k1", "s1", 0)])), null);
    expect(await session.flush(() => false)).toEqual({ status: "lost" });
    // この線を見ていない人が、ページ s1 を消した。
    const other = new SharedDocument(server.body.snapshot());
    const vector = other.vector();
    const without = settleNotebookEdit(removeSheet(before, "s1"), before);
    other.change(other.project(), json({ ...other.project(), content: without.content }));
    expect(server.updates(other.difference(vector))).toBeUndefined();
    await session.refresh();
    expect(await session.flush(() => false)).toEqual({ status: "idle" });
    expect(ids(server.check())).toEqual(["k1"]);
    expect(session.stash()).toEqual([]);
  });

  it("puts back a page's layer and strokes when the page removal paired with it is refused", async () => {
    const server = new InkServer(material());
    const session = await InkSession.open(await folder(), server.fetch(), transport(server));
    let before = read(session.accepted);
    await session.queue(inkIntentOf(before, addInkStrokes(before, [at("k1", "s1", 0), at("k2", "s0", 0)])), null);
    await session.flush(() => false);
    const order = server.placed();
    before = read(session.accepted);
    const next = settleNotebookEdit(removeSheet(before, "s1"), before);
    const unplace = emptiedInkChunks(before, next);
    const { intent, body } = splitInkEdit(before, next, { unplace, revisions: session.accepted.revisions });
    // 本文の更新 (ページを消す) は手元の本文で作り、手書きの変更のあとに送る。
    const local = new SharedDocument(session.accepted.body.snapshot());
    const vector = local.vector();
    local.change(local.project(), json(splitInkForSharing(body).document));
    const pageRemoval = local.difference(vector);
    await session.queue(intent, null, { pairedBody: "body-remove-s1" });
    expect(session.bodyLimit()).toBeNull();
    await session.flush(() => false);
    expect(session.bodyLimit()).toBeUndefined();
    server.refuseUpdates = "SHARED_DOCUMENT_INVALID";
    expect(server.updates(pageRemoval)).toEqual({ error: "SHARED_DOCUMENT_INVALID" });
    expect(await session.bodyRefused("body-remove-s1", null)).toBe(true);
    await session.flush(() => false);
    expect(server.placed()).toEqual(order);
    const document = server.check();
    expect(document.content.some((block) => block.id === "s1")).toBe(true);
    expect(allInkStrokes(document)).toHaveLength(2);
    expect(await session.bodyRefused("body-remove-s1", null)).toBe(false);
  });

  it("takes the other device's chunk updates into the accepted state", async () => {
    const server = new InkServer(material());
    const a = await InkSession.open(await folder(), server.fetch(), transport(server));
    const b = await InkSession.open(await folder(), server.fetch(), transport(server));
    let before = read(a.accepted);
    await a.queue(inkIntentOf(before, addInkStrokes(before, [at("k1", "s0", 0)])), null);
    await a.flush(() => false);
    b.accepted = server.fetch();
    before = read(b.accepted);
    await b.queue(inkIntentOf(before, addInkStrokes(before, [at("b1", "s0", 20)])), null);
    await b.flush(() => false);
    const [chunkId] = server.placed();
    const unit = server.units.get(chunkId)!;
    const sent = a.accepted.units.get(chunkId)!.vector();
    expect(a.applyChunk({ chunkId, update: Buffer.from(unit.doc.difference(sent)).toString("base64"), seq: unit.seq })).toBe(true);
    expect(ids(read(a.accepted))).toEqual(["b1", "k1"]);
    expect(a.accepted.revisions.get(chunkId)).toBe(unit.seq);
  });
});
