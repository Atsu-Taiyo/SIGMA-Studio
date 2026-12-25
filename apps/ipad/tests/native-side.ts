import type { SigmaDocument } from "../../desktop/src/features/document";
import type { InkRoom, RoomSocketEnd } from "../../desktop/tests/helpers/ink-room";
import type { ShareService } from "../../desktop/tests/helpers/share-service";

/**
 * What the app does for its page (`SharedBridge.swift`), over the shared service of the desktop app's tests: files per account and
 * material, requests with the sign-in of the account, and a socket whose frames come as events. It outlives the page.
 */
export class NativeSide<Service extends InkRoom | ShareService = InkRoom> {
  readonly files = new Map<string, string>();
  readonly notes: { name: string; note: SigmaDocument }[] = [];
  readonly called: string[] = [];
  private readonly held = new Set<string>();
  private readonly sockets = new Map<string, { close(): void; send(data: string): void }>();
  /** Strokes of a material which the app holds, as `InkJournal.swift` does. */
  readonly strokes = new Map<string, string>();
  /** What the app cannot do for now, by the method: a disk without room fails to write. */
  readonly fails = new Set<string>();
  private readonly waits = new Map<string, Promise<unknown>>();
  /** `room`: one material, or a service with many. `emit`: an event for the page. */
  constructor(readonly room: Service, private readonly emit: (name: string, detail: object) => void, readonly actor: string, private readonly index = 0) {}
  /** What the page sends to the app without an answer (`sendToTablet`). */
  hear(message: { action: string; operation?: string; session?: string; id?: string; json?: string; ids?: string[] }) {
    if (message.action !== "ink" || !message.session?.startsWith(`shared:${this.actor}/`)) return;
    if (message.operation === "add") this.strokes.set(message.id!, message.json!);
    if (message.operation === "drop") message.ids!.forEach(name => this.strokes.delete(name));
  }
  /** From here on the method waits for its answer, until what comes back is called: then the app does it, or fails with the error. */
  hold(method: string) {
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    promise.catch(() => {});
    this.waits.set(method, promise);
    return (error?: Error) => { this.waits.delete(method); if (error) reject(error); else resolve(); };
  }
  answer(method: string, message: Record<string, unknown>): unknown {
    this.called.push(method);
    if (this.fails.has(method)) throw new Error("JOURNAL_UNAVAILABLE");
    const waits = this.waits.get(method);
    return waits ? waits.then(() => this.does(method, message)) : this.does(method, message);
  }
  private does(method: string, message: Record<string, unknown>): unknown {
    const { files } = this, material = `${message.actorId}/${message.id}`, folder = `ink/${material}/${message.epoch}/`;
    switch (method) {
      case "request": {
        if (this.room.offline.has(this.index)) throw new Error("NETWORK_UNAVAILABLE");
        const answer = this.room.answer(this.index, message.route as string, message.body ? JSON.parse(message.body as string) as Record<string, unknown> : undefined);
        if (!answer) throw new Error("NETWORK_UNAVAILABLE");
        return { status: answer.status, type: "application/json", body: JSON.stringify(answer.body) };
      }
      case "asset": {
        const [, , material, , name] = (message.route as string).split("/"), { assets } = this.room.room(material);
        if (message.data) { assets.set(name, `data:${message.type};base64,${message.data}`); return { status: 200, body: "{}" }; }
        const source = assets.get(name);
        return source ? { status: 200, type: source.slice(5, source.indexOf(";")), data: source.slice(source.indexOf(",") + 1) } : { status: 404, body: "{}" };
      }
      case "socketOpen": return this.openSocket(this.room.room(message.sharedDocumentId as string));
      case "socketSend": this.sockets.get(message.id as string)?.send(message.data as string); return null;
      case "socketPing": return null;
      case "socketClose": this.sockets.get(message.id as string)?.close(); return null;
      case "journalGet": case "draftGet": return files.get(`${method.slice(0, -3)}/${material}`) ?? null;
      case "journalPut": case "draftPut": files.set(`${method.slice(0, -3)}/${material}`, message.json as string); return null;
      case "journalAcquire": if (this.held.has(material)) throw new Error("DOCUMENT_ALREADY_OPEN"); this.held.add(material); return null;
      case "journalRelease": this.held.delete(material); return null;
      case "inkNames": return [...files.keys()].filter(name => name.startsWith(folder)).map(name => name.slice(folder.length));
      case "inkRead": return files.get(folder + message.name) ?? null;
      case "inkWrite": files.set(folder + message.name, message.text as string); return null;
      case "inkRemove": files.delete(folder + message.name); return null;
      case "shelfNames": return [...files.keys()].filter(name => name.startsWith("shelf/")).map(name => name.slice(6));
      case "shelfRead": return files.get("shelf/" + message.name) ?? null;
      case "shelfWrite": files.set("shelf/" + message.name, message.text as string); return null;
      case "shelfRemove": files.delete("shelf/" + message.name); return null;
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
  private openSocket(room: InkRoom) {
    const socket = crypto.randomUUID(), tell = (event: string, rest: object = {}) =>
      setTimeout(() => this.emit("sigma-shared-socket", { id: socket, event, ...rest }));
    let state = 1;
    const over = () => { state = 3; this.sockets.delete(socket); room.leave(end); };
    const end: RoomSocketEnd = { get readyState() { return state; }, send: data => { tell("message", { data }); }, end: code => { over(); tell("close", { code }); } };
    if (this.room.offline.has(this.index)) { tell("close", { code: 1006 }); return socket; }
    this.sockets.set(socket, { close: over, send: data => room.hear(end, data) });
    tell("open");
    room.join(end, this.index);
    return socket;
  }
  /** The only draft there is. */
  get draft() { const [, text] = [...this.files].find(([name]) => name.startsWith(`draft/${this.actor}/`)) ?? []; return text ? JSON.parse(text) as SigmaDocument : undefined; }
  /** The app was ended: its page is gone, and what it wrote stays. */
  restart() { this.held.clear(); for (const socket of [...this.sockets.values()]) socket.close(); }
}
