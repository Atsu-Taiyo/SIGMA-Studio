import { afterEach, describe, expect, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import * as Y from "yjs";
import { getPageMetrics, PAGE_GAP_PX, type InkStroke, type OverlayShape, type SigmaDocument } from "@/features/document";
import { derivedSectionId } from "@/features/document/model/page-section";
import type { InkLine } from "@/features/drawing";
import type { CollaborationBridge, CollaborationEvent } from "@/features/collaboration/model/bridge";
import { RendererDocumentSession } from "@/features/collaboration/renderer/session";
import { createBlankDocument } from "@/lib/blank-document";
import { appendSheet, notebookSections, removeSheet, settleNotebookEdit } from "@/lib/notebook";
import { allInkStrokes, createInkLine, inkShapes, withInkShapes } from "@/lib/notebook-ink";
import { carryFigures } from "@/lib/notebook-pages";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { HttpInkRoom } from "../../tests/helpers/ink-http-room";
import { LocalSigmaDocStore } from "../local-sigma-doc-store";
import { CollaborationSessions } from "./sessions";

vi.mock("electron", () => ({ safeStorage: {} }));

/**
 * 2 台の PC を、同じ共有サーバーの役につなぐ (HTTP と WebSocket)。1 台は、窓の `RendererDocumentSession` と
 * main の `CollaborationSessions`。間の IPC は、写しを後から渡す。
 */
vi.setConfig({ testTimeout: 60_000, expect: { poll: { timeout: 15_000 } } });
const closing: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0).reverse()) await close();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

const id = "00000000-0000-4000-8000-000000000021", file = "file";
const actors = ["00000000-0000-4000-8000-0000000000a1", "00000000-0000-4000-8000-0000000000b2"];
const S = (section: string) => ({ type: "pageSection", id: section });
const p = (block: string, text = block) => ({ type: "paragraph", id: block, children: [{ type: "text", text }] });
const material = () => parseSigmaDocument({ ...createBlankDocument("手書き"), docId: "doc_two_devices", version: "2.1", content: [S("s0"), p("a"), S("s1"), p("b")] });
const stroke = (name: string, section: string): InkLine => {
  const line = createInkLine(Array.from({ length: 8 }, (_, k) => ({ x: 40 + k * 4, y: 60 + k * 2, pressure: 0.5, time: k * 8 })), "pen", "#222222", 2);
  return { ...line, id: name, props: { ...line.props, ink: { ...line.props.ink, pin: { type: "sheet", sectionId: section, leaf: 0, dx: 0, dy: 40 } } } };
};
const box = (name: string) => ({ id: name, type: "geo", x: 10, y: 20, props: { geo: "rectangle", w: 40, h: 30, fill: "none", color: "#111111", labelColor: "#111111", dash: "solid", size: "m" } }) as OverlayShape;
const typed = (text: string) => (document: SigmaDocument): SigmaDocument =>
  ({ ...document, content: document.content.map(block => block.id === "a" ? p("a", text) : block) as SigmaDocument["content"] });
const names = (document: SigmaDocument) => allInkStrokes(document).map(line => line.id).sort();
const pages = (document: SigmaDocument) => notebookSections(document).map(section => section.id);
const text = (document: SigmaDocument) => JSON.stringify(document.content.find(item => item.id === "a"));

/** One launch of the app's main process. */
async function start(server: HttpInkRoom, index: number, directory: string, hear: (event: CollaborationEvent) => void = () => {}) {
  const local = new LocalSigmaDocStore(directory);
  const sessions = new CollaborationSessions(directory, local, hear);
  const account = new AbortController();
  Object.defineProperty(sessions, "auth", { value: {
    initialize: async () => {}, cancelSignIn: () => {}, user: () => ({ id: actors[index] }), accountSignal: () => account.signal,
    authorization: async () => "Bearer " + actors[index], config: { apiUrl: server.endpoint },
  } });
  await sessions.initialize();
  return { local, sessions, saved: async (fileId: string) => (await local.loadDocument(fileId))! };
}
/** The number of a PC's window, for main. */
const WINDOW = 1;
/** One launch of the app, with the material in its window. `opened`: when the window is there to be used. */
async function launch(server: HttpInkRoom, index: number, directory: string, opened = (session: RendererDocumentSession) => session.writable) {
  const held: CollaborationEvent[] = [];
  let over = false, hear = (event: CollaborationEvent) => { held.push(event); };
  const { sessions, saved } = await start(server, index, directory, event => { if (!over) hear(structuredClone(event)); });
  const bridge = new Proxy({}, { get: (_, name) => async (...args: unknown[]) =>
    structuredClone(await (sessions as unknown as Record<PropertyKey, (...args: unknown[]) => unknown>)[name](...structuredClone(args))) }) as CollaborationBridge;
  await sessions.openCatalogDocument(file, id);
  // Closed before the ink of a new layer was in its files, it shows no ink and takes none until it is connected (`cachedInk`).
  if (!await sessions.inkState(file)) { server.offline.delete(index); server.withoutInk.delete(index); }
  /** What each record of the material was as the window heard of it: its status, and whether it took input. */
  const seen: { journal: string; status: string; writable: boolean }[] = [];
  const show = async () => {
    const shown = new RendererDocumentSession((await bridge.info()).sessions.find(item => item.binding.localFileId === file)!, bridge);
    const see = () => { seen.push({ journal: shown.info.journal!, status: shown.status, writable: shown.writable }); };
    shown.setActive(true);
    shown.subscribeStatus(see);
    see();
    return shown;
  };
  let session = await show();
  // As `DesktopEditor`: a new record of the material is read when main announces it, and what main says meanwhile is for that
  // one. A stop of the input is answered when all that was taken before it is with main.
  sessions.addWriter(WINDOW);
  let reading = Promise.resolve(), rereads = 0;
  const later: CollaborationEvent[] = [];
  const receive = (event: CollaborationEvent) => {
    if (event.type === "reset") {
      rereads++;
      reading = reading.then(show).then(next => {
        rereads--;
        if (over || next.info.journal === session.info.journal) next.destroy();
        else { session.destroy(); session = next; }
        if (!rereads) later.splice(0).forEach(event => session.receive(event));
      });
    } else if (event.type === "input") {
      session.setInputPaused(event.paused);
      if (event.paused) void reading.then(() => session.writesSaved()).then(written => sessions.inputPaused(WINDOW, file, event.pauseId, written));
    } else if (rereads) later.push(event);
    else session.receive(event);
  };
  const heard = () => {
    hear = receive;
    held.splice(0).forEach(hear);
  };
  heard();
  await bridge.view(file);
  await expect.poll(() => opened(session)).toBe(true);
  const change = (edit: (document: SigmaDocument) => SigmaDocument) => {
    const before = session.project();
    session.change(before, settleNotebookEdit(edit(before), before));
  };
  const shapes = (edit: (now: OverlayShape[]) => OverlayShape[]) => change(document => withInkShapes(document, edit(inkShapes(document))));
  return {
    sessions, saved, change, seen,
    get session() { return session; },
    get document() { return session.project(); },
    write: (...lines: OverlayShape[]) => shapes(now => [...now, ...lines]),
    erase: (...gone: string[]) => shapes(now => now.filter(shape => !gone.includes(shape.id))),
    async sent() { await session.writesSaved(); await sessions.flush(file, true, true); },
    /** What main tells the window from now on is on its way until `heard`. */
    hold() { hear = event => { held.push(event); }; },
    heard,
    async close() {
      if (over) return;
      await session.writesSaved();
      over = true;
      await reading;
      session.destroy();
      await sessions.close();
    },
  };
}
type Pc = Awaited<ReturnType<typeof launch>>;

