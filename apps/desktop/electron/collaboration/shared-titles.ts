import type { UnsharedTitle } from "@/lib/runtime/shared-catalog";

/** A title the shared catalog is not known to have. Kept in the account's catalog cache, by catalog node. */
export interface SharedTitleRecord {
  title: string;
  /** `sending`: not answered yet. `denied`: this account may not rename the material. */
  state: "sending" | "failed" | "denied";
  /** See `TitleChange`. */
  exact?: boolean;
}
/** A title this device wrote into a material's journal. */
export interface TitleChange {
  from: string;
  to: string;
  /** The title goes as it is, though another material has it: numbering it would be one more edit for undo to stop at. */
  exact: boolean;
}
export type TitleDelivery =
  | { state: "delivered" } | { state: "ended" } | { state: "typing" }
  | { state: "failed" | "denied"; title?: string };
export interface SharedTitlesPort {
  /** Whether the user is in a title field of the material. */
  typing(nodeId: string): boolean;
  /** How the catalog, as just read, compares with the material. Sends nothing. */
  compare(nodeId: string): Promise<TitleDelivery>;
  /** Gives the catalog the title the material has by then. Never rejects. */
  deliver(nodeId: string, exact: boolean): Promise<TitleDelivery>;
  /** The records changed: keep them and tell the windows. Never rejects. */
  changed(): Promise<void>;
}
interface Work {
  /** There is a title to send, once nobody is typing it. */
  due: boolean;
  /** The title before the first change, while nothing else is owed: put back, there is nothing to send. */
  from?: string;
  running: boolean;
}

/**
 * The titles of shared materials that the shared catalog does not have yet.
 *
 * A material keeps its name in two places with a write each: its body, through the journal, and the server's catalog,
 * which names it in the library and inactive tabs. Every title this device writes into a journal comes here, typed,
 * undone or redone, and stays until the catalog has it or the share has ended. Windows only show what is here.
 *
 * Records go by catalog node, so a material shared anew has nothing to do with its earlier share. Each node has one
 * sender, which takes the title the journal has then. One the server did not take goes again only when the user asks.
 */
export class SharedTitles {
  private readonly work = new Map<string, Work>();
  constructor(private readonly records: Record<string, SharedTitleRecord>, private readonly port: SharedTitlesPort) {}

  /**
   * The account is in the app, for the first time or again. What was on its way ended with the app or with the account's
   * last signing in, without an answer. Reading the catalog tells whether the server has the title.
   */
  open(): void {
    this.work.clear();
    for (const record of Object.values(this.records)) if (record.state === "sending") record.state = "failed";
  }

  list(): UnsharedTitle[] {
    return Object.entries(this.records).flatMap(([nodeId, { title, state }]) =>
      state === "sending" ? [] : [{ nodeId, title, state, retrying: Boolean(this.work.get(nodeId)?.running) }]);
  }

  /** This device's journal has another title. Resolves once that is on record. */
  async change(nodeId: string, { from, to, exact }: TitleChange): Promise<void> {
    const record = this.records[nodeId];
    const work = this.workOf(nodeId);
    if (!record) work.from = from;
    work.due = true;
    this.records[nodeId] = { state: record?.state ?? "sending", title: to, exact };
    // One write for a title being typed. What is sent in the end is the journal's title, not the record's.
    const kept = record && this.port.typing(nodeId) ? undefined : this.port.changed();
    this.send(nodeId);
    await kept;
  }

  /** A title field was left. */
  resume(): void {
    for (const nodeId of [...this.work.keys()]) this.send(nodeId);
  }

  retry(nodeId: string): void {
    if (!this.records[nodeId]) return;
    this.workOf(nodeId).due = true;
    this.send(nodeId);
  }

  /** The catalog was read. Drops the records it settles, and sends nothing. */
  async reconcile(): Promise<void> {
    for (const nodeId of Object.keys(this.records)) {
      if (this.work.has(nodeId)) continue;
      const result = await this.port.compare(nodeId).catch(() => undefined);
      if (result && !this.work.has(nodeId)) this.settle(nodeId, result);
    }
  }

  private workOf(nodeId: string): Work {
    const work = this.work.get(nodeId) ?? { due: false, running: false };
    this.work.set(nodeId, work);
    return work;
  }

  private settle(nodeId: string, result: TitleDelivery): void {
    const record = this.records[nodeId];
    if (result.state === "delivered" || result.state === "ended") delete this.records[nodeId];
    else if (record && result.state !== "typing") this.records[nodeId] = { ...record, state: result.state, title: result.title ?? record.title };
  }

  private send(nodeId: string): void {
    const work = this.work.get(nodeId)!;
    if (!work.due || work.running || this.port.typing(nodeId)) return;
    if (work.from !== undefined && work.from === this.records[nodeId].title) {
      this.work.delete(nodeId);
      delete this.records[nodeId];
      void this.port.changed();
    } else void this.run(nodeId, work);
  }

  private async run(nodeId: string, work: Work): Promise<void> {
    work.running = true;
    work.from = undefined;
    void this.port.changed();
    while (work.due && !this.port.typing(nodeId)) {
      work.due = false;
      const result = await this.port.deliver(nodeId, Boolean(this.records[nodeId].exact));
      // Of an earlier signing in (`open`).
      if (this.work.get(nodeId) !== work) return;
      if (result.state === "typing") work.due = true;
      // This answer says nothing about a title written meanwhile: that one is next.
      if (!work.due) this.settle(nodeId, result);
      else if (result.state === "delivered") this.records[nodeId].state = "sending";
    }
    work.running = false;
    if (!work.due) this.work.delete(nodeId);
    void this.port.changed();
  }
}
