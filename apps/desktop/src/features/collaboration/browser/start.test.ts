import { afterEach, describe, expect, it } from "vitest";
import type { SigmaDocument } from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";
import { settleMergedNotebook } from "@/lib/notebook";
import { addInkStrokes, allInkStrokes, createInkStroke } from "@/lib/notebook-ink";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { memoryStore, roomLink } from "../../../../tests/helpers/ink-room";
import { ShareService } from "../../../../tests/helpers/share-service";
import { contentAssetId, parseSharedImage, prepareSharedAssets, withAssets } from "../model/shared-images";
import { BrowserSharedClient } from "./client";
import type { StartedShare } from "./start";

/** iPad の自分のノートを、共有の教材にする (`BrowserSharedClient.start`)。 */
const actors = ["ipad", "pc"];
const S = (section: string, background?: string) => ({ type: "pageSection", id: section, ...(background ? { background } : {}) });
const p = (block: string, text = block) => ({ type: "paragraph", id: block, children: [{ type: "text", text }] });
const PNG = `data:image/png;base64,${btoa("a picture")}`;
const stroke = (name: string, section: string) => ({
  ...createInkStroke(Array.from({ length: 8 }, (_, k) => ({ x: k * 2, y: k, pressure: 0.5, time: k * 8 })), "pen", "#222222", 2,
    { type: "sheet", sectionId: section, leaf: 0, dx: 0, dy: 40 }), id: name,
});
/** 2ページに書いた線、紙に置いた画像、コーネルの用紙。`layers`: 1つの要求に収まらない数のまとまり。 */
function written(name = "note", layers = 1): SigmaDocument {
  const blank = createBlankDocument("講義"), overlay = { overlaySnapshot: { version: 1 as const,
    shapes: [{ id: "photo", type: "image", x: 30, y: 40, props: { w: 100, h: 80, assetId: "asset_photo" } }],
    assets: { asset_photo: { id: "asset_photo", type: "image", props: { src: PNG, w: 100, h: 80, name: "photo.png", isAnimated: false, mimeType: "image/png", fileSize: 9 } } } } };
  let note = parseSigmaDocument({ ...blank, docId: "doc_" + name, version: "2.2", content: [S("s0"), p("a", name), S("s1", "cornell"), p("b")],
    pageLayout: { ...blank.pageLayout, overlay } });
  for (let k = 0; k < layers; k++) note = addInkStrokes(note, [stroke(`k${k}`, "s0"), stroke(`l${k}`, "s1")], k ? { layer: {} } : {});
  return settleMergedNotebook(note);
}
/** The client gives the loss a name of its own once the material is open. */
const LOST = /network lost|NETWORK_UNAVAILABLE/;
const names = (document: SigmaDocument) => allInkStrokes(document).map(({ id }) => id).sort();

const closing: (() => unknown)[] = [];
afterEach(async () => { for (const close of closing.splice(0).reverse()) await close(); });

/** この iPad: 共有の控えと、ノート置き場。アプリが落ちても残る。 */
function tablet(service: ShareService) {
  const kept = memoryStore(), notes = new Map<string, string>();
  const state: { share?: StartedShare } = {};
  const starts = () => ({
    read: async () => structuredClone(state.share),
    write: async (share?: StartedShare) => { state.share = structuredClone(share); },
    letGo: async ({ docId, mark }: { docId: string; mark: string }) => {
      if (notes.has(docId) && notes.get(docId) !== mark) return false;
      notes.delete(docId);
      return true;
    },
  });
  /** `cut`: 何番目の要求で電波が切れるか。`answered` は、サーバーには届いて答えだけが無いとき。 */
  const launch = (cut = Infinity, answered = false) => {
    const { request, links } = roomLink(service, 0);
    let count = 0;
    const through = async <T>(run: () => Promise<T>): Promise<T> => {
      const at = count++;
      if (at > cut || at === cut && !answered) throw new TypeError("network lost");
      const answer = await run();
      if (at === cut) throw new TypeError("network lost");
      return answer;
    };
    kept.free();
    const client = new BrowserSharedClient({ actorId: actors[0] }, { ...kept.store, starts }, (route, body) => through(() => request(route, body)),
      { ...links, putAsset: (shared, id, source) => through(() => links.putAsset(shared, id, source)) });
    closing.push(() => client.close().catch(() => {}));
    return { client, get count() { return count; }, reconnect: () => { cut = Infinity; } };
  };
  const put = (document: SigmaDocument) => {
    const mark = JSON.stringify(document);
    notes.set(document.docId, mark);
    return { document, mark };
  };
  return { kept, notes, state, launch, put };
}
/** ほかの人の PC から見た教材。画像も中に戻す。 */
async function seen(service: ShareService, id: string) {
  service.members.set(id, [{ userId: actors[1], role: "editor" }]);
  const { request, links } = roomLink(service, 1), client = new BrowserSharedClient({ actorId: actors[1] }, memoryStore().store, request, links);
  const document = client.document(await client.open(id));
  await client.close();
  return withAssets(document, image => links.getAsset(id, image));
}

