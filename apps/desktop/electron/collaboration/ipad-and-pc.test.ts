// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { InkStroke, SigmaDocument } from "@/features/document";
import { derivedSectionId } from "@/features/document/model/page-section";
import type { CollaborationBridge, CollaborationEvent } from "@/features/collaboration/model/bridge";
import { RendererDocumentSession } from "@/features/collaboration/renderer/session";
import { appendSheet, notebookSections, removeSheet, setSheetBackground, settleNotebookEdit } from "@/lib/notebook";
import { allInkStrokes, inkShapes, withInkShapes } from "@/lib/notebook-ink";
import { id, ipadActor, material, nativeSide, p, page, pcActor, stroke } from "../../../ipad/tests/unit/native-room";
import { HttpInkRoom } from "../../tests/helpers/ink-http-room";
import { LocalSigmaDocStore } from "../local-sigma-doc-store";
import { registerCollaborationIpc } from "./ipc";
import { CollaborationSessions } from "./sessions";

/**
 * 1 台の iPad と 1 台の PC を、同じ共有サーバーの役につなぐ。iPad は、アプリの画面が共有教材に使う部品 (`SharedMaterial`) と、
 * Swift の側が答えること。PC は、窓の `RendererDocumentSession`、preload、IPC の検査、main の `CollaborationSessions` (HTTP と WebSocket)。
 */
const electron = vi.hoisted(() => ({
  handlers: new Map<string, (event: object, ...args: unknown[]) => unknown>(),
  world: {} as Record<string, unknown>,
  window: undefined as unknown as EventEmitter,
  sender: undefined as unknown as object,
}));
vi.mock("electron", () => ({
  safeStorage: {},
  ipcMain: { handle: (channel: string, handler: (event: object, ...args: unknown[]) => unknown) => { electron.handlers.set(channel, handler); } },
  contextBridge: { exposeInMainWorld: (name: string, api: unknown) => { electron.world[name] = api; } },
  ipcRenderer: {
    // What passes between the processes is copied.
    invoke: async (channel: string, ...args: unknown[]) => structuredClone(await electron.handlers.get(channel)!(electron.sender, ...structuredClone(args))),
    on: (channel: string, listener: (...args: unknown[]) => void) => { electron.window.on(channel, listener); },
    removeListener: (channel: string, listener: (...args: unknown[]) => void) => { electron.window.off(channel, listener); },
  },
}));
// Who may call is tested in trusted-ipc.test.ts.
vi.mock("../trusted-ipc", async () => ({ ipcMain: (await import("electron")).ipcMain }));

beforeAll(async () => {
  electron.window = new EventEmitter().setMaxListeners(0);
  const frame = {};
  electron.sender = { senderFrame: frame, sender: Object.assign(new EventEmitter().setMaxListeners(0), { id: 1, mainFrame: frame }) };
  await import("../preload");
});
vi.setConfig({ testTimeout: 60_000, expect: { poll: { timeout: 15_000 } } });
const closing: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0).reverse()) await close();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

const IPAD = 0, PC = 1, file = "shared-material";
const names = (document: SigmaDocument) => allInkStrokes(document).map(line => line.id).sort();
const pages = (document: SigmaDocument) => notebookSections(document).map(section => section.id);

async function service(document = material("2.1")) {
  vi.stubEnv("SIGMA_COLLABORATION_URL", "");
  const server = new HttpInkRoom(document, id, [ipadActor, pcActor], new Map([[pcActor, { providerDisplayName: "山田 花子", avatarVersion: 3 }]]));
  await server.listen();
  closing.push(() => server.close());
  return server;
}

async function folder() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "sigma-ipad-and-pc-"));
  closing.push(() => fs.rm(directory, { recursive: true, force: true, maxRetries: 5 }));
  return directory;
}

