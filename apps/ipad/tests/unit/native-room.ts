import { closeJournal, journalFor, receiveKept } from "@/components/editor/notebook/ink-journal";
import { BrowserSharedClient } from "@/features/collaboration/browser/client";
import type { SigmaDocument } from "@/features/document";
import type { InkLine } from "@/features/drawing";
import { createBlankDocument } from "@/lib/blank-document";
import { createInkLine, inkShapes, withInkShapes } from "@/lib/notebook-ink";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import type { InkRoom, RoomSocketEnd } from "../../../desktop/tests/helpers/ink-room";
import { ownNote } from "../../shared/draft";
import { SharedMaterial, type Notice } from "../../shared/material";
import { nativeLinks, nativeRequest, nativeStore } from "../../shared/native";

export const id = "00000000-0000-4000-8000-000000000021";
export const ipadActor = "00000000-0000-4000-8000-0000000000a1", pcActor = "00000000-0000-4000-8000-0000000000b2";
export const S = (section: string, background?: string) => ({ type: "pageSection", id: section, ...(background ? { background } : {}) });
export const p = (block: string, text = block) => ({ type: "paragraph", id: block, children: [{ type: "text", text }] });
export const material = (version: "2.0" | "2.1", content: object[] = version === "2.1" ? [S("s0"), p("a"), S("s1"), p("b")] : [p("a"), p("b")]) =>
  parseSigmaDocument({ ...createBlankDocument("講義"), docId: "doc_shared_ink", version, content });

/**
 * What the app does for its page (`SharedBridge.swift`), over the shared service of the desktop app's tests: files per account and
 * material, requests with the sign-in of the account, and a socket whose frames come as events. It outlives the page.
 */
export class NativeSide {
  readonly files = new Map<string, string>();
  readonly notes: { name: string; note: SigmaDocument }[] = [];
  readonly called: string[] = [];
  private readonly held = new Set<string>();
  private readonly sockets = new Map<string, () => void>();
  /** Strokes of a material which the app holds, as `InkJournal.swift` does. */
  readonly strokes = new Map<string, string>();
  constructor(readonly room: InkRoom, private readonly index = 0, readonly actor = ipadActor) {
    const handlers = ((window as unknown as { webkit?: { messageHandlers: Record<string, unknown> } }).webkit ??= { messageHandlers: {} }).messageHandlers;
    handlers.notebook = { postMessage: (message: { action: string; operation: string; session: string; id: string; json: string; ids: string[] }) => {
      if (message.action !== "ink" || message.session !== `shared:${this.actor}/${id}`) return;
      if (message.operation === "add") this.strokes.set(message.id, message.json);
      if (message.operation === "drop") message.ids.forEach(name => this.strokes.delete(name));
    } };
  }
  readonly channel = { postMessage: async (message: Record<string, unknown>): Promise<unknown> => {
    // Nothing comes back in the turn it was asked in.
    await Promise.resolve();
    return this.answer(message.method as string, message);
  } };
  private answer(method: string, message: Record<string, unknown>): unknown {
    const { files } = this, material = `${message.actorId}/${message.id}`, folder = `ink/${material}/${message.epoch}/`;
    this.called.push(method);
    switch (method) {
      case "request": {
        if (this.room.offline.has(this.index)) throw new Error("NETWORK_UNAVAILABLE");
        const answer = this.room.answer(this.index, message.route as string, message.body ? JSON.parse(message.body as string) as Record<string, unknown> : undefined);
        if (!answer) throw new Error("NETWORK_UNAVAILABLE");
        return { status: answer.status, type: "application/json", body: JSON.stringify(answer.body) };
      }
      case "asset": {
        const name = (message.route as string).split("/").at(-1)!;
        if (message.data) { this.room.assets.set(name, `data:${message.type};base64,${message.data}`); return { status: 200, body: "{}" }; }
        const source = this.room.assets.get(name);
        return source ? { status: 200, type: source.slice(5, source.indexOf(";")), data: source.slice(source.indexOf(",") + 1) } : { status: 404, body: "{}" };
      }
      case "socketOpen": return this.openSocket();
      case "socketSend": return null;
      case "socketClose": this.sockets.get(message.id as string)?.(); return null;
      case "journalGet": case "draftGet": return files.get(`${method.slice(0, -3)}/${material}`) ?? null;
      case "journalPut": case "draftPut": files.set(`${method.slice(0, -3)}/${material}`, message.json as string); return null;
      case "journalAcquire": if (this.held.has(material)) throw new Error("DOCUMENT_ALREADY_OPEN"); this.held.add(material); return null;
      case "journalRelease": this.held.delete(material); return null;
      case "inkNames": return [...files.keys()].filter(name => name.startsWith(folder)).map(name => name.slice(folder.length));
      case "inkRead": return files.get(folder + message.name) ?? null;
      case "inkWrite": files.set(folder + message.name, message.text as string); return null;
      case "inkRemove": files.delete(folder + message.name); return null;
      case "strokes": return [...this.strokes.values()];
      case "draftTake": { const json = files.get("draft/" + material); return json ? { json, strokes: [] } : null; }
      case "draftDrop": files.delete("draft/" + material); return null;
      case "draftKeep":
        this.notes.push({ name: message.name as string, note: JSON.parse(files.get("draft/" + material)!) as SigmaDocument });
        files.delete("draft/" + material);
        return message.name;
      case "noteKeep": this.notes.push({ name: message.name as string, note: JSON.parse(message.json as string) as SigmaDocument }); return message.name;
    }
    throw new Error("INVALID_REQUEST");
  }
  private openSocket() {
    const socket = crypto.randomUUID(), tell = (event: string, rest: object = {}) =>
      setTimeout(() => window.dispatchEvent(new CustomEvent("sigma-shared-socket", { detail: { id: socket, event, ...rest } })));
    let state = 1;
    const over = () => { state = 3; this.room.sockets.delete(end); this.sockets.delete(socket); };
    const end: RoomSocketEnd = { get readyState() { return state; }, send: data => { tell("message", { data }); }, end: code => { over(); tell("close", { code }); } };
    if (this.room.offline.has(this.index)) { tell("close", { code: 1006 }); return socket; }
    this.room.sockets.set(end, this.index); this.sockets.set(socket, over);
    tell("open");
    return socket;
  }
  get draft() { const text = this.files.get(`draft/${this.actor}/${id}`); return text ? JSON.parse(text) as SigmaDocument : undefined; }
  /** The app was ended: its page is gone, and what it wrote stays. */
  restart() { this.held.clear(); for (const close of [...this.sockets.values()]) close(); }
}

