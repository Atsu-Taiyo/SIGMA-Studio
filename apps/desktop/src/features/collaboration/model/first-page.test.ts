import { describe, expect, it } from "vitest";
import { getDefaultPageLayout, getPageMetrics, normalizePageLayout, PAGE_GAP_PX, type SigmaBlock, type SigmaDocument } from "@/features/document";
import { derivedSectionId, isPageSection } from "@/features/document/model/page-section";
import { createBlankDocument } from "@/lib/blank-document";
import { appendSheet, mergeSheet, moveSheet, removeSheet, splitSheet } from "@/lib/notebook";
import { carryFigures } from "@/lib/notebook-pages";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { isSuppliedPage, supplyFirstPage } from "./first-page";
import { readMerged } from "./merged-document";
import { SharedDocument } from "./shared-document";
import type { ObjectValue } from "./value";

type Edit = (document: SigmaDocument) => SigmaDocument;
const S = (id: string, more = {}) => ({ type: "pageSection", id, ...more }) as SigmaBlock;
const p = (id: string) => ({ type: "paragraph", id, children: [{ type: "text", text: id }] }) as SigmaBlock;
const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as ObjectValue;
const write = (id: string, after?: string): Edit => document => ({ ...document, content: [
  ...after ? [] : [p(id)], ...document.content.flatMap(block => block.id === after ? [block, p(id)] : [block]) ] });
const move = (id: string, after: string): Edit => document => write(id, after)({ ...document, content: document.content.filter(block => block.id !== id) });

function share(content: SigmaBlock[], more: object = {}): Uint8Array {
  const shared = new SharedDocument();
  const document = parseSigmaDocument({ ...createBlankDocument("共有"), docId: "doc_first_page", version: "2.1", content, ...more });
  shared.initialize(json(document), { sharedDocumentId: "shared", epoch: 1 });
  return shared.snapshot();
}
const contentOf = (shared: SharedDocument) => (shared.project() as unknown as SigmaDocument).content;
/** The body with a bar behind each page: `+` is a supplied one, `first` the one a note without pages gets, and `new` any other that was added. */
const textOf = (shared: SharedDocument) => contentOf(shared).map(block => {
  if (!isPageSection(block)) return block.id;
  if (isSuppliedPage(shared, block.id)) return "+|";
  return `${block.id === derivedSectionId("first", "doc_first_page") ? "first" : block.id.replace(/^page_section_.*/, "new")}|`;
}).join(" ");

/** The service: it takes edits only when the material can be read with them. */
class Service {
  readonly shared: SharedDocument;
  constructor(state: Uint8Array) { this.shared = new SharedDocument(state); }
  takes(update: Uint8Array): boolean {
    const candidate = new SharedDocument(this.shared.snapshot());
    candidate.applyUpdate(update);
    try { parseSigmaDocument(candidate.project()); } catch { return false; } finally { candidate.destroy(); }
    this.shared.applyUpdate(update);
    return true;
  }
}
class Device {
  readonly shared: SharedDocument;
  constructor(private readonly service: Service) { this.shared = new SharedDocument(service.shared.snapshot()); }
  edit(edit: Edit) {
    const before = this.shared.project();
    this.shared.change(before, json(edit(before as unknown as SigmaDocument)));
  }
  take() {
    this.shared.applyUpdate(this.service.shared.difference(this.shared.vector()));
    readMerged(this.shared);
  }
  unsent() { return this.shared.difference(this.service.shared.vector()); }
  /** As the apps do: edits that are refused go again with what they need beside the service's document. */
  send() {
    if (this.service.takes(this.unsent())) return;
    const together = new SharedDocument(this.service.shared.snapshot());
    together.applyUpdate(this.unsent());
    readMerged(together);
    expect(this.service.takes(together.difference(this.service.shared.vector()))).toBe(true);
    this.shared.applyUpdate(together.difference(this.shared.vector()));
  }
}

/** Every order in which people send, each of them having taken what none, some or all of the earlier ones sent. */
function* orders(people: number, order: { person: number; taken: number }[] = []): Generator<typeof order> {
  if (order.length === people) { yield order; return; }
  for (let person = 0; person < people; person++) {
    if (order.some(each => each.person === person)) continue;
    for (let taken = 0; taken <= order.length; taken++) yield* orders(people, [...order, { person, taken }]);
  }
}
/** What everyone has in the end, when each person made an edit before hearing of the others. */
function* meet<Read>(state: Uint8Array, edits: Edit[], read: (shared: SharedDocument) => Read): Generator<Read> {
  for (const order of orders(edits.length)) {
    const service = new Service(state), devices = edits.map(() => new Device(service));
    edits.forEach((edit, person) => devices[person].edit(edit));
    order.forEach(({ person }, sent) => {
      for (const each of order) if (each.taken === sent) devices[each.person].take();
      devices[person].send();
    });
    for (const device of devices) { device.take(); device.send(); }
    for (const device of devices) device.take();
    const [end, ...others] = [service.shared, ...devices.map(({ shared }) => shared)].map(read);
    expect(others, JSON.stringify(order)).toEqual(others.map(() => end));
    yield end;
  }
}