/** One launch of the PC's app, with the material in its window. */
async function openPc(server: HttpInkRoom, directory: string) {
  let session: RendererDocumentSession | undefined, over = false;
  const sessions = new CollaborationSessions(directory, new LocalSigmaDocStore(directory), event => {
    if (!over) electron.window.emit("collaboration:event", {}, structuredClone(event));
  });
  const account = new AbortController();
  Object.defineProperty(sessions, "auth", { value: {
    initialize: async () => {}, cancelSignIn: () => {}, user: () => ({ id: pcActor }), accountSignal: () => account.signal,
    authorization: async () => "Bearer " + pcActor, config: { apiUrl: server.endpoint },
  } });
  registerCollaborationIpc(sessions);
  const bridge = (electron.world.desktopAPI as { collaboration: CollaborationBridge }).collaboration;
  // The window reads the sessions anew when main replaced one, and takes what came meanwhile after that (`DesktopEditor`).
  let reading: Promise<void> | undefined;
  const held: CollaborationEvent[] = [];
  const read = () => reading = (reading ?? Promise.resolve()).then(async () => {
    const info = (await bridge.info()).sessions.find(item => item.binding.localFileId === file)!;
    if (!session || session.info.binding.epoch !== info.binding.epoch || session.info.journal !== info.journal) {
      session?.destroy();
      session = new RendererDocumentSession(info, bridge);
      session.setActive(true);
    }
    held.splice(0).forEach(event => session!.receive(event));
  });
  let settled = false;
  const stop = bridge.onEvent(event => {
    // Asked to stop, the window says when all that was written in it has reached main (`DesktopEditor`).
    if (event.type === "input") {
      const { fileId, pauseId, paused } = event;
      session!.setInputPaused(paused);
      if (paused) void session!.writesSaved().then(saved => bridge.inputPaused!(fileId, pauseId, saved));
      return;
    }
    if (event.type === "reset") { settled = false; const mine = read(); void mine.then(() => { settled = reading === mine; }); }
    else if (settled) session!.receive(event); else held.push(event);
  });
  await sessions.initialize();
  await sessions.openCatalogDocument(file, id);
  await read();
  settled = true;
  await bridge.view(file);
  await expect.poll(() => session!.writable).toBe(true);
  const change = (edit: (document: SigmaDocument) => SigmaDocument) => {
    const before = session!.project();
    session!.change(before, settleNotebookEdit(edit(before), before));
  };
  return {
    bridge, sessions, change,
    get session() { return session!; },
    get document() { return session!.project(); },
    write: (...lines: ReturnType<typeof stroke>[]) => change(document => withInkShapes(document, [...inkShapes(document), ...lines])),
    erase: (...gone: string[]) => change(document => withInkShapes(document, inkShapes(document).filter(shape => !gone.includes(shape.id)))),
    async close() {
      if (over) return;
      await session!.writesSaved();
      over = true;
      stop(); session!.destroy();
      await sessions.close();
    },
    /** It has the ink of every layer it knows of. */
    get whole() { try { sessions.project(file); return true; } catch { return false; } },
  };
}

type Ipad = Awaited<ReturnType<typeof page>>;
type Pc = Awaited<ReturnType<typeof openPc>>;

/** Both have sent all they have, and both show what the service has. */
async function agree(server: HttpInkRoom, ipad: Ipad, pc: Pc) {
  const { localFileId } = ipad.view.info.binding;
  await ipad.view.renderer.writesSaved(); await pc.session.writesSaved();
  await ipad.client.flush(localFileId, true); await pc.bridge.flush(file, true);
  await expect.poll(() => ipad.document).toEqual(server.document());
  await expect.poll(() => pc.document).toEqual(server.document());
  for (const [bridge, name] of [[ipad.client.bridge, localFileId], [pc.bridge, file]] as const) expect((await bridge.inkState!(name))?.pending).toEqual([]);
  await expect.poll(() => [ipad.view.renderer.status, pc.session.status]).toEqual(["saved", "saved"]);
}

