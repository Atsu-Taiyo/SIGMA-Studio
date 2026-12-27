import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Button, IconButton, type ButtonProps } from "@/components/ui/Button";
import { Icon, useIconName } from "@/components/ui/Icon";
import { ContextMenu, ContextMenuItem, ContextMenuLabel, ContextMenuSeparator } from "@/components/ui/ContextMenu";
import { EmptyState } from "@/components/ui/EmptyState";
import { ICONS } from "@/components/ui/icons";
import { ProgressBar } from "@/components/ui/ProgressBar";
import { Segmented } from "@/components/ui/Segmented";
import { SwitchField } from "@/components/ui/settings";
import { Toast } from "@/components/ui/Toast";
import type { PageBackground, SigmaDocument } from "@/features/document";
import { getHeadingNumberMap } from "@/lib/heading-numbering";
import { useT } from "@/lib/i18n/react";
import { allInkStrokes } from "@/lib/notebook-ink";
import { buildOutlineNavigation } from "@/lib/outline-navigation";
import { useStableCallback } from "@/lib/react/use-stable-callback";
import { ToolbarPopover } from "../ToolbarPopover";
import { notebookHost } from "./host";
import { NotebookOutline } from "./NotebookOutline";
import { PageOutput, type PaperOutput } from "./PageOutput";
import { PageThumb } from "./PageThumb";
import { PagePictures, type PageEntry, type PagePaper } from "./page-pictures";
import { onPaperPress, onPressOutside, showPages, type PagePanel } from "./page-panel";
import { PaperChoice } from "./PaperPicture";
import { UndoPageOrder } from "./UndoPageOrder";
import { usePageDrag } from "./use-page-drag";
import { ROOM_EASE, ROOM_MS, still } from "./views";

const THUMB_WIDTH = 116;
/** Pages just changed from the list get other numbers. For this long the list stays with them, and does not go to the page seen. */
const SETTLE_MS = 1500;

/** A change of sheets from the list, each one step of undo. The pages on which the text of a sheet goes on are changed with it. */
export type PageEdit =
  | { kind: "move"; ids: ReadonlySet<string>; /** The sheet they go in front of, or none for the end. */ before?: string }
  | { kind: "insert"; id: string }
  | { kind: "duplicate" | "remove"; ids: ReadonlySet<string> }
  | { kind: "paper"; ids: ReadonlySet<string>; background: PageBackground }
  /** It goes on from the sheet before it, or is parted at the block which is written in. */
  | { kind: "merge" | "split"; id: string };

interface Pages {
  canvas: HTMLElement; doc: SigmaDocument;
  /** The same note with sections (`convertToSections`). */
  paged: SigmaDocument;
  count: number; current: number;
  go(page: number, behavior?: ScrollBehavior): void;
  /** The pages which have a bookmark, by their keys (`use-bookmarks.ts`). */
  bookmarks: ReadonlyMap<string, unknown>;
  /** Puts a bookmark on the page with this key, or takes it away. */
  mark(key: string): void;
  /** Of the problems only some parts are on the paper, and `hidden` with the others. The pages can then be seen, and no more than added to. */
  partial?: boolean;
  hidden?: ReadonlySet<string>;
  /**
   * What the menu of a page has on the PC besides, where the keyboard opens it as well: one place on, and sheets joined and
   * parted. `splits`: the sheet in which the block that is written in can begin a new one. The headings and the problems are
   * not listed here then: they have a list of their own beside the paper.
   */
  pc?: { splits?: string };
  /** A heading was pressed, and the paper is there. */
  went(): void;
  /** A new page after the one seen now. */
  add?(): void;
  /** The press on the paper which goes on now has ended something here. It does nothing else there. */
  spent(): void;
  /** Whether the note changed. */
  edit(action: PageEdit): boolean | void;
  undo(): void;
}

/**
 * The list of pages at the left of the paper, two in a row. Beside the paper it takes its room and the paper goes on
 * being written on; over it, a press outside closes it. Closed, it is kept as it was left, and does nothing.
 */