const NOTE = share([S("1"), p("a"), p("b"), S("2"), p("c"), S("3"), p("d")]);
const EDITS = {
  "removes page 1": document => removeSheet(document, "1"),
  "writes on page 1": write("x", "a"),
  "writes at the top of page 1": write("y", "1"),
  "moves a paragraph to page 1": move("d", "a"),
  "joins page 2 to page 1": document => mergeSheet(document, "2", 1),
  "splits page 1": document => splitSheet(document, "b"),
  "moves page 1 down": document => moveSheet(document, "1", 1),
  "writes on page 2": write("z", "c"),
  "removes page 2": document => removeSheet(document, "2"),
} satisfies Record<string, Edit>;
type Name = keyof typeof EDITS;

describe("text whose first page was removed meanwhile", () => {
  it.each<[Name, string]>([
    ["writes on page 1", "+| x 2| c 3| d"],
    ["writes at the top of page 1", "+| y 2| c 3| d"],
    ["moves a paragraph to page 1", "+| d 2| c 3|"],
    ["joins page 2 to page 1", "+| c 3| d"],
    ["splits page 1", "new| 2| c 3| d"],
    ["moves page 1 down", "2| c 3| d"],
    ["writes on page 2", "2| c z 3| d"],
    ["removes page 2", "3| d"],
    ["removes page 1", "2| c 3| d"],
  ])("ends the same for everyone, whoever is first: one person removes page 1 and another %s", (name, text) => {
    for (const end of meet(NOTE, [EDITS["removes page 1"], EDITS[name]], textOf)) expect(end).toBe(text);
  });

  it.each<[Name, Name]>([
    ["writes on page 1", "joins page 2 to page 1"],
    ["writes on page 1", "splits page 1"],
    ["writes on page 1", "moves page 1 down"],
    ["writes on page 1", "removes page 2"],
    ["joins page 2 to page 1", "moves page 1 down"],
    ["splits page 1", "moves a paragraph to page 1"],
  ])("ends the same for three people in every order, with one supplied page at most: %s, %s", (one, two) => {
    for (const end of meet(NOTE, [EDITS["removes page 1"], EDITS[one], EDITS[two]], textOf)) {
      expect(end.split("+|").length, end).toBeLessThanOrEqual(2);
      if (one === "writes on page 1") expect(end).toMatch(/\bx\b/);
    }
  });

  it("stands under the page that a note without pages gets at that moment", () => {
    const plain = share([p("a"), p("b")]);
    for (const end of meet(plain, [document => appendSheet(document), write("x")], textOf)) expect(end).toBe("first| x a b new|");
    for (const end of meet(plain, [document => appendSheet(document), write("x"), document => appendSheet(document)], textOf)) expect(end).toBe("first| x a b new| new|");
  });
});

