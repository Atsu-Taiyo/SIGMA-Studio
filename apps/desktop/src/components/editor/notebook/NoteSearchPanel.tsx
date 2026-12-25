import { useState } from "react";
import { createPortal } from "react-dom";
import { SearchPanel } from "../SearchPanel";
import { useNoteSearch } from "./use-note-search";

/** The search of a note on the iPad, whose boxes are looked through as well as the body. */
export function NoteSearchPanel({ query, change, ...note }: { change(query: string): void } & Parameters<typeof useNoteSearch>[0]) {
  const { at, matches, next, previous, marks, replaces, begin, replace, replaceAll } = useNoteSearch({ ...note, query });
  const [open, setOpen] = useState(false), [by, setBy] = useState("");
  return <>
    <SearchPanel query={query} change={change} found={{ matches, at, next, previous }}
      replacing={{ open, setOpen, by, setBy, begin, can: replaces, one: () => replace(by), all: () => replaceAll(by) }}/>
    {createPortal(marks.map(({ x, y, w, h, now }, i) =>
      <span key={i} className={now ? "notebook-found" : "notebook-found search-match-highlight"} data-now={now || undefined} style={{ left: x, top: y, width: w, height: h }}/>), note.canvas)}
  </>;
}