describe("starting to share a note of one's own", () => {
  it.each([["一度に送れる手書き", 1], ["何回かに分けて送る手書き", 70]] as const)("%s: 全部がサーバーに入ってから、ノートがこの iPad から無くなる", async (_name, layers) => {
    const service = new ShareService(actors), ipad = tablet(service), { client } = ipad.launch(), note = ipad.put(written("note", layers));
    const info = await client.start(note);
    const { sharedDocumentId: id } = info.binding;
    expect(await seen(service, id)).toEqual(note.document);
    expect(names(client.document(info))).toHaveLength(layers * 2);
    expect(ipad.notes.size).toBe(0); expect(ipad.state.share).toBeUndefined();
    expect((await client.catalog()).map(({ sharedDocumentId, name, role }) => ({ sharedDocumentId, name, role }))).toEqual([{ sharedDocumentId: id, name: "講義", role: "owner" }]);
    // The image needs no way back from the service.
    expect(Object.values(info.assets)).toEqual([PNG]);
    expect(service.room(id).assets.size).toBe(1);
    expect(service.asked.filter(route => route.endsWith("/ink/commit"))).toHaveLength(Math.ceil(layers / 64));
  });

  it("2.0 の教材も、版を変えずに共有を始められる", async () => {
    const service = new ShareService(actors), ipad = tablet(service);
    service.versions = undefined;
    const plain = parseSigmaDocument({ ...createBlankDocument("プリント"), docId: "doc_plain", content: [p("a"), p("b")] });
    const info = await ipad.launch().client.start(ipad.put(plain));
    expect(await seen(service, info.binding.sharedDocumentId)).toEqual(plain);
    expect(ipad.notes.size).toBe(0);
  });

  it("どの要求で電波が切れても、続きから始められ、教材は1つだけできる", async () => {
    const all = tablet(new ShareService(actors)).launch();
    await all.client.start({ document: written(), mark: "" });
    for (let cut = 0; cut < all.count; cut++) for (const answered of [false, true]) for (const restarted of [false, true]) {
      const service = new ShareService(actors), ipad = tablet(service), note = ipad.put(written()), first = ipad.launch(cut, answered);
      service.limit = 1;
      await expect(first.client.start(note), `cut at ${cut}`).rejects.toThrow(LOST);
      expect(ipad.notes.size).toBe(1);
      // Nothing of it shows as a shared item until it is complete.
      first.reconnect();
      if (!ipad.state.share?.complete) expect(await first.client.catalog()).toEqual([]);
      if (restarted) await first.client.close();
      const info = await (restarted ? ipad.launch() : first).client.start(note);
      expect(service.active.map(({ id }) => id)).toEqual([info.binding.sharedDocumentId]);
      expect(service.materials).toHaveLength(1);
      expect(await seen(service, info.binding.sharedDocumentId)).toEqual(note.document);
      expect(ipad.notes.size).toBe(0); expect(ipad.state.share).toBeUndefined();
    }
  });

  it("途中でアプリが落ちたら、次に開いたときに共有を取り消し、ノートはそのまま残る。別の教材をすぐ共有できる", async () => {
    const all = tablet(new ShareService(actors)).launch();
    await all.client.start({ document: written(), mark: "" });
    for (let cut = 0; cut < all.count; cut++) for (const answered of [false, true]) {
      const service = new ShareService(actors), ipad = tablet(service), note = ipad.put(written());
      service.limit = 1;
      const first = ipad.launch(cut, answered);
      await expect(first.client.start(note)).rejects.toThrow(LOST);
      await first.client.close();
      // Without a connection it waits for the next time.
      const offline = ipad.launch(0);
      if (ipad.state.share) { await expect(offline.client.settleStart()).rejects.toThrow(LOST); expect(ipad.state.share).toBeDefined(); }
      await offline.client.close();
      const { client } = ipad.launch();
      await client.settleStart();
      expect(service.active, `cut at ${cut}`).toEqual([]);
      expect(ipad.state.share).toBeUndefined(); expect([...ipad.notes.values()]).toEqual([note.mark]);
      const other = ipad.put(written("other")), info = await client.start(other);
      expect(await seen(service, info.binding.sharedDocumentId)).toEqual(other.document);
    }
  });

  it("途中でノートが変わっていたら、前の分を取り消して、今の中身で始める", async () => {
    for (const cut of [2, 4, 6]) {
      const service = new ShareService(actors), ipad = tablet(service), first = ipad.launch(cut);
      service.limit = 1;
      await expect(first.client.start(ipad.put(written()))).rejects.toThrow(LOST);
      first.reconnect();
      const later = ipad.put(addInkStrokes(written(), [stroke("later", "s0")]));
      const info = await first.client.start(later);
      expect(service.active.map(({ id }) => id)).toEqual([info.binding.sharedDocumentId]);
      expect(names(await seen(service, info.binding.sharedDocumentId))).toContain("later");
      expect(ipad.notes.size).toBe(0);
    }
  });

  it("送っている間にノートが変わったら、共有を取り消してノートを残す", async () => {
    const service = new ShareService(actors), ipad = tablet(service), { client } = ipad.launch(), note = ipad.put(written());
    const sending = client.start(note);
    ipad.notes.set("doc_note", "another device wrote");
    await expect(sending).rejects.toThrow("NOTE_CHANGED");
    expect(service.active).toEqual([]);
    expect(ipad.notes.get("doc_note")).toBe("another device wrote"); expect(ipad.state.share).toBeUndefined();
  });

  it("全部入った後、ノートが無くなる前にアプリが落ちたら、次に開いたときにノートだけが無くなる", async () => {
    const service = new ShareService(actors), ipad = tablet(service), note = ipad.put(written()), first = ipad.launch();
    const info = await first.client.start(note);
    await first.client.close();
    // As it was one step earlier.
    const { id, room } = service.active[0]; expect(room.document().docId).toBe("doc_note");
    ipad.notes.set("doc_note", note.mark);
    ipad.state.share = { operationId: "operation", docId: "doc_note", mark: note.mark, digest: "", id, epoch: 1, complete: true };
    const { client } = ipad.launch();
    expect(await client.catalog()).toHaveLength(1);
    await client.settleStart();
    expect(ipad.notes.size).toBe(0); expect(ipad.state.share).toBeUndefined();
    expect(service.active.map(({ id }) => id)).toEqual([info.binding.sharedDocumentId]);
  });

  it("サーバーが断ったら、置き場所を残さず、ノートはそのまま残る", async () => {
    const service = new ShareService(actors), ipad = tablet(service), { client } = ipad.launch();
    service.limit = 1;
    await client.start(ipad.put(written("first")));
    const note = ipad.put(written());
    await expect(client.start(note)).rejects.toThrow("FREE_DOCUMENT_LIMIT");
    expect(ipad.state.share).toBeUndefined(); expect([...ipad.notes.keys()]).toEqual(["doc_note"]);
    service.limit = 2;
    const { answer } = service;
    service.answer = function (from, route, body) { return route.endsWith("/ink/commit") ? { status: 400, body: { error: "INVALID_REQUEST" } } : answer.call(this, from, route, body); };
    await expect(client.start(note)).rejects.toThrow("INVALID_REQUEST");
    expect(service.active).toHaveLength(1);
    expect(ipad.state.share).toBeUndefined(); expect([...ipad.notes.keys()]).toEqual(["doc_note"]);
  });

  it("サーバーがまだ受け取らない版と、共有できない中身は、何も送る前に断る", async () => {
    const service = new ShareService(actors), ipad = tablet(service), { client } = ipad.launch();
    service.versions = ["2.0", "2.1"];
    await expect(client.start(ipad.put(written()))).rejects.toThrow("NEWER_FORMAT_NOT_SHAREABLE");
    const twice = written();
    await expect(client.start(ipad.put({ ...twice, content: [...twice.content, ...twice.content.slice(-1)] }))).rejects.toThrow("DUPLICATE_ID");
    expect(service.materials).toEqual([]); expect(ipad.state.share).toBeUndefined();
    expect(ipad.notes.size).toBe(1);
  });

  it("Web サイトのように自分のノートを持たない所では、始められない", async () => {
    const { request, links } = roomLink(new ShareService(actors), 0), client = new BrowserSharedClient({ actorId: actors[0] }, memoryStore().store, request, links);
    expect(() => client.start({ document: written(), mark: "" })).toThrow("WEB_SHARED_ONLY");
  });
});

