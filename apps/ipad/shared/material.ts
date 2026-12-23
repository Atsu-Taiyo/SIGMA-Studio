import { closeJournal, offerKept, openJournal, type StrokeKeeper } from "@/components/editor/notebook/ink-journal";
import { SETTLE_MS } from "@/components/editor/notebook/pending-ink";
import type { BrowserSharedClient } from "@/features/collaboration/browser/client";
import type { SessionInfo } from "@/features/collaboration/model/bridge";
import { RendererDocumentSession } from "@/features/collaboration/renderer/session";
import type { DocumentSession } from "@/features/document-session/contracts";
import type { InkLine } from "@/features/drawing";
import { createCurrentLocaleTranslator } from "@/lib/i18n";
import { inkShapes, withInkShapes } from "@/lib/notebook-ink";
import { draftKeeper, hasAllOf, readDraft, withDraft, type DraftKeeper } from "./draft";
import { materialSession, type Change } from "./session";

const t = createCurrentLocaleTranslator("workspace");
/** A machine code only. What a material has, routes and credentials never go to the log. */
export const codeOf = (error: unknown) => error instanceof Error && /^[A-Z][A-Z0-9_]*$/.test(error.message) ? error.message : "UNKNOWN_ERROR";

/** One line for the person. `draft` and `note` bring the way to what it is about. */
export interface Notice { message: string; kind?: "info" | "success" | "warning" | "error"; /** A material's id. */ draft?: string; /** A note's `docId`. */ note?: string }
export interface MaterialApp {
  native<T>(method: string, params: Record<string, unknown>): Promise<T>;
  notice(notice: Notice): void;
}

/** What the screen of a shared material shows. Another one takes its place when any of it changes. */
export interface MaterialView {
  readonly info: SessionInfo;
  readonly renderer: RendererDocumentSession;
  /** What the editor writes to. */
  readonly session: DocumentSession;
  /** Another version of it is on its way. What is written meanwhile waits for that. */
  readonly waiting?: boolean;
  /** The question whether it moves to version 2.1 for everyone, so that it holds handwriting. */
  readonly move?: "asked" | "moving" | "failed";
  /** This iPad has a draft of it which can go in. */
  readonly draft?: boolean;
  /** The service does not take what was written here. */
  readonly refused?: boolean;
}

/** How long after a version which could not be had it is asked for again. The material is in front, and nothing can be written. */
const AGAIN_MS = 10_000;

/**
 * A shared material which is open on this iPad, with the parts the desktop app shares it with. Handwriting goes to the service like
 * any other edit. Where the material cannot hold it, the person is asked, and it goes into a draft on this iPad if it is not to move.
 */
export class SharedMaterial {
  readonly id: string;
  readonly actorId: string;
  private readonly file: string;
  /** The name under which the app keeps the strokes until the journal of the material has them (`ink-journal.ts`). */
  readonly strokes: string;
  private current: MaterialView;
  private readonly listeners = new Set<() => void>();
  private readonly draft: DraftKeeper;
  private readonly unsubscribe: () => void;
  /** Edits which need version 2.1, while the question stands. Strokes are not in here: they wait with the app. */
  private wanted: Change[] = [];
  /** The draft goes in once the material has moved. */
  private draftGoesIn = false;
  /** Whether the service takes version 2.1. Unknown until it has answered. */
  private takes?: boolean;
  /** The person wants it to stay as it is, or the draft to stay beside it, for as long as it is open. */
  private stays = false;
  private draftStays = false;
  private following?: Promise<void>;
  /** The person was told that its new version cannot be had. */
  private told = false;
  private inFront = false;
  private again?: ReturnType<typeof setTimeout>;