/** Two PCs in the same material, both connected. */
async function both(document = material()) {
  vi.stubEnv("SIGMA_COLLABORATION_URL", "");
  const server = new HttpInkRoom(document, id, actors);
  await server.listen();
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "sigma-two-devices-"));
  closing.push(() => fs.rm(root, { recursive: true, force: true, maxRetries: 5 }), () => server.close());
  let launches = 0;
  const places = actors.map(() => ""), pcs = [] as Pc[];
  for (const index of [0, 1]) {
    places[index] = path.join(root, `${index}-${launches++}`);
    await fs.mkdir(places[index]);
    pcs[index] = await launch(server, index, places[index]);
    closing.push(() => pcs[index].close());
  }
  return {
    server, pcs, root,
    /** The app is closed, and opened again. */
    async again(index: number, opened?: Parameters<typeof launch>[3]) {
      await pcs[index].close();
      // A process ends here: what the closed one still does must not reach the files of the next.
      const left = places[index];
      await fs.rename(left, places[index] = path.join(root, `${index}-${launches++}`));
      pcs[index] = await launch(server, index, places[index], opened);
    },
    /** Both have sent all they have, and both show what the service has. */
    async agree() {
      server.offline.clear(); server.withoutInk.clear();
      for (const pc of pcs) await pc.sent();
      for (const pc of pcs) await expect.poll(() => pc.document).toEqual(server.document());
      // Strokes on a page that someone removed are taken out some seconds later, which can be now.
      for (const pc of pcs) await expect.poll(async () => (await pc.sessions.inkState(file))!.pending).toEqual([]);
      await expect.poll(() => pcs.map(pc => pc.session.status)).toEqual(["saved", "saved"]);
    },
    async stashed(index: number) { return (await pcs[index].sessions.inkState(file))!.stash.map(line => (line as InkStroke).id); },
  };
}