describe("the images of a note which is shared", () => {
  it("中身から名前を付け、同じ画像は同じ名前になる", async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"/>', sent = new Map<string, string>();
    const image = (id: string, src: string) => ({ id, type: "image", props: { src } });
    const named = await prepareSharedAssets({ a: image("a", PNG), b: [image("b", PNG)], c: image("c", `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`),
      d: image("d", "sigma-doc-storage://known") }, async (id, _image, source) => { sent.set(id, source); });
    const id = contentAssetId(new TextEncoder().encode("a picture"));
    // printf 'a picture' | shasum -a 256
    expect(id).toBe("92b2fa58028958317e408bd84ecfa70f5ee35b121991dbc232c49d166353708b");
    expect([named.a.props.src, named.b[0].props.src, named.d.props.src]).toEqual([`sigma-doc-storage://${id}`, `sigma-doc-storage://${id}`, "sigma-doc-storage://known"]);
    expect([...sent]).toEqual([[id, PNG], [contentAssetId(new TextEncoder().encode(svg)), expect.stringContaining("data:image/svg+xml")]]);
  });
  it.each(["data:image/bmp;base64,AAAA", "data:image/png;base64,", "data:image/png;base64,A", "data:image/svg+xml,%zz", "https://example.test/a.png"])("画像として読めないものは断る: %s", source => {
    expect(() => parseSharedImage(source)).toThrow("INVALID_ASSET");
  });
});