  private constructor(private readonly client: BrowserSharedClient, info: SessionInfo, readonly name: string, private readonly app: MaterialApp) {
    this.id = info.binding.sharedDocumentId;
    this.actorId = info.actorId;
    this.file = info.binding.localFileId;
    this.strokes = `shared:${this.actorId}/${this.id}`;
    this.current = this.viewOf(info);
    this.unsubscribe = client.bridge.onEvent(event => this.current.renderer.receive(event));
    this.draft = draftKeeper({
      read: () => this.native<string | null>("draftGet"),
      write: json => this.native("draftPut", { json }),
      asset: id => client.bridge.asset(this.file, id),
    }, t("ipadShared.draftTitle", { title: name }));
  }
  static async open(client: BrowserSharedClient, id: string, name: string, app: MaterialApp): Promise<SharedMaterial> {
    const info = await client.open(id);
    const material = new SharedMaterial(client, info, name, app);
    // Strokes which the app kept when it ended before the journal had them.
    const strokes = await material.native<string[] | null>("strokes").catch(() => null);
    openJournal(material.strokes, strokes ?? [], material.keeper);
    await material.current.renderer.firstInk;
    return material;
  }

  get view(): MaterialView { return this.current; }
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private set(change: Partial<MaterialView>) {
    this.current = { ...this.current, ...change };
    this.listeners.forEach(listener => listener());
  }
  private native<T = void>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    return this.app.native<T>(method, { actorId: this.actorId, id: this.id, ...params });
  }
  private viewOf(info: SessionInfo): MaterialView {
    const renderer = new RendererDocumentSession(info, this.client.bridge);
    renderer.subscribeStatus(() => { if (this.current.renderer === renderer) this.heard(); });
    return { info, renderer, session: materialSession(renderer, {
      newer: change => this.newer(change),
      paper: () => this.app.notice({ kind: "info", message: t("ipadShared.paperNotShared") }),
    }) };
  }

  /** Strokes are with the app until the journal of the material or its draft has them. */
  private readonly keeper: StrokeKeeper = {
    waits: ({ id }) => {
      if (!this.current.move && this.current.renderer.writable) return false;
      // The stroke itself goes in later, and not the edit which was to add it.
      this.wanted = this.wanted.filter(({ after }) => !inkShapes(after).some(shape => shape.id === id));
      return true;
    },
    saved: async () => (await Promise.all([this.draft.saved(), this.current.renderer.writesSaved()])).every(Boolean),
  };

  // ---- Version 2.1
  private get isNewer() { return this.current.renderer.project().version === "2.1"; }
  /** Whether the person can have it moved. The service says so in the end; without a connection nothing moves. */
  private get canMove() { return !this.isNewer && Boolean(this.takes) && !this.stays && this.current.renderer.role !== "viewer"; }
  private async learn() {
    if (this.takes === undefined && !this.isNewer) this.takes = await this.client.takesNotebooks().catch(() => undefined);
  }
  /** An edit which needs version 2.1. */
  private newer(change: Change) {
    if (!this.canMove) { this.keepInDraft(change); return; }
    this.wanted.push(change);
    if (!this.current.move) this.set({ move: "asked" });
  }
  private keepInDraft(change: Change) {
    void this.draft.keep(change).then(kept => this.app.notice(kept ? { kind: "info", message: t("ipadShared.inkRefused"), draft: this.id }
      : { message: t("ipadShared.draftFailed") }));
  }
  /** It stays as it is: what was written goes into the draft, also what is written after this. */
  stay() {
    if (this.current.move === "moving") return;
    this.stays = true;
    this.draftGoesIn = false;
    this.set({ move: undefined });
    this.wanted.splice(0).forEach(change => this.keepInDraft(change));
    offerKept(this.strokes);
  }
  /** It moves to version 2.1 for everyone, and takes what was written. */
  async move() {
    const { renderer, info: { binding: { epoch } }, move } = this.current;
    if (move === "moving") return;
    this.set({ move: "moving", waiting: true });
    renderer.setInputPaused(true);
    try {
      if (!await renderer.writesSaved()) throw new Error("JOURNAL_UNAVAILABLE");
      // An earlier try, or someone else, may have moved it already.
      await this.client.upgrade(this.file).catch((error: unknown) => { if (!/EPOCH/.test(codeOf(error))) throw error; });
      if (this.current.info.binding.epoch === epoch) await this.follow();
    } catch (error) {
      console.warn("The shared material could not be moved to version 2.1", codeOf(error));
      renderer.setInputPaused(false);
      this.set({ move: "failed", waiting: false });
    }
  }

  // ---- Another version on the service
  private heard() {
    const { renderer: { status, role }, refused, move } = this.current;
    if (status === "epoch-error") { if (this.inFront && move !== "moving") void this.follow().catch(() => {}); return; }
    if (status === "saved") { if (refused) this.set({ refused: false }); return; }
    if (refused || this.following) return;
    if (status === "sync-rejected") this.set({ refused: true });
    // Someone who may only look now cannot send what was written before.
    if (status === "permission-error" && role === "viewer") void this.client.unsent(this.id).then(unsent => { if (unsent) this.set({ refused: true }); }, () => {});
  }
  /** Goes on with the version of the service. What it did not get from this iPad becomes a note (`SharedBrowserStore.keepCopy`). */
  follow(): Promise<void> {
    clearTimeout(this.again);
    return this.following ??= this.goOn().finally(() => { this.following = undefined; });
  }
  private async goOn() {
    const { renderer } = this.current;
    this.set({ waiting: true });
    renderer.setInputPaused(true);
    try {
      await renderer.writesSaved();
      const next = this.viewOf(await this.client.follow(this.file));
      await next.renderer.firstInk;
      this.told = false;
      this.set({ ...next, waiting: false, move: undefined, refused: false });
    } catch (error) {
      console.warn("The new version of the shared material waits for the next try", codeOf(error));
      renderer.setInputPaused(false);
      this.set({ waiting: false });
      if (!this.told && this.current.move !== "moving") this.app.notice({ message: t("webShared.loadFailed") });
      this.told = true;
      if (this.inFront) this.again = setTimeout(() => this.heard(), AGAIN_MS);
      throw error;
    }
    renderer.destroy();
    if (this.inFront) this.visible();
    this.putIn();
  }
  /** What waited for this version goes in. */
  private putIn() {
    const { renderer } = this.current;
    for (const { before, after } of this.wanted.splice(0)) {
      try { renderer.changeFromOutside(() => ({ before: { ...before, version: "2.1" }, after: { ...after, version: "2.1" } })); }
      catch { this.keepInDraft({ before, after }); }
    }
    if (this.draftGoesIn) { this.draftGoesIn = false; void this.takeDraft(); }
    offerKept(this.strokes);
  }

  /** What the service does not take becomes a note, and the screen goes on with what it has. */
  async leaveRefused() {
    try { await this.follow(); } catch { this.app.notice({ message: t("webShared.actionFailed") }); }
  }

  // ---- The draft of an earlier time
  private async offerDraft() {
    if (this.draftStays || this.current.draft) return;
    const text = await this.native<string | null>("draftGet").catch(() => null);
    if (!text) return;
    await this.learn();
    const { renderer } = this.current;
    if (renderer.role === "viewer" || !this.isNewer && !this.canMove) return;
    // The app ended after the draft went in and before it was let go.
    if (hasAllOf(renderer.project(), readDraft(text))) { await this.native("draftDrop"); return; }
    if (!this.draftStays) this.set({ draft: true });
  }
  /** Not now. It is asked again when the material opens the next time. */
  leaveDraft() { this.draftStays = true; this.set({ draft: false }); }
  async takeDraft() {
    if (!this.isNewer) { this.draftGoesIn = true; this.set({ draft: false, move: "asked" }); return; }
    this.leaveDraft();
    try {
      const taken = await this.native<{ json: string; strokes: string[] } | null>("draftTake");
      if (!taken) return;
      const read = readDraft(taken.json), known = new Set(inkShapes(read).map(({ id }) => id));
      // Strokes which its file does not have yet.
      const late = taken.strokes.map(json => JSON.parse(json) as InkLine).filter(({ id }) => !known.has(id));
      const draft = late.length ? withInkShapes(read, [...inkShapes(read), ...late]) : read;
      const { renderer } = this.current;
      renderer.changeFromOutside(before => ({ before, after: withDraft(before, draft) }));
      if (!await renderer.writesSaved()) throw new Error("JOURNAL_UNAVAILABLE");
      if (hasAllOf(renderer.project(), draft)) await this.native("draftDrop");
      else await this.keepDraft("ipadShared.draftRest");
    } catch (error) {
      console.error("The draft could not go into the shared material", codeOf(error));
      this.app.notice({ message: t("webShared.actionFailed") });
    }
  }
  /** The draft becomes a note of the library. */
  async keepDraft(message: "ipadShared.draftKept" | "ipadShared.draftRest" = "ipadShared.draftKept") {
    this.leaveDraft();
    try {
      const title = await this.native<string>("draftKeep", { name: t("ipadShared.draftTitle", { title: this.name }) });
      this.app.notice({ kind: "success", message: t(message, { title }) });
    } catch (error) {
      console.error("The draft could not become a note", codeOf(error));
      this.app.notice({ message: t("webShared.actionFailed") });
    }
  }

  // ---- The tab
  private visible() { this.client.visible(document.visibilityState === "hidden" ? null : this.file); }
  /**
   * Its tab is in front: it is connected, and hears of the hand and the keyboard. What ends it sends what was written, and leaves
   * the material without a connection until it is in front again.
   */
  front(): () => void {
    this.inFront = true;
    const visible = () => this.visible();
    const online = () => { visible(); this.heard(); void this.offerDraft(); };
    const away = () => { void this.current.renderer.flush().catch(() => {}); this.client.visible(null); };
    const composing = (event: Event) => this.current.renderer.composition(event.type === "compositionstart");
    // Others' strokes wait while the pencil writes, and until what it wrote is taken in (`PendingInk`).
    let rest: ReturnType<typeof setTimeout> | undefined;
    const writing = (event: Event) => {
      clearTimeout(rest);
      if ((event as CustomEvent<boolean>).detail) this.current.renderer.drawing(true);
      else rest = setTimeout(() => this.current.renderer.drawing(false), SETTLE_MS + 50);
    };
    const heard: [EventTarget, string, (event: Event) => void, boolean?][] = [[document, "visibilitychange", visible], [window, "online", online],
      [window, "sigma-background", away], [window, "pagehide", away], [window, "sigma-writing", writing],
      [window, "compositionstart", composing, true], [window, "compositionend", composing, true]];
    for (const [target, name, listener, capture] of heard) target.addEventListener(name, listener, capture);
    visible(); this.heard();
    void this.learn(); void this.offerDraft();
    return () => {
      this.inFront = false;
      clearTimeout(rest); clearTimeout(this.again);
      for (const [target, name, listener, capture] of heard) target.removeEventListener(name, listener, capture);
      const { renderer } = this.current;
      renderer.drawing(false);
      this.client.visible(null);
      void renderer.flush().then(() => this.client.flush(this.file)).catch(() => {});
    };
  }
  /** Everything written so far is in the journal, and sent if it can be. */
  async flush() {
    await this.current.renderer.flush();
    await this.client.flush(this.file, true).catch(() => {});
  }
  /** Its screen is gone. `release`: the account stays, and another screen may open the material. */
  async close(release: boolean) {
    clearTimeout(this.again);
    await this.following?.catch(() => {});
    try { await this.current.renderer.flush(); }
    finally {
      this.unsubscribe();
      this.current.renderer.destroy();
      closeJournal(this.strokes);
      if (release) await this.client.release(this.file).catch(() => {});
    }
  }
}
