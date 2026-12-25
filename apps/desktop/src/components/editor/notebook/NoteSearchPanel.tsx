import { useEffect } from "react";
import { createPortal } from "react-dom";
import { markSearchQuery } from "@/components/tiptap/search-highlight-extension";
import { SearchPanel, type SearchWords } from "../SearchPanel";
import { useNoteSearch, type SearchedNote } from "./use-note-search";
import { usePaper } from "./use-paper";

/** What the editor of a material keeps of its search, also while the panel is closed. */
export interface NoteSearch extends SearchedNote {
  words: SearchWords;
  change(words: Partial<SearchWords>): void;
  /** While the panel is open, the paper has to have all its lines. */
  looking(on: boolean): void;
}
type Props = NoteSearch & Pick<Parameters<typeof useNoteSearch>[0], "commit" | "replaced" | "bring">;

/** How long after the last key the letters in the body are marked: each of its editors has to be told. */
const MARK_MS = 150;

/** The search of a material, for the toolbar of the PC, for its pen screen and for the iPad. The boxes on the paper are looked through as well as the body. */
export function NoteSearchPanel({ surface, ...search }: Props & { surface: HTMLElement | null }) {
  const canvas = usePaper(surface);
  return canvas && <SearchedPaper canvas={canvas} {...search}/>;
}

function SearchedPaper({ words, change, looking, ...note }: Props & { canvas: HTMLElement }) {
  const { marks, replace, replaceAll, begin, can, ...found } = useNoteSearch({ ...note, query: words.query });
  const query = words.query.trim();
  useEffect(() => {
    const timer = window.setTimeout(() => markSearchQuery(query), query ? MARK_MS : 0);
    return () => window.clearTimeout(timer);
  }, [query]);
  useEffect(() => {
    looking(true);
    return () => { looking(false); markSearchQuery(""); };
  }, [looking]);
  return <>
    <SearchPanel words={words} change={change} found={found} replace={{ begin, can, one: () => replace(words.by), all: () => replaceAll(words.by) }}/>
    {createPortal(marks.map(({ x, y, w, h, now }, i) =>
      <span key={i} className={now ? "notebook-found" : "notebook-found search-match-highlight"} data-now={now || undefined} style={{ left: x, top: y, width: w, height: h }}/>), note.canvas)}
  </>;
}