describe("two PCs with the same shared material", () => {
  it("both have all that the other writes, erases, adds and removes", async () => {
    const { server, pcs, agree } = await both();
    pcs[0].write(stroke("a1", "s0"), stroke("a2", "s1")); pcs[1].write(stroke("b1", "s0"));
    await agree();
    expect(names(server.document())).toEqual(["a1", "a2", "b1"]);
    pcs[0].erase("b1"); pcs[1].erase("a1");
    pcs[0].change(appendSheet); pcs[1].change(typed("直した本文"));
    await agree();
    const third = pages(server.document()).at(-1)!;
    pcs[1].write(stroke("b2", third)); pcs[0].change(document => removeSheet(document, "s1"));
    await agree();
    expect(pages(server.document())).toEqual(["s0", third]);
    expect(names(server.document())).toEqual(["b2"]);
    expect(text(pcs[0].document)).toContain("直した本文");
  });

  it("both show the formatting the service has after they make overlapping text bold at once", async () => {
    const { server, pcs, agree, again } = await both(parseSigmaDocument({ ...material(), content: [S("s0"), p("a", "abcd"), S("s1"), p("b")] }));
    type Runs = { type: "text"; text: string; marks?: ["bold"] }[];
    const written = (...children: Runs) => (document: SigmaDocument): SigmaDocument =>
      ({ ...document, content: document.content.map(block => block.id === "a" ? { ...block, children } : block) as SigmaDocument["content"] });
    const bold = (value: string) => ({ type: "text" as const, text: value, marks: ["bold"] as ["bold"] });
    // The order of the two writers decides which formatting Yjs takes for redundant.
    pcs.forEach(({ session }, index) => { session.shared.doc.clientID = index + 1; });
    const heardOf = (index: number) => Y.getState(pcs[index].session.shared.doc.store, 1);
    let holding = false, letGo = () => {};
    const held = new Promise<void>(resolve => { letGo = resolve; });
    server.way = (index, action) => {
      if (index !== 1 || action !== "updates") return;
      holding = true;
      return held;
    };
    pcs[1].change(written(bold("ab"), { type: "text", text: "cd" }));
    await expect.poll(() => holding).toBe(true);
    for (const start of ["a", "Ya"]) {
      pcs[0].change(written(bold(start), { type: "text", text: "bcd" }));
      await pcs[0].sent();
      await expect.poll(() => heardOf(1)).toBe(heardOf(0));
    }
    letGo();
    server.way = undefined;
    await agree();
    await again(1);
    await agree();
  });

  it("does not take a stroke on another page along with a page removed without a connection", async () => {
    const { server, pcs, agree, stashed } = await both();
    pcs[0].write(stroke("a1", "s1"));
    await agree();
    server.disconnect(1);
    pcs[1].change(document => removeSheet(document, "s1"));
    pcs[0].write(stroke("a2", "s0"));
    await pcs[0].sent();
    await agree();
    expect(pages(server.document())).toEqual(["s0"]);
    expect(names(server.document())).toEqual(["a2"]);
    expect([await stashed(0), await stashed(1)]).toEqual([[], []]);
    // Taken back, the page has its stroke again, and the other one is still there.
    pcs[1].session.restore("undo");
    await agree();
    expect(pages(server.document())).toEqual(["s0", "s1"]);
    expect(allInkStrokes(server.document())).toHaveLength(2);
    expect(names(server.document())).toContain("a2");
  });

  it("asks the one who wrote on a page at the moment the other removed it, and has the stroke again when the page is back", async () => {
    const { server, pcs, agree, stashed } = await both();
    pcs[0].write(stroke("a1", "s0"));
    await agree();
    // Sent before this PC hears of the removal, the stroke arrives after it.
    let left = false;
    server.way = (index, action) => {
      if (index !== 0 || action !== "ink/commit") return;
      left = true;
      return expect.poll(() => pages(server.document())).toEqual(["s0"]);
    };
    pcs[0].write(stroke("a2", "s1"));
    await expect.poll(() => left).toBe(true);
    pcs[1].change(document => removeSheet(document, "s1"));
    await expect.poll(() => server.accepted).toHaveLength(2);
    server.way = undefined;
    // Neither has it over what is on another page now, and nobody but the writer takes it out.
    await agree();
    expect(names(server.document())).toEqual(["a1"]);
    const asked = () => pcs.map(({ session }) => session.stashCount);
    await expect.poll(asked).toEqual([1, 0]);
    expect([await stashed(0), await stashed(1)]).toEqual([["a2"], []]);
    await agree();
    expect(names(server.remote.check())).toEqual(["a1"]);

    pcs[1].session.restore("undo");
    await expect.poll(asked).toEqual([0, 0]);
    await agree();
    expect(allInkStrokes(server.document()).map(({ pin }) => pin.type === "sheet" && pin.sectionId)).toEqual(["s0", "s1"]);
  });

  it("keeps what is written while the ink of a layer the other placed is on its way", async () => {
    const { server, pcs, agree } = await both();
    server.withoutInk.add(1);
    pcs[0].write(stroke("a1", "s0"));
    await pcs[0].sent();
    // The body has come, and the ink has not.
    await expect.poll(() => pcs[1].session.shared.project()).toEqual(server.remote.body.project());
    pcs[1].write(stroke("b1", "s0"));
    pcs[1].change(typed("書き足した本文"));
    expect(await pcs[1].session.writesSaved()).toBe(true);
    pcs[1].write(stroke("b2", "s1"));
    expect(names(pcs[1].document)).toEqual(["b1", "b2"]);
    expect(text(pcs[1].document)).toContain("書き足した本文");
    expect(await pcs[1].session.writesSaved()).toBe(true);
    server.withoutInk.clear();
    await agree();
    expect(names(server.document())).toEqual(["a1", "b1", "b2"]);
    expect(text(server.document())).toContain("書き足した本文");
  });

  it("does not set aside a stroke on a page added just before the app was closed and opened again without a connection", async () => {
    const { server, pcs, agree, again, stashed } = await both();
    pcs[0].change(appendSheet);
    await pcs[0].sent();
    await expect.poll(() => pages(pcs[1].document)).toHaveLength(3);
    const third = pages(server.document()).at(-1)!;
    server.disconnect(1);
    await again(1);
    pcs[1].write(stroke("b1", third));
    expect(await pcs[1].session.writesSaved()).toBe(true);
    expect(names(pcs[1].document)).toEqual(["b1"]);
    await agree();
    expect(names(server.document())).toEqual(["b1"]);
    expect(await stashed(1)).toEqual([]);
  });

  // MISS.md R41: every copy of a shared note was made of its body alone, and none of its checks saw that the strokes were missing.
  it("leaves the strokes in a copy on this PC, the ones not sent yet too", async () => {
    const { server, pcs, agree } = await both(), [{ session, sessions, saved, write, erase }] = pcs;
    write(stroke("a1", "s0")); pcs[1].write(stroke("b1", "s1"));
    await agree();
    // From here on, nothing written here reaches the service.
    const send = vi.spyOn(sessions as unknown as { sendOutbox(): Promise<void> }, "sendOutbox").mockRejectedValue(new Error("REFUSED"));
    write(stroke("a2", "s1")); erase("b1");
    expect(await session.writesSaved()).toBe(true);
    expect(names(server.document())).toEqual(["a1", "b1"]);

    const copy = await sessions.copy(file);
    expect(names(await saved(copy.fileId))).toEqual(["a1", "a2"]);

    // "この端末の版をコピーに残して、サーバーの版に戻す"
    send.mockRestore();
    const kept = await sessions.keepCopyAndFollowServer(file, "この端末の版");
    expect(names(await saved(kept.fileId))).toEqual(["a1", "a2"]);
    expect(names(sessions.project(file)!)).toEqual(names(server.document()));
  });

  it("makes no copy without the strokes of a note which this PC never opened", async () => {
    const { server, pcs, agree, root } = await both();
    pcs[0].write(stroke("a1", "s0"));
    await agree();
    await pcs[1].close();
    const { local, sessions, saved } = await start(server, 1, path.join(root, "never-opened"));
    closing.push(() => sessions.close());
    server.withoutInk.add(1);
    await sessions.openCatalogDocument(file, id);
    await expect(sessions.copy(file)).rejects.toThrow();
    expect((await local.listFiles()).map(item => item.title)).not.toContain("手書き");
    server.withoutInk.delete(1);
    expect(names(await saved((await sessions.copy(file)).fileId))).toEqual(["a1"]);
  });

  it("does not say that a plain save kept strokes which only an edit of the shared note can write", async () => {
    const { pcs: [pc], agree } = await both();
    pc.write(stroke("a1", "s0"));
    await agree();
    expect(await pc.sessions.boundarySave(file, pc.document)).toEqual({ ok: true, revision: 1 });
    const more = withInkShapes(pc.document, [...inkShapes(pc.document), stroke("a2", "s0")]);
    expect(await pc.sessions.boundarySave(file, more)).toEqual({ ok: false, error: "SHARED_SESSION_WRITE_REQUIRED" });
  });

  // Without the fixes which came with this test, some of these orders lost a stroke, a page or a figure (not every time).
  // SIGMA_INK_SEEDS=200 looks further. Every fourth one takes steps back as well.
  const orders = process.env.SIGMA_INK_SEEDS ? Array.from({ length: Number(process.env.SIGMA_INK_SEEDS) }, (_, seed) => seed + 1) : [4, 13, 21, 22, 23, 33];
  it.each(orders)("both and the service end with the same material whatever two people do in whatever order (%i)", async start => {
    let seed = start * 7919;
    const random = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    const pick = <T,>(from: readonly T[]) => from[Math.floor(random() * from.length)]!;
    const { server, pcs, agree, again, stashed } = await both(), stepsBack = start % 4 === 0;
    const sheets = new Set(pages(server.document())), written = new Map<string, string>(), log: string[] = [];
    const erased = new Set<string>(), removed = new Set<string>(), seenOnRemoved = new Set<string>();
    let figures = 0;
    const edit = (index: number, choice: number) => {
      const pc = pcs[index], lines = allInkStrokes(pc.document), now = pages(pc.document);
      const line = () => {
        const name = `${"ab"[index]}${written.size}`, sheet = pick(now);
        log.push(`${index} write ${name} on ${sheet}`); written.set(name, sheet);
        return stroke(name, sheet);
      };
      if (choice < 0.4) pc.write(line());
      // What is written after a figure goes above it: into a chunk of its own.
      else if (choice < 0.52) { log.push(`${index} figure${figures}`); pc.write(box(`figure${figures++}`), line()); }
      else if (choice < 0.67 && lines.length) { const { id: name } = pick(lines); log.push(`${index} erase ${name}`); pc.erase(name); erased.add(name); }
      else if (choice < 0.82) pc.change(document => {
        const next = appendSheet(document), added = pages(next).at(-1)!;
        log.push(`${index} add ${added}`); sheets.add(added);
        return next;
      });
      else if (now.length > 1) {
        // Often the page of the last line: the chunk on top has the fewest lines, and is the one which the other writes into.
        const last = lines.at(-1)?.pin, sheet = random() < 0.6 && last?.type === "sheet" ? last.sectionId : pick(now);
        log.push(`${index} remove ${sheet}`); removed.add(sheet);
        for (const { id: name, pin } of lines) if (pin.type === "sheet" && pin.sectionId === sheet) seenOnRemoved.add(name);
        pc.change(document => removeSheet(document, sheet));
      }
    };
    for (let step = 0; step < 60; step++) {
      const index = pick([0, 1]), choice = random();
      if (choice < 0.62) edit(index, random());
      else if (choice < 0.67) {
        if (stepsBack) { const way = pick(["undo", "undo", "redo"] as const); log.push(`${index} ${way}`); pcs[index].session.restore(way); }
      } else if (choice < 0.77) {
        if (server.offline.has(index)) server.offline.delete(index); else server.disconnect(index);
        log.push(`${index} ${server.offline.has(index) ? "offline" : "online"}`);
      } else if (choice < 0.83) {
        // The body comes by the socket, and a new layer's ink cannot be read.
        if (!server.withoutInk.delete(index)) server.withoutInk.add(index);
        log.push(`${index} ${server.withoutInk.has(index) ? "without" : "with"} ink`);
      } else if (choice < 0.87) { log.push(`${index} again`); await again(index); }
      else if (choice < 0.93) await new Promise(resolve => setTimeout(resolve, random() * 30));
      else { log.push("agree"); await agree(); }
    }
    await agree();
    // Strokes that crossed the removal of their page are with the one who wrote them after a while.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 5000 });
    await agree(); await agree();
    if (stepsBack) return;
    const end = server.document(), left = names(end), aside = [...await stashed(0), ...await stashed(1)];
    // When the two removed all pages between them, an empty one is there, until one of them adds a page.
    const standsIn = (sheet: string) => sheet.startsWith(derivedSectionId("empty", end.docId));
    expect(pages(end).filter(sheet => !standsIn(sheet)).sort(), log.join("\n")).toEqual([...sheets].filter(sheet => !removed.has(sheet)).sort());
    expect(inkShapes(end).filter(shape => shape.id.startsWith("figure")), log.join("\n")).toHaveLength(figures);
    for (const [line, sheet] of written) {
      // Of what is on a page which someone removed, only what they saw goes with it.
      const known = left.includes(line) || aside.includes(line) || (removed.has(sheet) && seenOnRemoved.has(line));
      expect([line, erased.has(line) ? left.includes(line) : removed.has(sheet) || standsIn(sheet) ? known : left.includes(line)], log.join("\n")).toEqual([line, !erased.has(line)]);
    }
  });
});