/** An iPad and a PC in the same material, both connected. */
async function both(document?: SigmaDocument) {
  const server = await service(document), side = nativeSide(server, ipadActor, IPAD), root = await folder();
  let launches = 0;
  const place = () => path.join(root, String(launches));
  await fs.mkdir(place());
  const devices = { ipad: await page(side), pc: await openPc(server, place()) };
  closing.push(() => devices.ipad.close(), () => devices.pc.close());
  return Object.assign(devices, {
    server, side,
    agree: () => agree(server, devices.ipad, devices.pc),
    async sent(name: "ipad" | "pc") {
      const { ipad, pc } = devices;
      if (name === "pc") { await pc.session.writesSaved(); await pc.bridge.flush(file, true); }
      else { await ipad.view.renderer.writesSaved(); await ipad.client.flush(ipad.view.info.binding.localFileId, true); }
    },
    /** The app of the iPad is ended at once, and opened again. */
    async ipadAgain() { devices.ipad.dies(); devices.ipad = await page(side); },
    async pcAgain() {
      await devices.pc.close();
      // A process ends here: what the closed one still does must not reach the files of the next.
      const left = place(); launches++;
      await fs.rename(left, place());
      // A PC which lost the connection between a new layer and its ink shows no ink, and takes none, until it is connected (`cachedInk`).
      if (!devices.pc.whole) server.offline.delete(PC);
      devices.pc = await openPc(server, place());
    },
    async connect(name: "ipad" | "pc") {
      if (name === "pc") { server.offline.delete(PC); return; }
      if (!server.offline.has(IPAD)) return;
      await expect.poll(() => devices.ipad.view.renderer.status).toBe("offline");
      await new Promise(resolve => setTimeout(resolve, 20));
      server.offline.delete(IPAD);
      window.dispatchEvent(new Event("online"));
    },
    /** The network is back. What was tried without it has failed before: a socket which ends later is tried again only after seconds. */
    async online() {
      if (server.offline.has(IPAD)) await expect.poll(() => devices.ipad.view.renderer.status).toBe("offline");
      await new Promise(resolve => setTimeout(resolve, 20));
      server.offline.clear();
      window.dispatchEvent(new Event("online"));
    },
  });
}
const text = (document: SigmaDocument, block: string) => JSON.stringify(document.content.find(item => item.id === block));

