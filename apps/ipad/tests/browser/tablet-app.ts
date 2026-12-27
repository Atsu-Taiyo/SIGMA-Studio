import { expect, type Page } from "@playwright/test";
import { createHash } from "node:crypto";
import { createContext, runInContext } from "node:vm";
import type { ShareService } from "../../../desktop/tests/helpers/share-service";
import type { SigmaDocument } from "../../../desktop/src/features/document";
import type { Handwriting } from "../../handwriting";
import { NativeSide } from "../native-side";
import { readInk } from "./written";

interface Tab { id: string; name: string; session?: string; shared?: string; actor?: string }
type Message = Record<string, string> & { action: string; operation?: string; ids?: string[] };
/** What was seen when a sheet was printed: the words on it, and those beside it or under it. */
interface Sheet { sheets: "reference" | "artwork"; width: number; height: number; scale: number; words: string[]; others: string[] }
/** What the page asks the converter of the app for (`Import.swift`): a file of the person, the begin of an import, and a note which came of it. */
interface Conversion { pick?: string[]; begin?: string; path?: string[]; json?: string }
/** A picture of the paper which the page had taken for something it does itself (`purpose`): the figures which were wholly in it, and what of the screen lay over it. */
interface Pictured { id: string; purpose: string; figures: string[]; over: string[] }
/** A TeX project of the page (`TexProject.swift`): its paper, its sheets, and what was saved of it. */
export interface TexProject { width: number; height: number; sheets: Sheet[]; name?: string; sources?: Record<string, string>; ended?: boolean }
/** The script with which the app reads the words of a note, without a page (`NoteTexts.swift`). */
const reader = createContext({}) as { noteText?(json: string): string; noteInk?(json: string): string };
type Host = Window & { nativeSide(message: object): Promise<{ value?: unknown; refused?: string }>; notebookSide(message: object): Promise<void>; convertSide(message: object): Promise<unknown>; sent: Message[] };
export interface Account { actorId: string; email: string; displayName: string }

/**
 * The app of an iPad around its page: notes in one folder, their tabs and the shared service, as `Workspace.swift`, `Tabs.swift`,
 * `Document.swift` and `NoteSharing.swift` have them. It outlives the page (`launch`).
 */
export class TabletApp {
  /** The files of the folder, by name. */
  readonly notes = new Map<string, string>();
  readonly trash: string[] = [];
  readonly clipboard: string[] = [];
  /** Pictures which the person signed in has chosen, as they were sent. */
  readonly pictures: { type: string; data: string }[] = [];
  readonly tex: TexProject[] = [];
  /** The PDFs which were made of a note, by their names. */
  readonly pdfs: string[] = [];
  /** Whether the person chooses a place for a PDF or a TeX project, or calls it off there. */
  placed = true;
  /** The file which the person picks when the page asks for one. Without it nothing is picked. */
  picked?: { name: string; content: Uint8Array | string };
  /** What the page said of the file it read last (`take`). */
  report?: string;
  /** The notes which were made of that file. */
  private made: string[] = [];
  /** Strokes which wait for the file of an open note. */
  private readonly waiting = new Map<string, Map<string, string>>();
  /** What the page asked SIGMA AI, and which of it was stopped (`SigmaAIRelay.swift`). The test answers with `sigma-ai`. */
  readonly asked: { request: string; actorId: string; system: string; turns: { role: string; text: string }[]; selection?: string; writing?: string }[] = [];
  readonly stopped: string[] = [];
  readonly pictured: Pictured[] = [];
  /** The notes whose words the page asked for. */
  readonly read: string[] = [];
  /** The notes of which the app has not read the handwriting yet (`NoteInk.swift`). */
  readonly unread = new Set<string>();
  private handles = new Map<string, string>();
  private listings = 0;
  tabs: Tab[] = [];
  front = "";
  /** Runs before a method is answered. It can keep the answer back, or fail it. */
  before: (method: string, message: Record<string, unknown>) => unknown = () => {};
  readonly side: NativeSide<ShareService>;

  constructor(private readonly page: Page, readonly service: ShareService, public user: Account | null, private readonly signsInAs = user) {
    this.side = new NativeSide(service, (name, detail) => { void this.emit(name, detail).catch(() => {}); }, (user ?? signsInAs)!.actorId);
  }
  put(note: SigmaDocument) { this.notes.set(note.metadata.title, JSON.stringify(note)); }
  note(name: string) { const text = this.notes.get(name); return text ? JSON.parse(text) as SigmaDocument : undefined; }
  emit(name: string, detail: unknown) {
    return this.page.evaluate(([name, detail]) => { window.dispatchEvent(new CustomEvent(name as string, { detail })); }, [name, detail] as const);
  }