describe("what is fixed to the paper", () => {
  const stride = getPageMetrics().page.heightPx + PAGE_GAP_PX;
  const figure = (id: string, page: number) => ({ id, type: "geo", x: 100, y: page * stride + 40, props: { w: 20, h: 20, geo: "rectangle", fill: "none", color: "black", labelColor: "black", dash: "solid", size: "m" } });
  const comment = (page: number) => ({ id: "comment", anchor: { type: "canvasRegion", bounds: { x: 5, y: page * stride + 100, w: 40, h: 30 } }, messages: [{ id: "message", body: [{ type: "text", text: "ここ" }], createdAt: "2026-12-25T00:00:00.000Z" }], createdAt: "2026-12-25T00:00:00.000Z" });
  const layout = getDefaultPageLayout(), PAGES = { pages: new Map([["1", 0], ["2", 1], ["3", 2]]), count: 3, stride };
  const pictured = share([S("1"), p("a"), S("2"), p("c"), S("3"), p("d")], {
    comments: [comment(2)],
    pageLayout: { ...layout, header: { ...layout.header, enabled: true, hiddenPages: [3], pageContents: [{ page: 2, blocks: [p("h")] }] }, overlay: { overlaySnapshot: { version: 1, assets: {}, shapes: [figure("on-2", 1), figure("on-3", 2)] } } },
  });
  /** The page of each thing, by the number that the page has in the end. */
  const pagesOf = (shared: SharedDocument) => {
    const { comments, pageLayout } = shared.project() as unknown as SigmaDocument, header = normalizePageLayout(pageLayout).header!;
    const at = (y: number) => Math.round(y / stride * 100) / 100, [{ anchor }] = comments!;
    return {
      figures: pageLayout!.overlay!.overlaySnapshot!.shapes.map(({ id, y }) => [id, at(y - 40)]), comment: anchor.type === "canvasRegion" && at(anchor.bounds.y - 100),
      hidden: header.hiddenPages, own: header.pageContents?.map(({ page }) => page),
    };
  };
  const removesFirst: Edit = document => carryFigures(removeSheet(document, "1"), document, PAGES);

  it("goes up with its page when the first one is removed, and comes down again when that is supplied, however many supply it", () => {
    const whole = { figures: [["on-2", 1], ["on-3", 2]], comment: 2, hidden: [3], own: [2] };
    expect(pagesOf(new SharedDocument(pictured))).toEqual(whole);
    for (const end of meet(pictured, [removesFirst, EDITS["writes on page 2"]], pagesOf)) expect(end).toEqual({ figures: [["on-2", 0], ["on-3", 1]], comment: 1, hidden: [2], own: [1] });
    for (const end of meet(pictured, [removesFirst, write("x", "a"), write("y", "1")], pagesOf)) expect(end).toEqual(whole);
  });

  it("stays where it is when the page was there", () => {
    const plain = share([p("a"), p("b")], { pageLayout: { ...layout, overlay: { overlaySnapshot: { version: 1, assets: {}, shapes: [figure("figure", 0)] } } } });
    for (const end of meet(plain, [document => appendSheet(document), write("x")], shared => (shared.project() as unknown as SigmaDocument).pageLayout!.overlay!.overlaySnapshot!.shapes[0].y)) expect(end).toBe(40);
  });
});

describe("supplyFirstPage", () => {
  /** Two edits that were made at once, with what is written for them. */
  const settled = (state: Uint8Array, ...edits: Edit[]) => {
    const service = new Service(state), devices = edits.map(() => new Device(service));
    edits.forEach((edit, i) => devices[i].edit(edit));
    const { shared } = new Device(service);
    for (const device of devices) shared.applyUpdate(device.unsent());
    supplyFirstPage(shared);
    return shared;
  };

  it("keeps the paper of the page that was removed", () => {
    const shared = settled(share([S("1", { background: "grid" }), p("a"), S("2", { background: "lines" }), p("c")]), EDITS["removes page 1"], write("x", "a"));
    expect(textOf(shared)).toBe("+| x 2| c");
    expect(contentOf(shared)[0]).toEqual({ type: "pageSection", id: expect.any(String), background: "grid" });
  });

  it("writes nothing where a page is not missing", () => {
    for (const content of [[S("1"), p("a")], [p("a"), p("b")], []]) {
      const shared = new SharedDocument(share(content)), before = shared.vector();
      expect(supplyFirstPage(shared)).toBeUndefined();
      expect(shared.vector()).toEqual(before);
    }
  });

  it("takes in what an app that supplies no page wrote on the removed one without a connection", () => {
    const service = new Service(NOTE), [first, second, late] = Array.from({ length: 3 }, () => new Device(service));
    late.edit(write("y", "1"));
    second.edit(write("x", "a"));
    first.edit(EDITS["removes page 1"]);
    first.send();
    // Before anybody supplies the page, such an app is refused, and cannot read the two together.
    expect(service.takes(late.unsent())).toBe(false);
    second.take();
    second.send();
    expect(service.takes(late.unsent())).toBe(true);
    expect(textOf(service.shared)).toBe("+| y x 2| c 3| d");
  });

  it("never brings a removed page back, nor takes one from its text", () => {
    const shared = settled(NOTE, EDITS["removes page 1"], write("x", "a")), once = contentOf(shared)[0].id;
    // The supplied page is removed as well, while someone writes on it.
    const twice = settled(shared.snapshot(), document => removeSheet(document, once), write("y", "x"));
    expect(textOf(twice)).toBe("+| y 2| c 3| d");
    expect(contentOf(twice)[0].id).not.toBe(once);
    // Undone after someone removed it, a supplied page leaves nothing but the mark of its removal.
    const marked = new SharedDocument(NOTE);
    marked.doc.getMap("deleted").set(once, true);
    expect(textOf(settled(marked.snapshot(), EDITS["removes page 1"], write("x", "a")))).toBe("+| x 2| c 3| d");
    // Moved behind page 2, it keeps its text when page 2 goes from its own.
    const moved = settled(shared.snapshot(), document => moveSheet(document, once, 1));
    expect(textOf(settled(moved.snapshot(), EDITS["removes page 2"], write("z", "c")))).toBe("+| z +| x 3| d");
  });
});