describe("an iPad and a PC with the same shared material", () => {
  it("both have all that the other writes, erases, adds and removes", async () => {
    const it = await both(), { server, ipad, pc } = it;
    // At the same time, on the same page.
    ipad.write(stroke("ipad1", "s0"), stroke("ipad2", "s1")); pc.write(stroke("pc1", "s0"));
    await it.agree();
    expect(names(server.document())).toEqual(["ipad1", "ipad2", "pc1"]);
    // Each erases what the other wrote, and writes on.
    ipad.erase("pc1"); pc.erase("ipad1");
    ipad.write(stroke("ipad3", "s1")); pc.write(stroke("pc2", "s1"));
    await it.agree();
    expect(names(server.document())).toEqual(["ipad2", "ipad3", "pc2"]);
    ipad.change(appendSheet); pc.change(appendSheet);
    await it.agree();
    const [, , third, fourth] = pages(server.document());
    expect(pages(server.document())).toHaveLength(4);
    ipad.write(stroke("ipad4", fourth)); pc.write(stroke("pc3", third), stroke("pc4", fourth));
    pc.change(document => ({ ...document, content: document.content.map(block => block.id === "a" ? p("a", "PC で直した本文") : block) as SigmaDocument["content"] }));
    await it.agree();
    expect(text(ipad.document, "a")).toContain("PC で直した本文");
    // A page goes with all that is written on it.
    ipad.change(document => removeSheet(document, third)); pc.change(document => removeSheet(document, fourth));
    await it.agree();
    expect(pages(server.document())).toEqual(["s0", "s1"]);
    expect(names(server.document())).toEqual(["ipad2", "ipad3", "pc2"]);
    expect([server.refused, ipad.notices, pc.session.stashCount]).toEqual([[], [], 0]);
  });

  it("what the iPad did without a connection joins what the PC did meanwhile, also after the app was ended at once", async () => {
    const it = await both(), { server } = it;
    it.ipad.change(appendSheet); it.ipad.write(stroke("ipad1", "s0")); it.pc.write(stroke("pc1", "s0"), stroke("pc2", "s1"));
    await it.agree();
    const third = pages(server.document()).at(-1)!;
    server.disconnect(IPAD);
    it.ipad.write(stroke("offline1", "s0")); it.ipad.erase("pc1", "ipad1"); it.ipad.change(appendSheet);
    const added = pages(it.ipad.document).at(-1)!;
    it.ipad.write(stroke("offline2", added)); it.ipad.change(document => removeSheet(document, third));
    it.pc.write(stroke("pc3", "s0")); it.pc.erase("pc2"); it.pc.change(appendSheet);
    await it.sent("pc");
    const theirs = pages(server.document()).at(-1)!;
    expect(names(server.document())).toEqual(["ipad1", "pc1", "pc3"]);
    await it.ipadAgain();
    expect(names(it.ipad.document)).toEqual(["offline1", "offline2", "pc2"]);
    expect(pages(it.ipad.document)).toEqual(["s0", "s1", added]);
    await it.online();
    await it.agree();
    expect(names(server.document())).toEqual(["offline1", "offline2", "pc3"]);
    expect(pages(server.document()).sort()).toEqual(["s0", "s1", added, theirs].sort());
    expect(it.ipad.notices).toEqual([]);
    // Both have it as well when they are opened again without a connection.
    const kept = server.document();
    server.disconnect(IPAD); server.disconnect(PC);
    await it.ipadAgain(); await it.pcAgain();
    expect(it.ipad.document).toEqual(kept); expect(it.pc.document).toEqual(kept);
  });

  it("what the PC did without a connection joins what the iPad did meanwhile", async () => {
    const it = await both(), { server } = it;
    it.ipad.write(stroke("ipad1", "s0"), stroke("ipad2", "s1")); it.pc.write(stroke("pc1", "s0"));
    await it.agree();
    server.disconnect(PC);
    it.pc.write(stroke("offline1", "s0")); it.pc.erase("ipad1", "pc1"); it.pc.change(appendSheet);
    const added = pages(it.pc.document).at(-1)!;
    it.pc.write(stroke("offline2", added));
    it.ipad.write(stroke("ipad3", "s0")); it.ipad.erase("ipad2"); it.ipad.change(appendSheet);
    const theirs = pages(it.ipad.document).at(-1)!;
    it.ipad.write(stroke("ipad4", theirs));
    await it.pcAgain();
    expect(names(it.pc.document)).toEqual(["ipad2", "offline1", "offline2"]);
    await it.online();
    await it.agree();
    expect(names(server.document())).toEqual(["ipad3", "ipad4", "offline1", "offline2"]);
    expect(pages(server.document()).sort()).toEqual(["s0", "s1", added, theirs].sort());
    expect([server.refused, it.ipad.notices, it.pc.session.stashCount]).toEqual([[], [], 0]);
  });

  it("strokes written without a connection on a page which the other removed are offered to their writer, and go to both on a new page", async () => {
    const it = await both(), { server } = it;
    it.ipad.change(appendSheet);
    await it.agree();
    const third = pages(server.document()).at(-1)!;
    server.disconnect(IPAD);
    it.ipad.write(stroke("ipad1", "s1")); it.pc.change(document => removeSheet(document, "s1"));
    await it.sent("pc"); await it.online(); await it.agree();
    expect(names(server.document())).toEqual([]);
    await expect.poll(() => it.ipad.view.renderer.stashCount).toBe(1);
    server.disconnect(PC);
    it.pc.write(stroke("pc1", third)); it.ipad.change(document => removeSheet(document, third));
    await it.sent("ipad"); await it.online(); await it.agree();
    await expect.poll(() => it.pc.session.stashCount).toBe(1);
    expect(pages(server.document())).toEqual(["s0"]);
    await it.ipad.view.renderer.resolveStash(true); await it.pc.session.resolveStash(true);
    await it.agree();
    expect(pages(server.document())).toHaveLength(3);
    expect(allInkStrokes(server.document())).toHaveLength(2);
    expect([it.ipad.view.renderer.stashCount, it.pc.session.stashCount]).toEqual([0, 0]);
  });

  it("each sees the other, with the name, the picture and what is chosen, as long as both are connected", async () => {
    const it = await both(), { server } = it, ipad = it.ipad.view.renderer, { session: pc } = it.pc;
    const others = () => [ipad, pc].map(session => session.roster().map(({ profile }) => profile.displayName ?? profile.email));
    const together = [["山田 花子"], ["a1@example.test"]];
    await expect.poll(others).toEqual(together);
    it.ipad.write(stroke("ipad1", "s0")); await it.agree();
    pc.setOverlayPresence({ selectedShapeIds: ["ipad1"] });
    await expect.poll(() => ipad.remoteOverlayPresence()).toMatchObject([{ actorId: pcActor, displayName: "山田 花子", selectedShapeIds: ["ipad1"],
      avatarSource: `sigma-collaboration-profile://avatar?user=${pcActor}&v=3` }]);
    ipad.setOverlayPresence({ selectedShapeIds: ["ipad1"] });
    await expect.poll(() => pc.remoteOverlayPresence()).toMatchObject([{ actorId: ipadActor, displayName: "a1@example.test", selectedShapeIds: ["ipad1"] }]);
    // Another tab is in front on the iPad: it is not there any more, and knows of nobody.
    it.ipad.behind();
    await expect.poll(others).toEqual([[], []]);
    expect(ipad.remoteOverlayPresence()).toEqual([]);
    it.ipad.inFront();
    await expect.poll(others).toEqual(together);
    server.disconnect(IPAD);
    await expect.poll(others).toEqual([[], []]);
    await it.online();
    await expect.poll(others).toEqual(together);
    // What was chosen before is told over the new connection.
    await expect.poll(() => pc.remoteOverlayPresence()).toMatchObject([{ selectedShapeIds: ["ipad1"] }]);
  });

  it("the iPad moves a material of version 2.0 to 2.1, and the PC goes on in it", async () => {
    const it = await both(material("2.0")), { server } = it;
    it.ipad.write(stroke("ipad1"));
    expect(it.ipad.view.move).toBe("asked");
    expect(server.document().version).toBe("2.0");
    await it.ipad.open.move();
    // The PC says that the material was replaced, and opens it when told to.
    await expect.poll(() => it.pc.session.status).toBe("epoch-error");
    await it.pc.bridge.reload(file);
    await it.agree();
    expect(server.document().version).toBe("2.1");
    expect(names(it.pc.document)).toEqual(["ipad1"]);
    const [first] = pages(server.document());
    it.pc.erase("ipad1"); it.pc.write(stroke("pc1", first)); it.ipad.write(stroke("ipad2", first)); it.ipad.change(appendSheet);
    await it.agree();
    expect(names(server.document())).toEqual(["ipad2", "pc1"]);
  });

  it.each(["ipad", "pc"] as const)("the %s moves a material of version 2.1 to 2.2 for a paper, with all that both have written, and both go on in it", async name => {
    const it = await both(), { server } = it;
    const cornell = (document: SigmaDocument) => setSheetBackground(document, "s1", "cornell");
    it.ipad.write(stroke("ipad1", "s0")); it.pc.write(stroke("pc1", "s1"));
    await it.agree();
    // This one is on its way when the material moves.
    it[name].write(stroke("last", "s1"));
    if (name === "ipad") {
      it.ipad.change(cornell);
      expect(it.ipad.view).toMatchObject({ move: "asked", moveFor: "paper" });
      await it.ipad.open.move();
      await expect.poll(() => it.pc.session.status).toBe("epoch-error");
      await it.pc.bridge.reload(file);
    } else {
      expect(() => it.pc.change(cornell)).toThrow();
      await it.pc.bridge.upgradePaper!(file);
      // The iPad goes on by itself. On the PC the paper is chosen again.
      await expect.poll(() => it.ipad.view.info.binding.epoch).toBe(2);
      await expect.poll(() => it.pc.session.writable).toBe(true);
      it.pc.change(cornell);
    }
    await it.agree();
    const papers = () => notebookSections(server.document()).map(section => section.background);
    expect(server.document().version).toBe("2.2"); expect(papers()).toEqual([undefined, "cornell"]);
    expect(names(server.document())).toEqual(["ipad1", "last", "pc1"]);
    it.pc.erase("ipad1"); it.pc.write(stroke("pc2", "s0")); it.ipad.write(stroke("ipad2", "s1"));
    it.ipad.change(document => setSheetBackground(document, "s0", "staff"));
    await it.agree();
    expect(papers()).toEqual(["staff", "cornell"]);
    expect(names(server.document())).toEqual(["ipad2", "last", "pc1", "pc2"]);
    expect([server.refused, it.ipad.notices, it.side.notes]).toEqual([[], [], []]);
  });

  it("does not take a stroke on another page along with a removed page", async () => {
    const it = await both(), { server } = it;
    it.ipad.write(stroke("ipad1", "s1"));
    await it.agree();
    server.disconnect(PC);
    it.pc.change(document => removeSheet(document, "s1"));
    it.ipad.write(stroke("ipad2", "s0"));
    await it.sent("ipad"); await it.online(); await it.agree();
    expect(pages(server.document())).toEqual(["s0"]);
    expect(names(server.document())).toEqual(["ipad2"]);
    expect([it.ipad.view.renderer.stashCount, it.pc.session.stashCount]).toEqual([0, 0]);
    // Taken back, the page has its stroke again, and the other one is still there.
    it.pc.session.restore("undo");
    await it.agree();
    expect(pages(server.document())).toEqual(["s0", "s1"]);
    expect(allInkStrokes(server.document())).toHaveLength(2);
    expect(names(server.document())).toContain("ipad2");
  });

  it.each(["ipad", "pc"] as const)("the %s keeps what is written on it while the ink of a layer the other placed is on its way", async name => {
    const it = await both(), { server } = it, other = name === "ipad" ? "pc" : "ipad";
    server.withoutInk.add(name === "ipad" ? IPAD : PC);
    it[other].write(stroke("theirs", "s0"));
    await it.sent(other);
    // The body has come, and the ink has not.
    await expect.poll(async () => (name === "ipad" ? it.ipad.view.renderer : it.pc.session).shared.project()).toEqual(server.remote.body.project());
    it[name].write(stroke("mine1", "s0"));
    it[name].change(document => ({ ...document, content: document.content.map(block => block.id === "a" ? p("a", "書き足した本文") : block) as SigmaDocument["content"] }));
    expect(await (name === "ipad" ? it.ipad.view.renderer : it.pc.session).writesSaved()).toBe(true);
    it[name].write(stroke("mine2", "s1"));
    expect(names(it[name].document)).toEqual(["mine1", "mine2"]);
    expect(text(it[name].document, "a")).toContain("書き足した本文");
    // The app of the iPad is ended at once.
    if (name === "ipad") await it.ipadAgain(); else expect(await it.pc.session.writesSaved()).toBe(true);
    expect(names(it[name].document)).toEqual(["mine1", "mine2"]);
    server.withoutInk.clear();
    await it.agree();
    expect(names(server.document())).toEqual(["mine1", "mine2", "theirs"]);
    expect(text(server.document(), "a")).toContain("書き足した本文");
  });

  // SIGMA_INK_SEEDS=200 looks further. Every fourth one takes steps back as well.
  it.each(Array.from({ length: Number(process.env.SIGMA_INK_SEEDS ?? 4) }, (_, seed) => seed + 1))("both and the service end with the same material whatever two people do in whatever order (%i)", async start => {
    let seed = start * 7919;
    const random = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    const pick = <T,>(from: readonly T[]) => from[Math.floor(random() * from.length)]!;
    const it = await both(), { server } = it, stepsBack = start % 4 === 0;
    const sheets = new Set(pages(server.document())), written = new Map<string, string>(), log: string[] = [];
    const erased = new Set<string>(), removed = new Set<string>(), seenOnRemoved = new Set<string>();
    const write = (name: "ipad" | "pc") => {
      const line = `${name}${written.size}`, sheet = pick(pages(it[name].document));
      log.push(`${name} write ${line} on ${sheet}`);
      it[name].write(stroke(line, sheet)); written.set(line, sheet);
    };
    const edit = (name: "ipad" | "pc", choice: number) => {
      const device = it[name], lines = allInkStrokes(device.document), now = pages(device.document);
      if (choice < 0.55) write(name);
      else if (choice < 0.75 && lines.length) { const { id: line } = pick(lines); log.push(`${name} erase ${line}`); device.erase(line); erased.add(line); }
      else if (choice < 0.88) device.change(document => {
        const next = appendSheet(document), added = pages(next).at(-1)!;
        log.push(`${name} add ${added}`); sheets.add(added);
        return next;
      });
      else if (now.length > 1) {
        const sheet = pick(now);
        log.push(`${name} remove ${sheet}`); removed.add(sheet);
        for (const { id: line, pin } of lines) if (pin.type === "sheet" && pin.sectionId === sheet) seenOnRemoved.add(line);
        device.change(document => removeSheet(document, sheet));
      }
    };
    for (let step = 0; step < 60; step++) {
      const name = pick(["ipad", "pc"] as const), index = name === "ipad" ? IPAD : PC, choice = random();
      if (choice < 0.7) edit(name, random());
      else if (choice < 0.75 && stepsBack) { const way = pick(["undo", "undo", "redo"] as const); log.push(`${name} ${way}`); (name === "ipad" ? it.ipad.view.renderer : it.pc.session).restore(way); }
      else if (choice < 0.82) {
        if (server.offline.has(index)) await it.connect(name); else server.disconnect(index);
        log.push(`${name} ${server.offline.has(index) ? "offline" : "online"}`);
      } else if (choice < 0.87) {
        // The iPad's app is ended right after a stroke.
        if (name === "ipad") { await it.ipad.view.renderer.writesSaved(); write(name); await it.ipadAgain(); }
        else await it.pcAgain();
        log.push(`${name} again`);
      } else if (choice < 0.95 || server.offline.size) await new Promise(resolve => setTimeout(resolve, random() * 30));
      else { await it.agree(); log.push("agree"); }
    }
    await it.connect("ipad"); await it.connect("pc");
    await it.agree();
    // Strokes that crossed the removal of their page are with the one who wrote them after a while.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 5000 });
    await it.agree(); await it.agree();
    if (stepsBack) return;
    const end = server.document(), left = names(end);
    const aside = (await Promise.all([it.ipad.client.bridge.inkState!(it.ipad.view.info.binding.localFileId), it.pc.bridge.inkState!(file)])).flatMap(state => (state!.stash as InkStroke[]).map(line => line.id));
    // When the two removed all pages between them, an empty one is there, until one of them adds a page.
    const standsIn = (sheet: string) => sheet.startsWith(derivedSectionId("empty", end.docId));
    expect(pages(end).filter(sheet => !standsIn(sheet)).sort(), log.join("\n")).toEqual([...sheets].filter(sheet => !removed.has(sheet)).sort());
    for (const [line, sheet] of written) {
      // Of what is on a page which someone removed, only what they saw goes with it.
      const known = left.includes(line) || aside.includes(line) || (removed.has(sheet) && seenOnRemoved.has(line));
      expect([line, erased.has(line) ? left.includes(line) : removed.has(sheet) || standsIn(sheet) ? known : left.includes(line)], log.join("\n")).toEqual([line, !erased.has(line)]);
    }
  });
});