  /** The hand rests, and the app has read what is written in a note. */
  readHandwriting(name: string) {
    this.unread.delete(name);
    return this.emit("sigma-handwriting", { bodies: ["body_" + name], left: this.unread.size });
  }

  /** The account for the page, with the name and the picture which the service has (`People.swift`). */
  private get account() {
    const { displayName, providerDisplayName, avatarVersion, providerAvatarUrl } = this.service.people.get(this.user?.actorId ?? "") ?? {}, name = displayName ?? providerDisplayName;
    const user = this.user && { ...this.user, ...(name ? { displayName: name } : {}), ...(avatarVersion ? { avatarVersion } : providerAvatarUrl ? { avatarUrl: providerAvatarUrl } : {}) };
    return { configured: true, ai: true, user };
  }
  tellAccount() { return this.emit("sigma-account", this.account); }

  async start() {
    await this.page.exposeFunction("notebookSide", (message: Message) => this.hear(message));
    await this.page.exposeFunction("nativeSide", async (message: Record<string, unknown>) => {
      try { await this.before(message.method as string, message); return { value: await this.answer(message.method as string, message) ?? null }; }
      catch (error) { return { refused: (error as Error).message }; }
    });
    await this.page.exposeFunction("convertSide", (message: Conversion) => this.convert(message));
    await this.page.addInitScript(() => {
      const host = window as unknown as Host;
      host.sent = [];
      Object.assign(window, { webkit: { messageHandlers: {
        notebook: { postMessage: (message: Message) => { host.sent.push(message); void host.notebookSide(message); } },
        convert: { postMessage: (message: object) => host.convertSide(message) },
        sigmaShared: { postMessage: async (message: object) => {
          const { value, refused } = await host.nativeSide(message);
          if (refused) throw new Error(refused);
          return value;
        } },
      } } });
    });
    await this.launch();
  }
  /** The app starts, with its library in front. */
  async launch() {
    this.side.restart();
    this.tabs = []; this.front = "";
    await this.page.goto("/");
    await this.page.waitForFunction(() => (window as unknown as Host).sent.some(message => message.action === "ready"));
    await this.list();
  }