export const PageSidebar = memo(function PageSidebar({ panel, ...pages }: Pages & { panel: PagePanel }) {
  const t = useT("editor");
  const { open, form } = panel, { canvas, spent } = pages;
  const close = useStableCallback(() => { spent(); showPages(false); });
  const side = useRef<HTMLElement>(null);
  const [used, use] = useState(open);
  if (open && !used) use(true);
  const before = useRef<PagePanel>(undefined);
  useLayoutEffect(() => {
    const el = side.current!, was = before.current;
    before.current = panel;
    if (!was || was.form !== panel.form || was.open === panel.open || still()) return;
    const away = { transform: "translateX(-100%)" }, here = { transform: "none" };
    // Closed, it is seen until it has gone.
    el.toggleAttribute("data-leaving", !panel.open);
    const glide = el.animate(panel.open ? [away, here] : [here, away], { duration: ROOM_MS, easing: ROOM_EASE });
    const end = () => el.removeAttribute("data-leaving");
    glide.onfinish = end;
    return () => { end(); glide.cancel(); };
  }, [panel]);
  useEffect(() => open && form === "over" ? onPaperPress(canvas, close) : undefined, [open, form, canvas, close]);
  return <aside ref={side} className="notebook-side" data-form={form} data-open={open || undefined} inert={!open} aria-label={t("notebook.panel")} data-notebook-control=""
    onKeyDown={e => { if (e.key === "Escape" && form === "over" && e.currentTarget.contains(e.target as Node)) close(); }}>
    {used && <PageGrid {...pages} open={open}/>}
  </aside>;
}, (before, after) => !before.panel.open && !after.panel.open && before.panel.form === after.panel.form);

/** One page in the list: its picture (`children`) over its number, and beside that its bookmark. */
function PageCell({ page, current, marked, children, ...props }: Omit<ButtonProps, "children" | "tone"> & { page: number; current: boolean; marked: boolean; children: ReactNode }) {
  const t = useT("editor");
  return <div className="notebook-cell">
    <Button tone="ghost" {...props} aria-current={current ? "page" : undefined} aria-label={t("notebook.page", { value: page })}>
      {children}
      <span>{page}</span>
    </Button>
    {/* Pages which are being chosen only show it. */}
    <IconButton className="notebook-mark" size="xs" tone="ghost" label={t(marked ? "notebook.bookmark.remove" : "notebook.bookmark.add", { value: page })}
      aria-pressed={marked} disabled={props["aria-pressed"] !== undefined}><Icon name="bookmark" size={14} filled={marked}/></IconButton>
  </div>;
}

const Cell = memo(function Cell({ index, count, entry, current, marked, chosen, pictures, paper }: {
  index: number; count: number; entry: PageEntry; current: boolean; marked: boolean; chosen?: boolean; pictures: PagePictures; paper: PagePaper;
}) {
  const subscribe = useCallback((notify: () => void) => pictures.subscribePicture(entry.key, notify), [pictures, entry.key]);
  const get = () => pictures.picture(entry.key);
  const look = useSyncExternalStore(subscribe, get, get);
  return <PageCell page={index + 1} current={current} marked={marked} data-index={index} data-key={entry.key} data-sheet={entry.id} aria-pressed={chosen}>
    <PageThumb look={look} page={index} count={count} width={THUMB_WIDTH} background={entry.background} paper={paper}>
      {chosen !== undefined && <span className="notebook-page-tick">{chosen && <Icon name="check" size={14}/>}</span>}
    </PageThumb>
  </PageCell>;
});

/** The sheets of these pages, each once. */
const sheetsOf = (pages: readonly PageEntry[]) => [...new Set(pages.flatMap(({ id }) => id ? [id] : []))];

/** What is listed, and what it is called: all pages, those with a bookmark, or the headings and the problems. */
const LISTS = { pages: "notebook.pages", bookmarks: "notebook.bookmark.title", headings: "notebook.headings" } as const;
type List = keyof typeof LISTS;

