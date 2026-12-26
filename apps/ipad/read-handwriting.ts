import type { ReadHandwriting, WrittenSheet } from "@/components/editor/notebook/handwriting";
import { handwriting, type Handwriting } from "./handwriting";
import { callNative } from "./shared/native";

/** What stands on a sheet, in letters: for each of its strokes at which of them it stands, -1 at none (`Handwriting.swift`). */
export interface ReadInk { text: string; at: number[] }

/**
 * The letters of some sheets. The app reads them on this iPad, without a network, while the hand rests (`NoteInk.swift`). `session`: the
 * screen of the note they are in; what is read of a shared material is not kept. `waits`: what the app does not know yet is read now,
 * and otherwise has no answer, as also where nothing reads handwriting.
 */
export async function readSheets(writing: Handwriting[], { session, waits }: { session?: string; waits: boolean }, native: typeof callNative = callNative): Promise<(ReadInk | null)[]> {
  const read = writing.length ? await native<(ReadInk | null)[]>("handwriting", { session, writing: JSON.stringify(writing), waits }).catch(() => null) : null;
  return writing.map((_, i) => read?.[i] ?? null);
}

/** The same strokes at the same places: what stands there is known. */
const isSame = (a: Handwriting, b: Handwriting) => a.strokes.length === b.strokes.length
  && a.strokes.every(({ id, x, y, on, data }, i) => { const other = b.strokes[i]; return id === other.id && x === other.x && y === other.y && on === other.on && data === other.data; });

/**
 * Reads an open note for the search in it: at once what the app knows from before, and then the other sheets, one after the other.
 * When the note is looked through again, only the sheets which have changed are asked for.
 */
export function handwritingReader(session?: string, native: typeof callNative = callNative): ReadHandwriting {
  let known: { writing: Handwriting; sheet?: WrittenSheet }[] = [];
  return (doc, tell) => {
    let on = true;
    const sheets = handwriting(doc).map(writing => ({ writing, sheet: known.find(last => isSame(last.writing, writing))?.sheet }));
    known = sheets;
    const fresh = sheets.filter(({ sheet }) => !sheet);
    const answer = () => { if (on) tell(sheets.flatMap(({ sheet }) => sheet ?? []), sheets.some(({ sheet }) => !sheet)); };
    const ask = async (some: typeof sheets, waits: boolean) => {
      const read = await readSheets(some.map(({ writing }) => writing), { session, waits }, native);
      some.forEach((one, i) => {
        // What cannot be read has no letters.
        const ink = read[i] ?? (waits ? { text: "", at: [] } : undefined);
        if (ink) one.sheet = { ...ink, strokes: one.writing.strokes.map(({ id }) => id) };
      });
      answer();
    };
    void (async () => {
      if (!fresh.length) { answer(); return; }
      await ask(fresh, false);
      for (const one of fresh) if (on && !one.sheet) await ask([one], true);
    })();
    return () => { on = false; };
  };
}
