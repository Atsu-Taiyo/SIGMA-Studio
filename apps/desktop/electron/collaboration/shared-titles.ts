import type { SharedTitleResult } from "@/lib/runtime/shared-catalog";

export interface SharedTitlesPort {
  /** The title this device's journal has for the material. */
  recordedTitle(fileId: string): string | undefined;
  /**
   * Gives the server the title. False: the journal no longer has it, so nothing was sent. Rejects when the server
   * did not take it, or may not have.
   */
  send(fileId: string, title: string): Promise<boolean>;
}
interface ConfirmedTitle {
  readonly title: string;
  settle(result: SharedTitleResult): void;
}
interface SharedTitle {
  /**
   * Confirmed by the user and not seen in the journal yet, the oldest first. All are kept: the journal takes them one
   * by one, and ends on an earlier one when it cannot take the last.
   */
  readonly waiting: ConfirmedTitle[];
  /** Confirmed and in the journal, and not known to be on the server. */
  sending?: ConfirmedTitle;
  running?: boolean;
}

/**
 * The names of shared materials on their way from the title field to the shared catalog.
 *
 * A material keeps its name in two places with a write each: its body, through the journal, and the server's catalog,
 * which names it in the library and inactive tabs. Only a name the journal has may go to the catalog, else a body that
 * was not saved comes back under another name. Each material has one sender, which takes the latest such name; one the
 * server did not take is reported, and goes again only when the user asks.
 */
export class SharedTitles {
  private readonly titles = new Map<string, SharedTitle>();
  constructor(private readonly port: SharedTitlesPort) {}

  /** The user confirmed this name. Settles once the server has answered for it, or a later name took its place. */
  confirm(fileId: string, title: string): Promise<SharedTitleResult> {
    return new Promise((settle) => {
      this.entry(fileId).waiting.push({ title, settle });
      this.recorded(fileId);
    });
  }

  /** Sends the name the material has now; names still waiting for the journal keep their turn. */
  retry(fileId: string): Promise<SharedTitleResult> {
    const title = this.port.recordedTitle(fileId);
    if (!title) return Promise.resolve({ state: "shared" });
    return new Promise((settle) => this.share(fileId, this.entry(fileId), { title, settle }));
  }

  /** Call after the journal took an edit of the material. */
  recorded(fileId: string): void {
    const shared = this.titles.get(fileId);
    if (!shared?.waiting.length) return;
    const title = this.port.recordedTitle(fileId);
    const index = shared.waiting.findIndex((waiting) => waiting.title === title);
    if (index < 0) return;
    const taken = shared.waiting.splice(0, index + 1);
    const latest = taken.pop()!;
    taken.forEach((earlier) => earlier.settle({ state: "replaced" }));
    this.share(fileId, shared, latest);
  }

  private entry(fileId: string): SharedTitle {
    const shared = this.titles.get(fileId) ?? { waiting: [] };
    this.titles.set(fileId, shared);
    return shared;
  }

  private share(fileId: string, shared: SharedTitle, title: ConfirmedTitle): void {
    shared.sending?.settle({ state: "replaced" });
    shared.sending = title;
    if (!shared.running) void this.run(fileId, shared);
  }

  private async run(fileId: string, shared: SharedTitle): Promise<void> {
    shared.running = true;
    while (shared.sending) {
      const current = shared.sending;
      const state = await this.port.send(fileId, current.title)
        .then((sent) => sent ? "shared" as const : "replaced" as const, () => "failed" as const);
      // This answer says nothing about a name that took its place meanwhile: that one goes next.
      if (shared.sending !== current) continue;
      shared.sending = undefined;
      // The journal's name can carry a number that `send` gave it.
      current.settle(state === "failed" ? { state, title: this.port.recordedTitle(fileId) ?? current.title } : { state });
    }
    shared.running = false;
    if (!shared.waiting.length) this.titles.delete(fileId);
  }
}
