import { useLayoutEffect, useRef, useState } from "react";
import { BookOpen, ClipboardPaste, FileText, Globe, Link2, MapPin, Trash2 } from "lucide-react";
import { Button, IconButton } from "@/components/ui/Button";
import { Menu, MenuContent, MenuItem } from "@/components/ui/Menu";
import { ModalBody, ModalFrame, ModalHeader } from "@/components/ui/Modal";
import { TextField } from "@/components/ui/TextField";
import { Inline, Stack } from "@/components/ui/layout";
import type { OverlayShape, SigmaDocument } from "@/features/document";
import { isInk } from "@/features/drawing";
import { useT } from "@/lib/i18n/react";
import { findPlace, referencedOwners, safeWebUrl, type Reference, type ReferenceOwner, type ReferenceRow, type ReferenceInput } from "@/lib/object-references";
import { notebookSections } from "@/lib/notebook";
import { findBlockElement } from "../page-canvas/comment-geometry";
import { canvasSpace, resolveCanvasFigures, resolveCanvasInk } from "./ink-geometry";
import { shapesArea } from "./use-selection";
import type { Area } from "./figures";
import type { CopiedPlace } from "./reference-places";

/** The mark sits this far outside the top right corner, in screen pixels at any zoom. */
const MARK_GAP_PX = 2;

type Mark = { name: string; owner: ReferenceOwner; references: Reference[]; area: Area };

/** Where what has references is drawn now. */
function placeMarks(canvas: HTMLElement, doc: SigmaDocument): Mark[] {
  const owners = referencedOwners(doc);
  if (!owners.length) return [];
  const ids = new Set(owners.flatMap(o => o.shapes.map(s => s.id)));
  const drawn = new Map(resolveCanvasFigures(canvas, resolveCanvasInk(canvas, owners.flatMap(o => o.shapes), notebookSections(doc)), ids).map(s => [s.id, s]));
  const space = canvasSpace(canvas);
  return owners.flatMap(({ owner, references, shapes }) => {
    let area: Area | undefined;
    if (owner.type === "block") {
      const element = findBlockElement(canvas, owner.blockId), box = element && space.box(element.getBoundingClientRect());
      area = box ? { left: box.x, top: box.y, width: box.w, height: box.h } : undefined;
    } else area = shapesArea(shapes.map(s => drawn.get(s.id) ?? s));
    const name = owner.type === "shape" ? owner.shapeId : owner.type === "block" ? owner.blockId : owner.key;
    return area ? [{ name: `${owner.type}:${name}`, owner, references, area }] : [];
  });
}

/**
 * A small mark beside everything that has references, which does not cover the paper. Pressing it lists them;
 * pressing one of them goes there. While the pencil writes, the mark is not in its way.
 */
export function ReferenceMarks({ canvas, doc, seen, scale, writing, go }: {
  canvas: HTMLElement; doc: SigmaDocument; scale: number;
  /** What of the note is seen now (`shown-parts.ts`). Only that has marks. */
  seen: SigmaDocument;
  /** The pencil writes: a mark lets it write over it. */
  writing: boolean;
  go(reference: Reference): void;
}) {
  const t = useT("editor");
  const [marks, setMarks] = useState<Mark[]>([]);
  const [open, setOpen] = useState<string>();
  useLayoutEffect(() => {
    let frame = requestAnimationFrame(() => setMarks(placeMarks(canvas, seen)));
    const again = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => setMarks(placeMarks(canvas, seen))); };
    const observer = new ResizeObserver(again);
    observer.observe(canvas);
    return () => { cancelAnimationFrame(frame); observer.disconnect(); };
  }, [canvas, seen, scale]);
  return <>{marks.map(mark => <ReferenceMark key={mark.name} mark={mark} doc={doc} scale={scale} writing={writing}
    open={open === mark.name} setOpen={value => setOpen(value ? mark.name : undefined)} go={go} label={t("notebook.referenceMark", { count: mark.references.length })}/>)}</>;
}