// MISS.md R43: nobody can read the two together. A PC was "offline" from then on, also after a restart.
describe("text on the first page, which the other PC removes at that moment", () => {
  const writes = (document: SigmaDocument): SigmaDocument =>
    ({ ...document, content: document.content.flatMap(block => block.id === "a" ? [block, p("x")] : [block]) as SigmaDocument["content"] });
  const removes = (document: SigmaDocument) => removeSheet(document, "s0");
  /** The body with a bar behind each page. `+` is a page that was supplied, for the text or by an app that found the note empty. */
  const body = ({ content }: SigmaDocument) => content.map(block => block.type !== "pageSection" ? block.id : block.id.startsWith("s") ? `${block.id}|` : "+|").join(" ");
  /** The first PC writes, and the second one removes the page. */
  const act = (pcs: Pc[], index: number) => pcs[index].change([writes, removes][index]);

  it.each([0, 1])("is on a page of its own in the end, when PC %i had no connection", async away => {
    const { server, pcs, agree } = await both();
    server.disconnect(away);
    act(pcs, away);
    act(pcs, 1 - away);
    await pcs[1 - away].sent();
    await agree();
    expect(body(server.document())).toBe("+| x s1| b");
  });

  it.each([[0, 1], [1, 0]])("is on a page of its own in the end, when both are connected and PC %i is the first", async (first, second) => {
    const { server, pcs, agree } = await both();
    const left = new Set<number>(), taken = Promise.withResolvers<void>();
    server.way = (index, action) => {
      if (action !== "updates" || left.has(index)) return;
      left.add(index);
      if (index === second) return taken.promise;
      return expect.poll(() => left.size).toBe(2);
    };
    act(pcs, 0); act(pcs, 1);
    await expect.poll(() => server.remote.bodySeq).toBe(1);
    taken.resolve();
    await agree();
    expect(body(server.document())).toBe("+| x s1| b");
    // The second one's edit went with the page. If it heard of the first one's before that, the page goes once more, and that is all.
    expect(server.remote.bodySeq).toBeLessThanOrEqual(3);
  });

  it("is sent once the app is opened again, with the strokes, when an earlier version was left with no way on", async () => {
    const { server, pcs, agree, again, stashed } = await both();
    server.disconnect(0);
    act(pcs, 0);
    pcs[0].write(stroke("a1", "s0"), stroke("a2", "s1"));
    pcs[0].change(typed("直した本文"));
    expect(await pcs[0].session.writesSaved()).toBe(true);
    act(pcs, 1);
    await pcs[1].sent();
    // It could keep neither the removal nor the page that the two need. A refusal which it kept is for this version to try again.
    const { journal } = (pcs[0].sessions as unknown as { sessions: Map<string, { journal: { directory: string; outbox(): { identity: { operationId: string } }[] } }> }).sessions.get(file)!;
    const unsent = journal.outbox().map(({ identity }) => identity.operationId);
    await fs.writeFile(path.join(journal.directory, "refused.json"), JSON.stringify({ version: 1, key: unsent.join(), appVersion: "0.2026.1186", serverRevisionHash: null,
      code: "INVALID_REQUEST", status: 400, reason: "custom@content.#", operationId: unsent[0], position: 1, at: new Date().toISOString() }));
    await again(0);
    await agree();
    expect(body(server.document())).toBe("+| x s1| b");
    expect(names(server.document())).toEqual(["a2"]);
    // The stroke on the removed page is kept for the one who drew it, as ever.
    await expect.poll(() => stashed(0)).toEqual(["a1"]);
  });

  it.each([0, 1])("goes back to the page when its removal is taken back, and leaves no empty page: PC %i had no connection", async away => {
    // Fixed to the paper of the second page. The editor moves it with the pages.
    const stride = getPageMetrics().page.heightPx + PAGE_GAP_PX, place = stride + 20;
    const { server, pcs, agree } = await both(withInkShapes(material(), [{ ...box("figure"), y: place, anchor: { type: "page" } } as OverlayShape]));
    const expectBody = async (expected: string) => {
      await agree();
      expect(body(server.document())).toBe(expected);
      expect(inkShapes(server.document()).map(({ y }) => y)).toEqual([expect.closeTo(place)]);
    };
    server.disconnect(away);
    act(pcs, 0);
    pcs[1].change(document => carryFigures(removes(document), document, { pages: new Map([["s0", 0], ["s1", 1]]), count: 2, stride }));
    expect(inkShapes(pcs[1].document)[0].y).toBeCloseTo(20);
    await pcs[1 - away].sent();
    await expectBody("+| x s1| b");
    pcs[1].session.restore("undo");
    await expectBody("s0| a x s1| b");
    pcs[1].session.restore("redo");
    await expectBody("+| x s1| b");
    pcs[0].session.restore("undo");
    await expectBody("+| s1| b");
  });

  it("keeps the page that was supplied when someone has drawn on it", async () => {
    const { server, pcs, agree } = await both();
    server.disconnect(1);
    act(pcs, 0); act(pcs, 1);
    await agree();
    pcs[0].write(stroke("a1", pages(pcs[0].document)[0]));
    await agree();
    pcs[1].session.restore("undo");
    await agree();
    expect(body(server.document())).toBe("+| s0| a x s1| b");
    expect(names(server.document())).toEqual(["a1"]);
  });

  it("does not keep a PC that may no longer write from what the others do", async () => {
    const { server, pcs, agree } = await both();
    server.disconnect(0);
    act(pcs, 0);
    expect(await pcs[0].session.writesSaved()).toBe(true);
    server.viewers.add(0);
    act(pcs, 1);
    await pcs[1].sent();
    server.offline.clear();
    await expect(pcs[0].sent()).rejects.toThrow("READ_ONLY");
    pcs[1].change(document => ({ ...document, content: [...document.content, p("c")] as SigmaDocument["content"] }));
    await expect.poll(() => body(pcs[0].document)).toBe("+| x s1| b c");
    expect(body(server.document())).toBe("s1| b c");
    // What it could not send goes once it may again.
    server.viewers.clear();
    await agree();
    expect(body(server.document())).toBe("+| x s1| b c");
  });
});