  list() {
    this.handles = new Map([...this.notes.keys()].map((name, i) => [`h${this.listings}_${i}`, name]));
    this.listings++;
    // Every handle holds for its own listing, also the one of the folder.
    const root = "root" + this.listings;
    return this.emit("sigma-workspace", { local: true, chosen: "", cloud: false, root, path: [{ id: root, name: "このiPad内" }],
      items: [...this.handles].map(([id, name]) => ({ id, name, body: "body_" + name, folder: false, modified: 1,
        open: this.tabs.some(tab => tab.name === name), active: this.tabs.some(tab => tab.name === name && tab.session === this.front) })) });
  }
  /** Nothing is ever written over: a second note of the same name gets a number. */
  private write(wanted: string, json: string) {
    let name = wanted;
    for (let i = 2; this.notes.has(name); i++) name = `${wanted} ${i}`;
    this.notes.set(name, json);
    return name;
  }
  private convert({ pick, begin, path, json }: Conversion) {
    if (pick) {
      const { name, content } = this.picked ?? {};
      return name && pick.includes(name.split(".").at(-1)!.toLowerCase()) ? { name, base64: Buffer.from(content!).toString("base64") } : null;
    }
    if (begin) { this.made = []; this.report = undefined; } else this.made.push(this.write(path!.at(-1)!.replace(/\.[^.]+$/, ""), json!));
    return true;
  }
  /** A file of another kind comes from another app. The page reads it, and what it makes of it opens (`Import.swift`). */
  async take(name: string, content: Uint8Array | string) {
    this.convert({ begin: name });
    await this.emit("sigma-loading", true);
    await this.emit("sigma-import", { name, base64: Buffer.from(content).toString("base64") });
    await expect.poll(() => this.report).toBeDefined();
  }
  private publish() {
    return this.emit("sigma-tabs", { tabs: this.tabs, front: this.front, live: this.tabs.flatMap(({ session }) => session ?? []) });
  }
  async open(name: string) {
    const known = this.tabs.find(tab => !tab.shared && tab.name === name);
    if (known) { this.front = known.session!; await this.emit("sigma-return", true); return this.publish(); }
    const session = crypto.randomUUID();
    this.tabs.push({ id: "tab_" + session, name, session });
    this.front = session;
    await this.emit("sigma-loading", true);
    await this.emit("sigma-open", { json: this.notes.get(name), session, name, ink: [], keep: this.tabs.at(-2)?.session });
    await this.publish();
  }
  private async hear(message: Message) {
    const { action, operation, id, session } = message;
    if (action === "ink" && session.startsWith("shared:")) this.side.hear(message);
    else if (action === "ink") {
      const strokes = this.waiting.get(session) ?? new Map<string, string>();
      if (operation === "add") strokes.set(id, message.json);
      if (operation === "drop") message.ids!.forEach(stroke => strokes.delete(stroke));
      this.waiting.set(session, strokes);
    }
    if (action === "save") { const name = this.tabs.find(tab => tab.session === session)?.name; if (name && this.notes.has(name)) this.notes.set(name, message.json); }
    if (action === "workspace" && operation === "enter") await this.open(this.handles.get(id)!);
    if (action === "workspace" && operation === "create") await this.open(this.write(message.name, message.json));
    if (action === "imported") { this.report = message.report; await (this.made.length ? this.open(this.made[0]) : this.emit("sigma-loading", false)); }
    if (action === "workspace" && (!operation || operation === "default" || operation === "local")) await this.list();
    if (action === "reference" && operation === "note") {
      const found = [...this.notes].find(([, json]) => (JSON.parse(json) as SigmaDocument).docId === id);
      if (found) await this.open(found[0]);
    }
    if (action === "question" && message.purpose) await this.picture(message.purpose, message.rect as unknown as DOMRect);
    if (action === "tabs") await this.tab(message);
  }
  /** The app takes a picture of what is on the screen there, and tells the page of it (`NotebookController.ask`). */
  private async picture(purpose: string, rect: DOMRect) {
    const seen = await this.page.evaluate(({ x, y, width, height }) => {
      const right = Math.min(x + width, innerWidth), bottom = Math.min(y + height, innerHeight), left = Math.max(x, 0), top = Math.max(y, 0);
      const boxes = (selector: string) => Array.from(document.querySelectorAll<HTMLElement>(selector)).filter(el => el.checkVisibility({ visibilityProperty: true })).map(el => ({ el, box: el.getBoundingClientRect() }));
      return {
        figures: boxes(".tablet-editor:not([hidden]) .page-canvas [data-overlay-shape-id]:not([data-ink-brush])").flatMap(({ el, box }) => box.left >= left - 1 && box.top >= top - 1 && box.right <= right + 1 && box.bottom <= bottom + 1 ? el.dataset.overlayShapeId! : []),
        over: boxes(".tablet-ask, .notebook-islands > *, .notebook-actions, [data-notebook-control], .notebook-grade-mark, .notebook-wrong-row").flatMap(({ el, box }) => box.width && box.left < right && box.right > left && box.top < bottom && box.bottom > top ? el.className : []),
      };
    }, rect);
    const id = `picture-${this.pictured.length + 1}`;
    this.pictured.push({ id, purpose, ...seen });
    await this.emit("sigma-picture-taken", null);
    await this.emit("sigma-question", { id, purpose });
  }
  private async tab({ operation, id, shared, actor, name }: Message) {
    if (operation === "shared") {
      const session = "shared:" + shared;
      if (!this.tabs.some(tab => tab.session === session)) this.tabs.push({ id: "tab_" + shared, name, session, shared, actor });
      this.front = session;
    }
    if (operation === "switch") this.front = this.tabs.find(tab => tab.id === id)!.session!;
    if (operation === "close" || operation === "ended") {
      const at = this.tabs.findIndex(tab => tab.id === id), wasFront = this.tabs[at]?.session === this.front;
      if (at < 0) return;
      this.tabs.splice(at, 1);
      if (wasFront) this.front = this.tabs.at(-1)?.session ?? "";
      if (wasFront && !this.front && operation === "close") await this.list();
    }
    await this.publish();
  }