function ReferenceMark({ mark, doc, scale, writing, open, setOpen, go, label }: {
  mark: Mark; doc: SigmaDocument; scale: number; writing: boolean; open: boolean; setOpen(open: boolean): void; go(reference: Reference): void; label: string;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const { left, top, width } = mark.area;
  return <>
    <IconButton ref={button} tone="ghost" size="sm" className="notebook-reference-mark" label={label} aria-haspopup="menu" aria-expanded={open}
      data-notebook-control={writing ? undefined : ""} data-reference-owner={mark.name}
      style={{ left: left + width + MARK_GAP_PX / scale, top: top - MARK_GAP_PX / scale, transform: `translateY(-100%) scale(${1 / scale})` }}
      // While the pencil writes, the mark is part of the paper, whose clicks the gestures keep for themselves:
      // a finger opens it as it lifts. The pencil and a mouse write over it.
      onPointerUp={event => { if (writing && event.pointerType === "touch") setOpen(!open); }}
      onClick={() => { if (!writing) setOpen(!open); }}>
      <Link2 size={14} strokeWidth={2}/>
    </IconButton>
    {open && <Menu open onOpenChange={setOpen} anchorRef={button}>
      <MenuContent side="bottom" align="start" className="notebook-menu notebook-references" data-notebook-control="">
        {mark.references.map(reference => <ReferenceItem key={reference.key} reference={reference} doc={doc} go={() => go(reference)}/>)}
      </MenuContent>
    </Menu>}
  </>;
}

export function ReferenceIcon({ row }: { row: ReferenceRow }) {
  const Icon = row.kind === "url" ? Globe : row.kind === "source" ? BookOpen : row.note ? FileText : MapPin;
  return <Icon size={16}/>;
}

/** The name of a reference, and where it is. */
export function useReferenceText() {
  const t = useT("editor");
  return (row: ReferenceRow, doc: SigmaDocument): { name: string; place: string; missing?: boolean } => {
    if (row.kind === "url") {
      const host = (() => { try { return new URL(row.url).host; } catch { return row.url; } })();
      return { name: row.title ?? host, place: row.url };
    }
    if (row.kind === "source") {
      return { name: row.title, place: [row.page && t("notebook.referencePageNumber", { page: row.page }), row.problem && t("notebook.referenceProblemNumber", { problem: row.problem })].filter(Boolean).join(" ") };
    }
    const what = row.label ?? t(`notebook.referencePlace.${row.ink ? "ink" : row.sectionId ? "page" : row.blockId ? "block" : row.shapeId ? "figure" : "note"}`);
    if (row.note && row.note !== doc.docId) return { name: what, place: row.noteTitle ? t("notebook.referenceOtherNote", { title: row.noteTitle }) : t("notebook.referenceAnotherNote") };
    const missing = findPlace(doc, row) === "missing";
    return { name: what, place: missing ? t("notebook.referenceMissing") : t("notebook.referenceThisNote"), missing };
  };
}

function ReferenceItem({ reference, doc, go }: { reference: Reference; doc: SigmaDocument; go(): void }) {
  const text = useReferenceText()(reference, doc);
  return <MenuItem icon={<ReferenceIcon row={reference}/>} disabled={text.missing} onSelect={go}>
    <span className="notebook-reference-text"><span>{text.name}</span><small>{text.place}</small></span>
  </MenuItem>;
}

/** What a figure or handwriting is called in a reference to it. */
export function placeLabel(chosen: readonly OverlayShape[]): "ink" | "figure" | "image" | "text" | "table" | "graph" {
  const parts = chosen.filter(s => s.type !== "group");
  if (parts.length && parts.every(isInk)) return "ink";
  const shape = parts.findLast(s => !isInk(s));
  switch (shape?.type) {
    case "image": return "image";
    case "text": case "callout": return "text";
    case "tableShape": return "table";
    case "graph2dShape": case "graph3dShape": case "chartShape": return "graph";
    default: return "figure";
  }
}

/** The references of what is chosen: they are listed, added and taken away here. */
export function ReferencesDialog({ doc, references, copied, add, remove, close }: {
  doc: SigmaDocument; references: Reference[];
  /** A place copied with “Copy this place”, which can be added at once. */
  copied?: CopiedPlace;
  add(row: ReferenceInput): void;
  remove(key: string): void;
  close(): void;
}) {
  const t = useT("editor");
  const text = useReferenceText();
  const [url, setUrl] = useState(""), [book, setBook] = useState({ title: "", page: "", problem: "" });
  const [wrong, setWrong] = useState(false);
  const addUrl = (value: string) => {
    const safe = safeWebUrl(value);
    if (!safe) { setWrong(true); return; }
    add({ kind: "url", url: safe });
    setUrl(""); setWrong(false);
  };
  const paste = async () => {
    const value = await navigator.clipboard?.readText?.().catch(() => "") ?? "";
    if (safeWebUrl(value)) addUrl(value); else { setUrl(value.trim()); setWrong(!!value.trim()); }
  };
  const addBook = () => {
    const title = book.title.trim();
    if (!title) return;
    add({ kind: "source", title, ...(book.page.trim() && { page: book.page.trim() }), ...(book.problem.trim() && { problem: book.problem.trim() }) });
    setBook({ title: "", page: "", problem: "" });
  };
  // What was typed last is added as well: closing keeps it.
  const finish = () => {
    if (safeWebUrl(url)) addUrl(url);
    addBook();
    close();
  };
  return <ModalFrame open size="sm" onDismiss={finish}>
    <ModalHeader title={t("notebook.references")} onClose={finish}/>
    <ModalBody>
      <Stack gap="lg">
        {references.length > 0 && <ul className="notebook-reference-list" aria-label={t("notebook.references")}>
          {references.map(reference => {
            const shown = text(reference, doc);
            return <li key={reference.key}>
              <ReferenceIcon row={reference}/>
              <span className="notebook-reference-text"><span>{shown.name}</span><small>{shown.place}</small></span>
              <IconButton tone="danger" size="sm" label={t("notebook.referenceRemove")} onClick={() => remove(reference.key)}><Trash2 size={16}/></IconButton>
            </li>;
          })}
        </ul>}
        {copied && <Button tone="secondary" onClick={() => add(copied.row)}><MapPin size={16}/>{t("notebook.pastePlace")}</Button>}
        <form onSubmit={event => { event.preventDefault(); addUrl(url); }}>
          <Inline gap="sm" wrap={false}>
            <TextField aria-label={t("notebook.referenceUrl")} placeholder="https://" inputMode="url" enterKeyHint="done" value={url}
              aria-invalid={wrong || undefined} onChange={event => { setUrl(event.target.value); setWrong(false); }}/>
            <IconButton tone="ghost" label={t("notebook.pasteLink")} onClick={() => void paste()}><ClipboardPaste size={16}/></IconButton>
            <Button type="submit" tone="secondary" disabled={!url.trim()}>{t("notebook.referenceAdd")}</Button>
          </Inline>
        </form>
        <form onSubmit={event => { event.preventDefault(); addBook(); }}>
          <Stack gap="sm">
            <TextField aria-label={t("notebook.referenceBookTitle")} placeholder={t("notebook.referenceBookTitle")} value={book.title}
              onChange={event => setBook({ ...book, title: event.target.value })}/>
            <Inline gap="sm" wrap={false}>
              <TextField aria-label={t("notebook.referencePage")} placeholder={t("notebook.referencePage")} value={book.page}
                onChange={event => setBook({ ...book, page: event.target.value })}/>
              <TextField aria-label={t("notebook.referenceProblem")} placeholder={t("notebook.referenceProblem")} value={book.problem}
                onChange={event => setBook({ ...book, problem: event.target.value })}/>
              <Button type="submit" tone="secondary" disabled={!book.title.trim()}>{t("notebook.referenceAdd")}</Button>
            </Inline>
          </Stack>
        </form>
      </Stack>
    </ModalBody>
  </ModalFrame>;
}
