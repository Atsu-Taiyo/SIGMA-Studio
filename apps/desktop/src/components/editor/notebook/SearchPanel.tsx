import { useRef, useState, type KeyboardEvent } from "react";
import { createPortal, flushSync } from "react-dom";
import { Button, IconButton } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { SearchField } from "@/components/ui/SearchField";
import { TextField } from "@/components/ui/TextField";
import { useT } from "@/lib/i18n/react";
import { useNoteSearch } from "./use-note-search";

/** The search of the editor of the material: the body only. */
export interface BodySearch {
  query: string;
  change(value: string): void;
  next(): void;
  previous(): void;
  matches: number;
}
type Found = Pick<BodySearch, "next" | "previous" | "matches">;

const entered = (event: KeyboardEvent) => event.key === "Enter" && !event.nativeEvent.isComposing;

/** What is looked for, how often it is there, and the way from one to the next. `replacing`: other words for it, where it can be replaced. */
export function SearchPanel({ search: { query, change }, found: { matches, next, previous }, at, replacing }: {
  search: Pick<BodySearch, "query" | "change">;
  found: Found;
  at?: number;
  replacing?: Pick<ReturnType<typeof useNoteSearch>, "replaces" | "begin" | "replace" | "replaceAll">;
}) {
  const chrome = useT("chrome"), t = useT("editor");
  const [open, setOpen] = useState(false), [by, setBy] = useState("");
  const field = useRef<HTMLInputElement>(null);
  /** The keyboard stays only when the field gets the focus within the press. */
  const toggle = () => { flushSync(() => setOpen(!open)); field.current?.focus(); };
  return <>
    <SearchField data-popover-initial-focus autoFocus aria-label={chrome("search.find")} value={query} onChange={change}
      onKeyDown={event => { if (entered(event) && matches) (event.shiftKey ? previous : next)(); }}/>
    <div className="notebook-file">
      <span role="status">{at ? t("notebook.searchAt", { at, matches }) : chrome("search.matchCount", { matches })}</span>
      <div className="notebook-spacer"/>
      {replacing && <IconButton tone="ghost" label={chrome(open ? "search.closeReplace" : "search.openReplace")} aria-expanded={open} onClick={toggle}><Icon name="replace" size={18}/></IconButton>}
      <IconButton tone="ghost" label={chrome("search.previous")} disabled={!matches} onClick={previous}><Icon name="previous" size={18}/></IconButton>
      <IconButton tone="ghost" label={chrome("search.next")} disabled={!matches} onClick={next}><Icon name="next" size={18}/></IconButton>
    </div>
    {replacing && open && <>
      <TextField ref={field} aria-label={chrome("search.replace")} placeholder={chrome("search.replace")} value={by}
        onChange={event => setBy(event.target.value)} onFocus={replacing.begin}
        onKeyDown={event => { if (entered(event) && replacing.replaces) replacing.replace(by); }}/>
      <div className="notebook-replace">
        <Button disabled={!replacing.replaces} onClick={() => replacing.replace(by)}>{chrome("search.replace")}</Button>
        <Button disabled={!replacing.replaces} onClick={() => replacing.replaceAll(by)}>{chrome("search.replaceAll")}</Button>
      </div>
      {matches > 0 && !replacing.replaces && <p>{t("notebook.replacesNothing")}</p>}
    </>}
  </>;
}

/** The same for a note on the iPad, whose boxes are looked through as well. */
export function NoteSearchPanel({ search, ...note }: { search: Pick<BodySearch, "query" | "change"> } & Omit<Parameters<typeof useNoteSearch>[0], "query">) {
  const { at, matches, next, previous, marks, ...replacing } = useNoteSearch({ ...note, query: search.query });
  return <>
    <SearchPanel search={search} found={{ matches, next, previous }} at={at} replacing={replacing}/>
    {createPortal(marks.map(({ x, y, w, h, now }, i) =>
      <span key={i} className={now ? "notebook-found" : "notebook-found search-match-highlight"} data-now={now || undefined} style={{ left: x, top: y, width: w, height: h }}/>), note.canvas)}
  </>;
}
