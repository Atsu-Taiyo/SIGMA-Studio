import type { InkStroke } from "@/features/drawing";
import { notebookHost, sendToTablet } from "./host";

/**
 * The app keeps each stroke on its side from the moment the pencil leaves the glass until the file of the note has it
 * (`InkJournal.swift`), so that a crash of the page or of the app loses none. Only the strokes go over, never the note.
 *
 * Each opening of a note is a session. A screen sends with the session it was opened with, so that a stroke which
 * leaves a screen while the note is being read again still finds its note, and never another one.
 */
/** Strokes kept from before, for each screen until its tools take them. A note in a tab behind waits here. */
const kept = new Map<string, string[]>();
type Receiver = { session: string; take(strokes: InkStroke[]): void; drop(ids: string[]): void };
let receiver: Receiver | undefined;

const parse = (strokes: readonly string[]) => strokes.flatMap(json => {
  try {
    const stroke = JSON.parse(json) as InkStroke;
    return stroke?.id && stroke.props?.points?.length ? [stroke] : [];
  } catch { return []; }
});

/** A note was opened. `strokes` are those the app kept from before and the file does not have yet. */
export function openJournal(session: string, strokes: readonly string[] = []) {
  kept.set(session, [...strokes]);
  listen();
}
/** The screen of the session is gone for good: a tab was closed, or its note read again. */
export function closeJournal(session: string) {
  kept.delete(session);
  journals.delete(session);
}

/**
 * The screen of the session takes the strokes the file does not have: those kept from before at once, and those
 * which come later from a screen of the same note that was still open. `drop` names strokes undone there meanwhile.
 * Only the screen in front has its tools, and so a receiver.
 */
export function receiveKept(session: string, take: Receiver["take"], drop: Receiver["drop"]) {
  const mine: Receiver = { session, take, drop };
  receiver = mine;
  const waiting = kept.get(session);
  if (waiting?.length) {
    kept.set(session, []);
    take(parse(waiting));
  }
  return () => { if (receiver === mine) receiver = undefined; };
}

let listening = false;
function listen() {
  if (listening || typeof window === "undefined") return;
  listening = true;
  window.addEventListener("sigma-ink-late", event => {
    const { session, strokes } = (event as CustomEvent<{ session: string; strokes: string[] }>).detail;
    if (!kept.has(session)) return;
    if (receiver?.session === session) receiver.take(parse(strokes));
    else kept.get(session)!.push(...strokes);
  });
  window.addEventListener("sigma-ink-dropped", event => {
    const { session, ids } = (event as CustomEvent<{ session: string; ids: string[] }>).detail;
    const waiting = kept.get(session);
    if (!waiting) return;
    const gone = new Set(ids);
    kept.set(session, waiting.filter(json => !parse([json]).some(s => gone.has(s.id))));
    if (receiver?.session === session) receiver.drop(ids);
  });
  // A saved file has these: the app has let them go. Stroke ids are never shared between notes.
  window.addEventListener("sigma-ink-kept", event => {
    const ids = (event as CustomEvent<string[] | { ids: string[] }>).detail;
    for (const id of Array.isArray(ids) ? ids : ids?.ids ?? []) for (const journal of journals.values()) journal.held.delete(id);
  });
}

export interface Journal {
  readonly session: string;
  /** Written and on the screen, not yet in the note. */
  stroke(stroke: InkStroke): void;
  /** In the note now. The app lets them go once a saved file has them. */
  taken(ids: string[]): void;
  /** Undone or erased before a file had them: they do not come back. */
  dropped(ids: string[]): void;
  /** Taken in, and still kept by the app because no saved file has them yet. It outlives the tools of a tab behind. */
  readonly held: Set<string>;
}
const journals = new Map<string, Journal>();
/** What the screen of the session sends, for as long as it is there. Without a session nothing is kept. */
export function journalFor(session: string): Journal {
  const known = session ? journals.get(session) : undefined;
  if (known) return known;
  const send = (operation: "add" | "taken" | "drop", rest: { id?: string; json?: string; ids?: string[] }) => {
    if (session && notebookHost()) sendToTablet({ action: "ink", operation, session, ...rest });
  };
  const journal: Journal = {
    session,
    held: new Set(),
    stroke: stroke => send("add", { id: stroke.id, json: JSON.stringify(stroke) }),
    taken: ids => { if (ids.length) send("taken", { ids }); },
    dropped: ids => { if (ids.length) send("drop", { ids }); },
  };
  if (session) journals.set(session, journal);
  return journal;
}
