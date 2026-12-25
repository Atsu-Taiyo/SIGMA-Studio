import { documentSearchText } from "@/features/document/application/document-search-text";
import { toIndexedText } from "@/lib/workspace-body-search";

/**
 * What the search of the library reads of a note: its identifier and its words, by the rules of the desktop app. The app runs this
 * by itself, without a page (`NoteTexts.swift`): `build-web.mjs` makes a script of its own of it. A file which is no note has no words.
 */
export function noteText(json: string): string {
  try {
    const note = JSON.parse(json);
    // The words have no line break left in them.
    return `${typeof note?.docId === "string" ? note.docId : ""}\n${toIndexedText(documentSearchText(note))}`;
  } catch { return "\n"; }
}

Object.assign(globalThis, { noteText });
