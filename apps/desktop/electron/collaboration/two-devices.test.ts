import { afterEach, describe, expect, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { InkStroke, OverlayShape, SigmaDocument } from "@/features/document";
import { derivedSectionId } from "@/features/document/model/page-section";
import type { InkLine } from "@/features/drawing";
import type { CollaborationBridge, CollaborationEvent } from "@/features/collaboration/model/bridge";
import { RendererDocumentSession } from "@/features/collaboration/renderer/session";
import { createBlankDocument } from "@/lib/blank-document";
import { appendSheet, notebookSections, removeSheet, settleNotebookEdit } from "@/lib/notebook";
import { allInkStrokes, createInkLine, inkShapes, withInkShapes } from "@/lib/notebook-ink";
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

/** One launch of the app, with the material in its window. */
async function launch(server: HttpInkRoom, index: number, directory: string) {
  const held: CollaborationEvent[] = [];
  let over = false, hear = (event: CollaborationEvent) => { held.push(event); };
  const sessions = new CollaborationSessions(directory, new LocalSigmaDocStore(directory), event => { if (!over) hear(structuredClone(event)); });
  const account = new AbortController();
  Object.defineProperty(sessions, "auth", { value: {
    initialize: async () => {}, cancelSignIn: () => {}, user: () => ({ id: actors[index] }), accountSignal: () => account.signal,
    authorization: async () => "Bearer " + actors[index], config: { apiUrl: server.endpoint },
  } });
  const bridge = new Proxy({}, { get: (_, name) => async (...args: unknown[]) =>
    structuredClone(await (sessions as unknown as Record<PropertyKey, (...args: unknown[]) => unknown>)[name](...structuredClone(args))) }) as CollaborationBridge;
  await sessions.initialize();
  await sessions.openCatalogDocument(file, id);
  const info = (await sessions.info()).sessions.find(item => item.binding.localFileId === file)!;
  const session = new RendererDocumentSession(structuredClone(info), bridge);
  session.setActive(true);
  hear = event => session.receive(event);
  held.forEach(hear);
  await bridge.view(file);
  await expect.poll(() => session.writable).toBe(true);
  const change = (edit: (document: SigmaDocument) => SigmaDocument) => {
    const before = session.project();
    session.change(before, settleNotebookEdit(edit(before), before));
  };
  const shapes = (edit: (now: OverlayShape[]) => OverlayShape[]) => change(document => withInkShapes(document, edit(inkShapes(document))));
  return {
    session, sessions, change,
    get document() { return session.project(); },
    write: (...lines: OverlayShape[]) => shapes(now => [...now, ...lines]),
    erase: (...gone: string[]) => shapes(now => now.filter(shape => !gone.includes(shape.id))),
    async sent() { await session.writesSaved(); await sessions.flush(file, true, true); },
    async close() {
      if (over) return;
      await session.writesSaved();
      over = true;
      session.destroy();
      await sessions.close();
    },
    /** It has the ink of every layer it knows of. */
    get whole() { try { sessions.project(file); return true; } catch { return false; } },
  };
}
type Pc = Awaited<ReturnType<typeof launch>>;

/** Two PCs in the same material, both connected. */
async function both() {
  vi.stubEnv("SIGMA_COLLABORATION_URL", "");
  const server = new HttpInkRoom(material(), id, actors);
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
    server, pcs,
    /** The app is closed, and opened again. */
    async again(index: number) {
      await pcs[index].close();
      // A process ends here: what the closed one still does must not reach the files of the next.
      const left = places[index];
      await fs.rename(left, places[index] = path.join(root, `${index}-${launches++}`));
      // Closed between a new layer and its ink, it shows no ink and takes none until it is connected (`cachedInk`).
      if (!pcs[index].whole) { server.offline.delete(index); server.withoutInk.delete(index); }
      pcs[index] = await launch(server, index, places[index]);
    },
    /** Both have sent all they have, and both show what the service has. */
    async agree() {
      server.offline.clear(); server.withoutInk.clear();
      for (const pc of pcs) await pc.sent();
      for (const pc of pcs) await expect.poll(() => pc.document).toEqual(server.document());
      for (const pc of pcs) expect((await pc.sessions.inkState(file))!.pending).toEqual([]);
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
    if (stepsBack) return;
    const end = server.document(), left = names(end), aside = [...await stashed(0), ...await stashed(1)];
    // When the two removed all pages between them, an empty one is there.
    expect(pages(end).filter(sheet => !sheet.startsWith(derivedSectionId("empty", end.docId))).sort(), log.join("\n")).toEqual([...sheets].filter(sheet => !removed.has(sheet)).sort());
    expect(inkShapes(end).filter(shape => shape.id.startsWith("figure")), log.join("\n")).toHaveLength(figures);
    for (const [line, sheet] of written) {
      // Of what is on a page which someone removed, only what they saw goes with it.
      const known = left.includes(line) || aside.includes(line) || (removed.has(sheet) && seenOnRemoved.has(line));
      expect([line, erased.has(line) ? left.includes(line) : removed.has(sheet) ? known : left.includes(line)], log.join("\n")).toEqual([line, !erased.has(line)]);
    }
  });
});