function PageGrid({ canvas, doc, paged, count, partial, hidden, current, open, go, bookmarks, mark, pc, went, add, spent, edit, undo }: Pages & { open: boolean }) {
  const t = useT("editor"), chrome = useT("chrome"), nameOf = useIconName();
  const list = useRef<HTMLDivElement>(null);
  const [pictures, renew] = useState(() => new PagePictures(canvas, { doc, paged, count, partial, hidden }));
  if (pictures.canvas !== canvas) renew(new PagePictures(canvas, { doc, paged, count, partial, hidden }));
  useEffect(() => pictures.watch(), [pictures]);
  const [listed, setListed] = useState<List>("pages"), seesPages = open && listed !== "headings";
  useLayoutEffect(() => {
    const root = list.current, stack = canvas.closest(".page-stack");
    if (!seesPages || !root || !stack) return;
    // WebKit needs the separate layers while scrolling, but keeping them freezes the
    // raster resolution of the paper when the user zooms in.
    let timer = 0;
    const release = () => stack.removeAttribute("data-page-list-scrolling");
    const scroll = () => {
      if (!stack.hasAttribute("data-page-list-scrolling")) stack.setAttribute("data-page-list-scrolling", "");
      window.clearTimeout(timer);
      timer = window.setTimeout(release, 160);
    };
    root.addEventListener("scroll", scroll, { passive: true });
    return () => {
      root.removeEventListener("scroll", scroll);
      window.clearTimeout(timer);
      release();
    };
  }, [canvas, seesPages]);
  useEffect(() => seesPages ? pictures.start() : undefined, [seesPages, pictures]);
  useLayoutEffect(() => pictures.update({ doc, paged, count, partial, hidden }, current - 1), [pictures, doc, paged, count, partial, hidden, current]);
  const { pages, editable: changeable, paper } = useSyncExternalStore(pictures.subscribe, pictures.get, pictures.get);
  /** The pages which are listed, with their places in the note. Only all of them, in their order, are changed here. */
  const cells = pages.flatMap((entry, index) => listed === "bookmarks" && !bookmarks.has(entry.key) ? [] : [{ entry, index }]);
  const editable = changeable && listed === "pages";
  /** The headings and the problems which are on the paper, while these are listed. */
  const headings = useMemo(() => listed === "headings" ? buildOutlineNavigation(doc, {
    t, headingNumbers: getHeadingNumberMap(doc.content, doc.metadata.headingNumbering), boxes: true,
  }).filter(({ box }) => !box || !hidden?.has(box.id)) : [], [listed, doc, hidden, t]);

  const [choice, choose] = useState<ReadonlySet<string>>();
  const [menu, showMenu] = useState<{ id: string; x: number; y: number }>();
  /** The pages whose paper is being chosen, and what the choices open beside. */
  const [papers, showPapers] = useState<ReadonlySet<string>>();
  const anchor = useRef<HTMLElement>(null);
  const [output, exportPages] = useState<PaperOutput>();
  /** Taped words stay hidden on the pages which go out, or the tape is left out of them. */
  const [withoutTape, leaveTapeOut] = useState(false);
  const [failed, fail] = useState(false);
  /** How often pages went to another place. */
  const [moves, setMoves] = useState(0);
  const sight = open && listed, [was, setWas] = useState(sight);
  if (was !== sight) { setWas(sight); choose(undefined); showMenu(undefined); showPapers(undefined); setMoves(0); }
  useEffect(() => menu || papers ? onPaperPress(canvas, () => { showMenu(undefined); showPapers(undefined); }) : undefined, [menu, papers, canvas]);
  const selecting = editable && !!choice;
  /** Those chosen which are still there, in the order they have now. */
  const chosen = selecting ? sheetsOf(pages.filter(({ id }) => id && choice.has(id))) : [];
  const ended = useStableCallback(spent);
  // Choosing ends with a press anywhere else, or with Escape.
  useEffect(() => {
    if (!selecting || papers) return;
    const escape = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); choose(undefined); } };
    const forget = onPressOutside(canvas, list.current!.parentElement!, () => { ended(); choose(undefined); });
    document.addEventListener("keydown", escape, true);
    return () => { forget(); document.removeEventListener("keydown", escape, true); };
  }, [selecting, papers, canvas, ended]);

  /** Scrolls no further than it takes to see the page. One which is not listed lies behind the last one before it, or in front of them all. */
  const reveal = (index: number, middle = false) => {
    const root = list.current!, all = [...root.querySelectorAll<HTMLElement>("[data-index]")];
    const cell = (all.findLast(el => Number(el.dataset.index) <= index) ?? all[0])?.parentElement;
    if (!cell || !root.clientHeight) return;
    const above = cell.offsetTop, below = above + cell.offsetHeight - root.clientHeight;
    const to = middle ? (above + below) / 2 : above < root.scrollTop ? above : below > root.scrollTop ? below : root.scrollTop;
    if (Math.abs(to - root.scrollTop) < 1) return;
    root.scrollTo({ top: to, behavior: middle || still() || Math.abs(to - root.scrollTop) > root.clientHeight ? "instant" : "smooth" });
  };
  const seen = useRef<{ sight: typeof sight; current: number }>(undefined), edited = useRef(-Infinity);
  useLayoutEffect(() => {
    const last = seen.current;
    seen.current = { sight, current };
    if (!seesPages) return;
    if (last?.sight !== sight) reveal(current - 1, true);
    // The page seen on the paper stays in sight. Else the list stays where the hand left it.
    else if (last.current !== current && performance.now() - edited.current > SETTLE_MS) reveal(current - 1);
  }, [sight, seesPages, current]);
  /** The page a change is seen at, once the paper has it. */
  const seek = useRef<{ id: string; next: boolean }>(undefined);
  useLayoutEffect(() => {
    const { id, next } = seek.current ?? {}, at = id ? next ? pages.findLastIndex(page => page.id === id) + 1 : pages.findIndex(page => page.id === id) : -1;
    if (at < Number(!!next)) return;
    seek.current = undefined;
    reveal(Math.min(at, pages.length - 1));
  }, [pages]);

  const keys = cells.map(({ entry }) => entry.key).join();
  useLayoutEffect(() => {
    const root = list.current!, wanted = new Set<string>();
    const observer = new IntersectionObserver(entries => {
      for (const { target, isIntersecting } of entries) {
        const key = (target as HTMLElement).dataset.key!;
        if (isIntersecting) wanted.add(key); else wanted.delete(key);
      }
      pictures.want(wanted);
    }, { root, rootMargin: "160px 0px" });
    for (const cell of root.querySelectorAll("[data-key]")) observer.observe(cell);
    return () => observer.disconnect();
  }, [keys, pictures]);

  const cellOf = (id: string) => list.current!.querySelector<HTMLElement>(`[data-sheet="${CSS.escape(id)}"]`);
  const act = useStableCallback((action: PageEdit, at?: { id: string; next: boolean }) => {
    seek.current = at;
    edited.current = performance.now();
    choose(undefined);
    return edit(action);
  });
  const duplicate = (ids: string[]) => act({ kind: "duplicate", ids: new Set(ids) }, { id: ids.at(-1)!, next: true });
  const remove = (ids: string[]) => act({ kind: "remove", ids: new Set(ids) });
  /** Puts sheets in front of the sheet `before`, or at the end, and offers the way back. */
  const move = (ids: ReadonlySet<string>, before?: string) => {
    if (!act({ kind: "move", ids, before })) return;
    setMoves(moves + 1);
    // The pages which stay in front of them. The list has as many as before, and the place is there already.
    const others = pages.filter(({ id }) => !ids.has(id!));
    reveal(before ? others.findIndex(({ id }) => id === before) : others.length);
  };
  /** Whether other pages stay without these. A note is deleted as a whole on the home screen only. */
  const leaves = (ids: readonly string[]) => sheetsOf(pages).length > ids.length;
  const send = (ids: string[], format: PaperOutput["format"]) => {
    fail(false);
    exportPages({ doc, count, format, pages: pages.flatMap(({ id }, i) => id && ids.includes(id) ? [i] : []) });
  };
  const paperOf = (ids: ReadonlySet<string>) => {
    const kinds = new Set(pages.flatMap(({ id, background }) => id && ids.has(id) ? [background ?? "none"] : []));
    return kinds.size === 1 ? [...kinds][0] : "mixed";
  };
  usePageDrag(list, {
    enabled: editable && !output,
    // In a narrow window the menu has room beside neither side of the finger.
    menu: (id, x = 0, y = 0) => showMenu(id && !selecting ? { id, x: Math.min(x, innerWidth - 216), y } : undefined),
    carried: id => new Set(chosen.includes(id) ? chosen : [id]),
    drop: move,
  });
  function press(event: ReactMouseEvent) {
    const cell = event.target instanceof Element ? event.target.closest(".notebook-cell")?.querySelector<HTMLElement>("[data-index]") : null;
    if (!cell) return;
    if (!cell.contains(event.target as Element)) { if (!selecting) mark(cell.dataset.key!); return; }
    const page = Number(cell.dataset.index) + 1, id = cell.dataset.sheet;
    // Turning to the next page is seen. To a page far away the paper goes at once, without passing all between.
    if (!selecting || !id) { go(page, still() || Math.abs(page - current) > 1 ? "instant" : "smooth"); return; }
    const next = new Set(chosen);
    if (!next.delete(id)) next.add(id);
    choose(next);
  }

  const total = paper.layout?.header?.enabled || paper.layout?.footer?.enabled ? pages.length : 0;
  const inApp = !!notebookHost(), none = !chosen.length;
  const tape = inApp && (selecting || menu) && allInkStrokes(doc).some(({ brush }) => brush === "tape")
    && <SwitchField className="notebook-tape" label={chrome("transfer.output.withoutTape")} checked={withoutTape} disabled={!!output} onCheckedChange={leaveTapeOut}/>;
  const held = menu ? pages.flatMap(({ id }, i) => id === menu.id ? [i + 1] : []) : [];
  const heldLabel = held.length > 1 ? t("notebook.pageRange", { from: held[0], to: held[held.length - 1] }) : t("notebook.page", { value: held[0] ?? 0 });
  /** The sheets in their order, and where the one is whose menu is open. */
  const order = menu ? sheetsOf(pages) : [], at = order.indexOf(menu?.id ?? "");
  return <>
    <header>
      <div>
        <Segmented fill role="group" aria-label={t("notebook.panel")}>
          {(Object.keys(LISTS) as List[]).filter(name => name !== "headings" || !pc).map(name =>
            <button key={name} type="button" aria-pressed={name === listed} onClick={() => setListed(name)}>{t(LISTS[name])}</button>)}
        </Segmented>
        <IconButton tone="ghost" label={t(selecting ? "notebook.clear" : "aria.closePageList")} onClick={() => { if (selecting) choose(undefined); else showPages(false); }}><Icon name="close" size={18}/></IconButton>
      </div>
      {(editable || (partial && add && listed === "pages")) && <div>
        {selecting ? <strong aria-live="polite">{t("notebook.selectedPages", { value: pages.filter(({ id }) => chosen.includes(id!)).length })}</strong> : <>
          {add && <Button tone="ghost" onClick={add}><Icon name="addPage" size={18}/>{nameOf("addPage")}</Button>}
          {editable && <Button tone="ghost" onClick={() => choose(new Set())}>{t("notebook.selectPage")}</Button>}
        </>}
      </div>}
    </header>
    {listed === "headings" && open && (headings.length ? <NotebookOutline items={headings} canvas={canvas} went={went}/>
      : <EmptyState className="notebook-none" icon={ICONS.outline.picture} message={t("outline.empty")} detail={t("outline.emptyHint")}/>)}
    {listed === "bookmarks" && !cells.length && <EmptyState className="notebook-none" icon={ICONS.bookmark.picture} message={t("notebook.bookmark.empty")} detail={t("notebook.bookmark.emptyHint")}/>}
    <div className="notebook-thumbs" ref={list} onClick={press} hidden={listed === "headings" || !cells.length}>
      {cells.map(({ entry, index }) => <Cell key={entry.key} index={index} count={total} entry={entry} current={index + 1 === current} marked={bookmarks.has(entry.key)}
        chosen={selecting ? choice.has(entry.id!) : undefined} pictures={pictures} paper={paper}/>)}
    </div>
    {moves > 0 && !selecting && listed === "pages" && <UndoPageOrder key={moves} doc={doc} undo={undo}/>}
    {output && <ProgressBar label={chrome("transfer.output.busy")}/>}
    {selecting && tape}
    {selecting && <footer inert={!!output}>
      <Button tone="ghost" disabled={none} onClick={() => duplicate(chosen)}><Icon name="duplicate" size={18}/>{nameOf("duplicate")}</Button>
      <Button tone="ghost" disabled={none} onClick={e => { anchor.current = e.currentTarget; showPapers(new Set(chosen)); }}><Icon name="background" size={18}/>{nameOf("background")}</Button>
      {inApp && <Button tone="ghost" disabled={none} onClick={() => send(chosen, "png")}><Icon name="exportImage" size={18}/>{t("notebook.pageImage")}</Button>}
      {inApp && <Button tone="ghost" disabled={none} onClick={() => send(chosen, "pdf")}><Icon name="exportPdf" size={18}/>PDF</Button>}
      {/* Its place stays, so that the others do not move under the finger. */}
      {leaves(chosen) ? <Button tone="danger" disabled={none} onClick={() => remove(chosen)}><Icon name="delete" size={18}/>{nameOf("delete")}</Button> : <span/>}
    </footer>}
    {menu && <ContextMenu className="tablet-menu" aria-label={heldLabel} point={menu} targetKey={menu.id} onClose={() => showMenu(undefined)}>
      {held.length > 1 && <ContextMenuLabel>{heldLabel}</ContextMenuLabel>}
      <ContextMenuItem icon={<Icon name="addPage"/>} onSelect={() => act({ kind: "insert", id: menu.id }, { id: menu.id, next: true })}>{t("notebook.insertAfter")}</ContextMenuItem>
      <ContextMenuItem icon={<Icon name="duplicate"/>} onSelect={() => duplicate([menu.id])}>{nameOf("duplicate")}</ContextMenuItem>
      <ContextMenuItem icon={<Icon name="background"/>} onSelect={() => { anchor.current = cellOf(menu.id); showPapers(new Set([menu.id])); }}>{nameOf("background")}</ContextMenuItem>
      {inApp && <ContextMenuItem icon={<Icon name="exportImage"/>} onSelect={() => send([menu.id], "png")}>{t("notebook.pageImage")}</ContextMenuItem>}
      {inApp && <ContextMenuItem icon={<Icon name="exportPdf"/>} onSelect={() => send([menu.id], "pdf")}>PDF</ContextMenuItem>}
      {tape}
      <ContextMenuItem icon={<Icon name="select"/>} onSelect={() => choose(new Set([menu.id]))}>{nameOf("select")}</ContextMenuItem>
      {pc && <ContextMenuItem icon={<Icon name="earlier"/>} disabled={at < 1} onSelect={() => move(new Set([menu.id]), order[at - 1])}>{nameOf("earlier")}</ContextMenuItem>}
      {pc && <ContextMenuItem icon={<Icon name="later"/>} disabled={at > order.length - 2} onSelect={() => move(new Set([menu.id]), order[at + 2])}>{nameOf("later")}</ContextMenuItem>}
      {pc && at > 0 && <ContextMenuItem icon={<Icon name="merge"/>} onSelect={() => act({ kind: "merge", id: menu.id })}>{nameOf("merge")}</ContextMenuItem>}
      {pc?.splits === menu.id && <ContextMenuItem icon={<Icon name="split"/>} onSelect={() => act({ kind: "split", id: menu.id })}>{nameOf("split")}</ContextMenuItem>}
      {leaves([menu.id]) && <>
        <ContextMenuSeparator/>
        <ContextMenuItem danger icon={<Icon name="delete"/>} onSelect={() => remove([menu.id])}>{nameOf("delete")}</ContextMenuItem>
      </>}
    </ContextMenu>}
    {papers && <ToolbarPopover open anchorRef={anchor} placement={selecting ? "top" : "right"} zIndex={250} ariaLabel={t("notebook.paper")} onClose={() => showPapers(undefined)}>
      <div className="notebook-pop" data-notebook-control=""><PaperChoice label={t("notebook.paper")} value={paperOf(papers)}
        change={background => edit({ kind: "paper", ids: papers, background })}/></div>
    </ToolbarPopover>}
    {(output || failed) && createPortal(<>
      {output && <PageOutput output={output} omitTape={withoutTape} done={error => { exportPages(undefined); fail(error); }}/>}
      {failed && <Toast kind="error" onClose={() => fail(false)}>{t("notebook.pageOutputFailed")}</Toast>}
    </>, canvas.closest(".app-shell")!)}
  </>;
}