// MISS.md R44: the PC asked with the epoch it had for hours, and what it held could not be taken out of it.
describe("a material that moves on to another version", () => {
  /** Two PCs with a stroke in the material. The timer that syncs, and the date it goes by, are this test's. */
  const opened = async (...strokes: InkLine[]) => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"], now: Date.now() });
    const all = await both(), { server, pcs, agree, again } = all;
    server.versions = ["2.0", "2.1", "2.2"];
    if (strokes.length) pcs[0].write(...strokes);
    await agree();
    const since = server.asked.length;
    return {
      ...all,
      async minutes(count: number) {
        for (let step = 0; step < count * 12; step++) {
          vi.advanceTimersByTime(5000);
          await new Promise(resolve => setTimeout(resolve, 3));
        }
      },
      /** The second PC moves the material to a later format, and is in its next epoch. */
      async move() {
        await pcs[1].sessions.upgradePaper(file);
        await again(1);
        expect(pcs[1].document.version).toBe("2.2");
      },
      /** What the first PC has asked for since both had the stroke. */
      asked: () => server.asked.slice(since).filter(([index]) => index === 0).map(([, action]) => action),
      /** The first PC's connection. */
      connection: () => [...server.sockets].find(([, index]) => index === 0)?.[0],
    };
  };
  const state = (pc: Pc) => [pc.session.status, pc.session.writable, pc.sessions.describe(file).status];
  const over = ["epoch-error", false, "epoch-error"], usable = ["saved", true, "saved"];
  const detail = (pc: Pc) => pc.sessions.describe(file).detail!;
  /** It has heard of it, and stays as it is until the person has chosen. */
  const waits = async (pc: Pc) => {
    await expect.poll(() => detail(pc).held).toBe(true);
    await expect.poll(() => state(pc)).toEqual(over);
  };
  const c = p("c", "そのあとの本文");
  const adds = (document: SigmaDocument) => ({ ...document, content: [...document.content, c] as SigmaDocument["content"] });

  // How it hears of it, and what it has asked for in the epoch that is over.
  it.each([
    ["by its connection", ["sync"]],
    ["when it is back", []],
    ["by the answer to a request", ["sync"]],
    ["when it is opened again", ["sync"]],
  ])("opens it by itself when it has sent all it had (told %s)", async (told, late) => {
    const { server, pcs, move, again, minutes, asked, connection, agree } = await opened(stroke("a1", "s0"));
    if (told === "when it is opened again") await pcs[0].close();
    else if (told !== "by its connection") server.disconnect(0);
    const { journal } = pcs[0].session.info;
    await move();
    pcs[1].write(stroke("b1", "s0")); pcs[1].change(typed("移したあとの本文"));
    await pcs[1].sent();
    if (told === "by the answer to a request") {
      server.greeting = index => index === 0 ? new Promise(() => {}) : undefined;
      vi.advanceTimersByTime(60_000);
    }
    server.offline.clear();
    if (told === "when it is opened again") await again(0);
    else await pcs[0].sessions.presence(file, null);
    const pc = pcs[0];
    await expect.poll(() => pc.document.version).toBe("2.2");
    server.greeting = undefined;
    expect(asked().slice(0, late.length + 2)).toEqual([...late, "snapshot", "chunks"]);
    // Once it had heard, the record that is over took no input any more, not even for a moment.
    const old = pc.seen.filter(shown => shown.journal === journal), heard = old.findIndex(({ status }) => status === "epoch-error");
    expect(heard).not.toBe(-1);
    expect(old.slice(heard).every(({ status, writable }) => status === "epoch-error" && !writable)).toBe(true);

    await expect.poll(() => state(pc)).toEqual(usable);
    await expect.poll(connection).toBeDefined();
    pc.write(stroke("a2", "s1")); pc.change(adds);
    await agree();
    expect([names(server.document()), text(server.document()), server.document().content.at(-1)]).toEqual([["a1", "a2", "b1"], text(pcs[1].document), c]);
    // It is the one it opens from now on.
    await minutes(3);
    await again(0);
    pcs[0].erase("b1");
    await agree();
    expect(names(server.document())).toEqual(["a1", "a2"]);
  });

  it.each([["by itself", false], ["after a copy", true]])("opens an earlier version too, and puts the strokes set aside back on their page there (%s)", async (_, copies) => {
    const { server, pcs, move, agree, stashed, minutes } = await opened(stroke("a1", "s0")), earlier = server.remote.version();
    server.disconnect(0);
    pcs[0].write(stroke("a2", "s1"));
    pcs[1].change(document => removeSheet(document, "s1"));
    await pcs[1].sent();
    await agree();
    if (copies) {
      server.disconnect(0);
      pcs[0].change(adds);
    }
    await move();
    if (copies) {
      server.offline.clear();
      await pcs[0].sessions.presence(file, null);
      await waits(pcs[0]);
      await pcs[0].sessions.keepCopyAndFollowServer(file, "手元のコピー");
    }
    await expect.poll(() => pcs[0].document.version).toBe("2.2");
    await agree();
    expect([pages(pcs[0].document), await stashed(0)]).toEqual([["s0"], ["a2"]]);
    // Someone else takes it back. One of the PCs may only read it.
    server.viewers.add(1);
    server.restore(earlier);
    for (const pc of pcs) await expect.poll(() => [pc.document.version, pages(pc.document)]).toEqual(["2.1", ["s0", "s1"]]);
    // Each page has its stroke. The one put back is a new one, a few seconds after its page.
    const strokes = (document: SigmaDocument) => allInkStrokes(document).map(({ pin }) => pin.type === "sheet" && pin.sectionId).sort();
    await minutes(1);
    await expect.poll(() => strokes(pcs[0].document)).toEqual(["s0", "s1"]);
    await agree();
    expect([strokes(server.document()), await stashed(0)]).toEqual([["s0", "s1"], []]);
  });

  it.each<[string, (pc: Pc) => unknown]>([
    ["an edit", pc => pc.change(adds)],
    ["a stroke", pc => pc.write(stroke("a2", "s1"))],
  ])("asks for nothing more while %s was not sent, and puts it in a copy first", async (_, leaves) => {
    const { server, pcs, move, minutes, asked, connection, again, agree } = await opened(stroke("a1", "s0")), pc = pcs[0];
    server.disconnect(0);
    leaves(pc);
    expect(await pc.session.writesSaved()).toBe(true);
    await move();
    pcs[1].write(stroke("b1", "s0")); pcs[1].change(typed("移したあとの本文"));
    await pcs[1].sent();
    const before = pc.document;
    server.offline.clear();
    await pc.sessions.presence(file, null);
    await waits(pc);
    await minutes(5);
    await pc.sessions.view(null); await pc.sessions.view(file); await pc.sessions.presence(file, null);
    expect(asked()).toEqual([]);
    await expect.poll(connection).toBeUndefined();
    expect([state(pc), pc.document]).toEqual([over, before]);
    await expect(pc.sessions.retitle(file, before.metadata.title, "共有の一覧での名前", () => {})).rejects.toThrow("READ_ONLY");

    // The app may be closed in between.
    await again(0, session => session.status === "epoch-error");
    await waits(pcs[0]);
    const { fileId, title } = await pcs[0].sessions.keepCopyAndFollowServer(file, "手元のコピー"), copy = await pcs[0].saved(fileId);
    expect([title, names(copy), copy.content]).toEqual(["手元のコピー", names(before), before.content]);
    await agree();
    expect(names(server.document())).toEqual(["a1", "b1"]);
    pcs[0].write(stroke("a3", "s1"));
    await agree();
    expect([names(server.document()), text(server.document())]).toEqual([["a1", "a3", "b1"], text(pcs[1].document)]);
  });

  it.each([["with nothing to send", false], ["with an edit that was not sent", true]])("asks at once although it waits after a failed request (%s)", async (_, unsent) => {
    const { server, pcs, move } = await opened(stroke("a1", "s0")), pc = pcs[0];
    // Its connection is open all the time.
    server.offline.add(0);
    if (unsent) pc.change(adds);
    await expect(pc.sessions.flush(file, true)).rejects.toThrow();
    const failed = Date.now();
    server.offline.clear();
    await move();
    if (unsent) await waits(pc);
    else await expect.poll(() => pc.document.version).toBe("2.2");
    // The next request would be sent 5 to 10 seconds after that one.
    expect(Date.now() - failed).toBeLessThan(5000);
  });

  it("waits for the person too when only an image was not sent", async () => {
    const { server, pcs, move } = await opened(stroke("a1", "s0")), pc = pcs[0];
    server.disconnect(0);
    await pc.sessions.asset(file, "asset_picture", `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 3"/>')}`);
    await move();
    server.offline.clear();
    await pc.sessions.presence(file, null);
    await waits(pc);
  });

  it.each([
    ["the ones of someone else had come", false],
    ["those that it had read were in its files", true],
  ])("keeps the strokes that were not sent, although it was closed before %s", async (_, lost) => {
    const { server, pcs, move, asked, again, root } = await opened();
    // It hears of the first layer, and cannot read the strokes in it.
    server.withoutInk.add(0);
    pcs[1].write(stroke("b1", "s1"));
    await expect.poll(asked).toContain("chunks");
    server.disconnect(0);
    pcs[0].write(stroke("a1", "s0"));
    await pcs[0].close();
    if (lost) for (const name of await fs.readdir(root, { recursive: true }))
      if (name.startsWith("0-") && name.endsWith("accepted.json")) await fs.rm(path.join(root, name));
    await move();
    await again(0, session => session.status === "epoch-error");
    await waits(pcs[0]);
    await expect.poll(() => names(pcs[0].document)).toEqual(lost ? [] : ["a1"]);
    const kept = pcs[0].sessions.keepCopyAndFollowServer(file, "手元のコピー");
    // No copy that looks as if there had been no strokes.
    if (lost) return await expect(kept).rejects.toThrow("EPOCH_CHANGED");
    expect(names(await pcs[0].saved((await kept).fileId))).toEqual(["a1"]);
    await expect.poll(() => names(pcs[0].document)).toEqual(["b1"]);
  });

  it("does not leave out what is written until its window has stopped", async () => {
    const { pcs, move, asked } = await opened(stroke("a1", "s0")), pc = pcs[0];
    pc.hold();
    await move();
    // All was sent when it looked. It has the material as it is now, and stops the input, of which the window has not heard yet.
    await expect.poll(asked).toEqual(["sync", "snapshot", "chunks"]);
    pc.write(stroke("a2", "s1")); pc.change(typed("移る直前に打った本文"));
    pc.heard();
    await waits(pc);
    const written = pc.document;
    expect([names(written), text(written)]).toEqual([["a1", "a2"], expect.stringContaining("移る直前に打った本文")]);
    const copy = await pc.saved((await pc.sessions.keepCopyAndFollowServer(file, "手元のコピー")).fileId);
    expect([names(copy), copy.content]).toEqual([["a1", "a2"], written.content]);
    await expect.poll(() => [names(pc.document), text(pc.document)]).toEqual([["a1"], text(pcs[1].document)]);
  });

  it("waits for the person when its window cannot say that all it took is kept", async () => {
    const { pcs, move, asked, minutes } = await opened(stroke("a1", "s0")), pc = pcs[0];
    const answer = vi.spyOn(pc.session, "writesSaved").mockResolvedValue(false);
    await move();
    await waits(pc);
    await minutes(5);
    expect([asked(), state(pc), pc.document.version]).toEqual([["sync", "snapshot", "chunks"], over, "2.1"]);
    answer.mockRestore();
    await pc.sessions.keepCopyAndFollowServer(file, "手元のコピー");
    await expect.poll(() => pc.document.version).toBe("2.2");
  });

  it("stays as it is while the material as it is now cannot be read, and tries again later", async () => {
    const { server, pcs, move, asked, minutes, agree } = await opened(stroke("a1", "s0")), pc = pcs[0], before = pc.document;
    server.withoutInk.add(0);
    let answered = () => {};
    const minute = new Promise<void>(resolve => { answered = resolve; });
    server.way = (index, action) => index === 0 && action === "chunks" ? minute : undefined;
    await move();
    await expect.poll(asked).toEqual(["sync", "snapshot"]);
    await minutes(1);
    expect(asked()).toEqual(["sync", "snapshot"]);
    server.way = undefined;
    answered();
    await expect.poll(asked).toEqual(["sync", "snapshot", "chunks"]);
    await minutes(5);
    expect([state(pc), pc.document, detail(pc).held]).toEqual([over, before, undefined]);
    // After 10, 20 and 40 seconds, and then once a minute.
    const tries = asked().filter(action => action === "snapshot").length;
    expect(tries).toBeGreaterThanOrEqual(5);
    expect(tries).toBeLessThanOrEqual(9);
    const { auth, sessions } = pc.sessions as unknown as { auth: { user(): unknown }; sessions: Map<string, { opening?: Promise<void> }> };
    await expect.poll(() => sessions.get(file)!.opening).toBeUndefined();
    const all = asked().length, other = vi.spyOn(auth, "user").mockReturnValue({ id: actors[1] });
    await minutes(3);
    expect([asked().length, state(pc)]).toEqual([all, over]);
    other.mockRestore();
    server.removed.add(0);
    await minutes(2);
    await expect.poll(() => state(pc)).toEqual(["permission-error", false, "permission-error"]);
    server.removed.clear();
    server.withoutInk.clear();
    await minutes(2);
    await expect.poll(() => pc.document.version).toBe("2.2");
    pc.write(stroke("a2", "s1"));
    await agree();
  });

  it("is opened once, however often it is asked for", async () => {
    const { pcs, move, asked, agree, root } = await opened(stroke("a1", "s0")), pc = pcs[0];
    pc.hold();
    await move();
    const all = Promise.all([pc.sessions.reload(file), pc.sessions.reload(file)]);
    pc.heard();
    await all;
    await expect.poll(() => pc.document.version).toBe("2.2");
    expect(asked().filter(action => action === "snapshot")).toHaveLength(1);
    expect((await fs.readdir(root, { recursive: true })).filter(name => name.includes("documents") && path.basename(name).startsWith(id + "-epoch-2") && /\D0-/.test("/" + name))).toHaveLength(1);
    await agree();
  });

  it("shows what it has when the material has a format that only a newer app reads", async () => {
    const { server, pcs, asked, minutes } = await opened(stroke("a1", "s0")), pc = pcs[0], before = pc.document;
    await pcs[1].close();
    server.newerFormat("2.3");
    await expect.poll(asked).toEqual(["sync", "snapshot"]);
    await minutes(10);
    expect([asked(), state(pc), pc.document]).toEqual([["sync", "snapshot"], over, before]);
    await expect(pc.sessions.reload(file)).rejects.toThrow("NEWER_FORMAT_REQUIRES_UPDATE");
    expect([state(pc), pc.document]).toEqual([over, before]);
  });

  it("goes on after the app was closed on the way", async () => {
    const { pcs, move, asked, again, agree } = await opened(stroke("a1", "s0"));
    pcs[0].hold();
    await move();
    await expect.poll(asked).toEqual(["sync", "snapshot", "chunks"]);
    const closed = performance.now();
    await again(0);
    // It has not waited for the answer of the window, which is gone.
    expect(performance.now() - closed).toBeLessThan(10_000);
    await expect.poll(() => pcs[0].document.version).toBe("2.2");
    pcs[0].write(stroke("a2", "s1"));
    await agree();
  });

  it("goes on in the same record when only its connection was closed as if it had moved", async () => {
    const { server, pcs, agree, minutes, asked, connection } = await opened(stroke("a1", "s0")), pc = pcs[0], { journal } = pc.session.info;
    const closed = async () => {
      await expect.poll(connection).toBeDefined();
      const heard = pc.seen.length;
      connection()!.close(4409, "EPOCH_CHANGED");
      await expect.poll(() => pc.seen.slice(heard)).toContainEqual({ journal, status: "epoch-error", writable: false });
    };
    await closed();
    await expect.poll(() => state(pc)).toEqual(usable);
    // A service that keeps doing this is not asked at once every time.
    await closed();
    const before = asked().length;
    await new Promise(resolve => setTimeout(resolve, 200));
    expect([asked().length, state(pc)]).toEqual([before, over]);
    await minutes(1);
    await expect.poll(() => state(pc)).toEqual(usable);
    pc.change(typed("つなぎ直したあとの本文"));
    await agree();
    expect(asked()).not.toContain("snapshot");
    // Should the service ever be back in the epoch that it had left, the way on is this way back.
    server.disconnect(0);
    pc.change(adds);
    server.offline.clear();
    server.remote.epoch++;
    await expect(pc.sent()).rejects.toThrow("EPOCH_CHANGED");
    server.remote.epoch--;
    await pc.sessions.reload(file);
    await agree();
    expect([pc.session.info.journal, server.document().content.at(-1), detail(pc).held]).toEqual([journal, c, undefined]);
  });

  it("takes nothing from there into what it has, when that comes before the service's first word", async () => {
    const { server, pcs, move, connection } = await opened(stroke("a1", "s0")), pc = pcs[0];
    server.disconnect(0);
    pc.change(typed("送れていない本文"));
    const before = pc.document;
    await move();
    let greet = () => {};
    const greeted = new Promise<void>(resolve => { greet = resolve; });
    server.greeting = index => index === 0 ? greeted : undefined;
    server.offline.clear();
    await pc.sessions.presence(file, null);
    await expect.poll(connection).toBeDefined();
    pcs[1].write(stroke("b1", "s0"));
    pcs[1].change(document => ({ ...document, content: document.content.filter(block => block.id !== "a") as SigmaDocument["content"] }));
    await pcs[1].sent();
    // The answer to this comes after all that was sent before it is taken.
    await new Promise<void>(resolve => { const socket = connection()!; socket.once("pong", () => resolve()); socket.ping(); });
    greet();
    await waits(pc);
    const copy = await pc.saved((await pc.sessions.copy(file)).fileId);
    expect([names(copy), copy.content]).toEqual([["a1"], before.content]);
  });

  it("puts in the copy what could not be sent, and what was written as the window heard of it", async () => {
    const { server, pcs, move, minutes, again, agree } = await opened(stroke("a1", "s0")), pc = pcs[0];
    // One edit is on its way as the material moves.
    let gone = false, moved = () => {};
    const switched = new Promise<void>(resolve => { moved = resolve; });
    server.way = (index, action) => {
      if (index !== 0 || action !== "updates") return;
      gone = true;
      return switched;
    };
    pc.change(typed("送っている途中の本文"));
    await expect.poll(() => gone).toBe(true);
    pc.hold();
    await move();
    moved();
    server.way = undefined;
    await expect(pc.sessions.flush(file, true)).rejects.toThrow("EPOCH_CHANGED");
    // The window has not heard yet, and the person writes on.
    pc.write(stroke("a2", "s1")); pc.change(adds);
    expect(await pc.session.writesSaved()).toBe(true);
    pc.heard();
    await waits(pc);
    await minutes(1);
    expect(detail(pc).pendingOperations).toBe(3);
    const mine = pc.document;

    const { fileId, title } = await pc.sessions.keepCopyAndFollowServer(file, "手書きのコピー");
    const copy = await pc.saved(fileId);
    expect([title, names(copy), copy.content]).toEqual(["手書きのコピー", ["a1", "a2"], mine.content]);
    expect(text(copy)).toContain("送っている途中の本文");
    // The material is as the other one has it, and nothing of this is waiting for it.
    expect(detail(pc).pendingOperations).toBe(0);
    await again(0);
    await agree();
    expect(server.document().content).toEqual(material().content);
    expect(names(server.document())).toEqual(["a1"]);
  });
});