export const stroke = (name: string, section?: string): InkLine => {
  const line = createInkLine(Array.from({ length: 8 }, (_, k) => ({ x: 40 + k * 4, y: 60 + k * 2, pressure: 0.5, time: k * 8 })), "pen", "#222222", 2);
  return { ...line, id: name, props: { ...line.props, ink: { ...line.props.ink, ...(section ? { pin: { type: "sheet", sectionId: section, leaf: 0, dx: 0, dy: 40 } } : {}) } } };
};

/** One launch of the page: the account's client and one open material, with a pencil in place of the tools. */
export async function page(side: NativeSide) {
  const notices: Notice[] = [], { channel, actor } = side;
  const client = new BrowserSharedClient({ actorId: actor }, { ...nativeStore(channel),
    keepCopy: async document => { await channel.postMessage({ method: "noteKeep", actorId: actor, name: document.metadata.title, json: JSON.stringify(ownNote(document, document.metadata.title)) }); },
  }, nativeRequest(actor, channel), nativeLinks(actor, channel));
  const open = await SharedMaterial.open(client, id, "講義", {
    native: async <T>(method: string, params: Record<string, unknown>) => await channel.postMessage({ method, ...params }) as T, notice: notice => { notices.push(notice); },
  });
  const journal = journalFor(open.strokes);
  const change = (edit: (document: SigmaDocument) => SigmaDocument) => {
    const { session } = open.view;
    if (!session.writable) return false;
    const before = session.project();
    try { session.change(before, edit(before)); return true; } catch { return false; }
  };
  /** What the tools do with strokes which the hand has written (`NotebookTools.takeIn`). */
  const take = (strokes: InkLine[]) => {
    const taken: string[] = [];
    for (const line of strokes) {
      if (inkShapes(open.view.session.project()).some(shape => shape.id === line.id)) { taken.push(line.id); continue; }
      if (change(document => withInkShapes(document, [...inkShapes(document), line]))) taken.push(line.id); else journal.refused(line);
    }
    journal.taken(taken);
  };
  let tools = receiveKept(open.strokes, take, () => {});
  let leave = open.front();
  return {
    client, open, notices, change, take,
    get view() { return open.view; },
    get document() { return open.view.session.project(); },
    write: (...lines: InkLine[]) => { lines.forEach(line => journal.stroke(line)); take(lines); },
    erase: (...names: string[]) => change(document => withInkShapes(document, inkShapes(document).filter(shape => !names.includes(shape.id)))),
    behind: () => { tools(); leave(); }, inFront: () => { tools = receiveKept(open.strokes, take, () => {}); leave = open.front(); },
    /** The app is ended at once. */
    dies() {
      (client as unknown as { closed: boolean }).closed = true;
      open.view.renderer.destroy();
      tools(); closeJournal(open.strokes);
      side.restart();
    },
    async close() { tools(); leave(); await open.close(true); await client.close(); },
  };
}