  /** The file, with the strokes which wait for it (`NotebookController.contents`). */
  private async contents(name: string) {
    const tab = this.tabs.find(tab => !tab.shared && tab.name === name);
    if (tab) await this.emit("sigma-flush", true);
    return { json: this.notes.get(name)!, strokes: [...this.waiting.get(tab?.session ?? "")?.values() ?? []] };
  }
  private async print(sheet: Record<string, unknown>) {
    const seen = await this.page.evaluate(() => {
      const table = document.querySelector("#sigma-output-page"), walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT), words: string[] = [], others: string[] = [];
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const value = node.textContent!.trim(), owner = node.parentElement!;
        if (value && owner.checkVisibility({ opacityProperty: true, visibilityProperty: true })) (table?.contains(owner) ? words : others).push(value);
      }
      return { words, others };
    });
    this.tex.at(-1)!.sheets.push({ ...sheet, ...seen } as Sheet);
  }
  private async answer(method: string, message: Record<string, unknown>): Promise<unknown> {
    switch (method) {
      case "pdf": this.pdfs.push(message.name as string); return this.placed;
      case "texBegin": this.tex.push({ width: message.width as number, height: message.height as number, sheets: [] }); return null;
      case "texSheet": await this.print(message); return null;
      case "texSave": Object.assign(this.tex.at(-1)!, { name: message.name, sources: message.sources }); return this.placed;
      case "texEnd": this.tex.at(-1)!.ended = true; return null;
      case "md5": return createHash("md5").update(message.text as string).digest("hex").toUpperCase();
      case "account": return this.account;
      case "signIn": this.user = this.signsInAs; await this.tellAccount(); return this.account;
      case "signOut": this.user = null; await this.tellAccount(); return this.account;
      // The app takes the service's answer, and tells the page of the new name or picture.
      case "asset": if (message.route !== "/profile/avatar") break;
        this.pictures.push({ type: message.type as string, data: message.data as string });
        setTimeout(() => { void this.tellAccount(); });
        return { status: 200, type: "application/json", body: JSON.stringify(this.service.avatar(0).body) };
      case "request": if (String(message.route).startsWith("/profile") && message.httpMethod !== "GET") setTimeout(() => { void this.tellAccount(); }); break;
      case "sharedVisit": case "sharedPreviews": case "libraryIndex": case "libraryCover": case "libraryCoverStop": return null;
      // Nothing is kept from earlier.
      case "libraryTexts": return [];
      case "libraryText": {
        const name = this.handles.get(message.id as string), json = name && this.notes.get(name);
        if (!json) return null;
        this.read.push(name);
        if (!reader.noteText) runInContext(await (await this.page.request.get("/note-text.js")).text(), reader);
        const writing = this.unread.has(name) ? [] : JSON.parse(reader.noteInk!(json)) as Handwriting[], ink = readInk(writing);
        return reader.noteText!(json) + writing.map(({ page }, i) => `\n${page ?? ""}\t${ink[i].text}`).join("");
      }
      case "libraryInk": return message.search ? this.unread.size : 0;
      case "handwriting": {
        const name = this.tabs.find(tab => tab.session === message.session)?.name, known = !!name && !this.unread.has(name);
        return (JSON.parse(message.writing as string) as Handwriting[]).map(sheet => known || message.waits ? readInk([sheet])[0] : null);
      }
      case "journalList": return [...this.side.files.keys()].flatMap(name => /^journal\/[^/]+\/([0-9a-f-]{36})$/.exec(name)?.[1] ?? []);
      case "copy": this.clipboard.push(message.text as string); return null;
      case "aiAsk": this.asked.push(message as unknown as TabletApp["asked"][number]); return null;
      case "aiStop": this.stopped.push(message.request as string); return null;
      case "noteRead": {
        const name = message.session ? this.tabs.find(tab => tab.session === message.session)?.name : this.handles.get(message.id as string);
        if (!name || !this.notes.has(name)) throw new Error("NOT_FOUND");
        const { json, strokes } = await this.contents(name);
        return { json, strokes, name, mark: JSON.stringify({ name, json, strokes }) };
      }
      case "noteShared": {
        const { name, ...was } = JSON.parse(message.mark as string) as { name: string; json: string; strokes: string[] };
        if (!this.notes.has(name)) return true;
        const { json, strokes } = await this.contents(name);
        if (json !== was.json || strokes.some(stroke => !was.strokes.includes(stroke))) return false;
        this.notes.delete(name); this.trash.push(name);
        const tab = this.tabs.find(tab => !tab.shared && tab.name === name);
        if (tab) {
          this.tabs = this.tabs.filter(other => other !== tab);
          if (this.front === tab.session) this.front = this.tabs.at(-1)?.session ?? "";
          await this.emit("sigma-closed", tab.session);
          await this.publish();
        }
        return true;
      }
      case "noteKeep": {
        return this.write(message.name as string, message.json as string);
      }
    }
    return this.side.answer(method, message);
  }
}
