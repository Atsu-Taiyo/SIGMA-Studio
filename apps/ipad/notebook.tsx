import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { OpenNote, type NoteEvents, type Opened } from "./OpenNote";
import { NoteTabs, type Tab } from "./NoteTabs";
import { Button } from "@/components/ui/Button";
import { Toast } from "@/components/ui/Toast";
import { Workspace, type Listing } from "./Workspace";
import { keepTypedName, RenameDialog, typedName } from "./NameDialogs";
import { NotebookPreferences } from "@/components/editor/notebook/NotebookPreferences";
import { AiAccount } from "./ai/AiSettings";
import { Settings } from "./Settings";
import { NotebookDialogs } from "./NotebookDialogs";
import { createRoot, hydrateRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { APP_READY_EVENT, StartupSplash } from "@/components/StartupSplash";
import { Shimmer } from "@/components/ui/Shimmer";
import { Importing, Loading } from "./Loading";
import { NoteLogo } from "./NoteMark";
import type { ImportProgress } from "./import";
import "../../packages/editor/src/styles.css";
import "./tablet.css";
import "./pages.css";
import { CreateDialog } from "./CreateDialog";
import type { NewKind } from "./new-note";
import { setAppLocale, UI_LOCALE_STORAGE_KEY } from "@/lib/i18n";
import { CommentAgentMentionsEnabled } from "@/components/editor/CommentMentionMenu";
import { notebookHost, sendToTablet } from "@/components/editor/notebook/host";
import { BarTabs } from "@/components/editor/notebook/bar-tabs";
import { LIBRARY_BUTTONS, ToolHints } from "@/components/editor/notebook/ToolHints";
import { openJournal } from "@/components/editor/notebook/ink-journal";
import type { SigmaDocument } from "@/features/document";
import { useT } from "@/lib/i18n/react";
import { sharedScreen, useShared } from "./shared/useShared";
import type { Notice } from "./shared/material";
import { OpenShared } from "./shared/OpenShared";
import { SharedNotices } from "./shared/SharedNotices";
import { SharingDialog } from "./shared/SharingDialog";
import type { NotePlace, SharingItem } from "./shared/sharing";
import { forgetWaitingNote, noteOpenedAs } from "@/components/editor/notebook/reference-places";

// Loading the library does not need the Goodnotes converter.
async function openArchive(event: Event) {
  const converter = await import("./import");
  return converter.openArchive(event);
}

/** `build-web.mjs` drew it into the page, so that it moves before this script has run. */
const splash = document.getElementById("splash");

/** The note in front gets another name, by the way of its own page. */
const renameFront = (name: string) => window.dispatchEvent(new CustomEvent("sigma-rename-note", { detail: name }));

function App() {
  const [library, setLibrary] = useState<Listing>();
  const [status, setStatus] = useState("");
  /** The notes open in tabs which have a screen: the one in front and the one shown before it. */
  const [notes, setNotes] = useState<{ key: string; opened: Opened }[]>([]);
  const [front, setFront] = useState("");
  const frontRef = useRef(front);
  frontRef.current = front;
  const [tabs, setTabs] = useState<Tab[]>([]);
  /** The note in front, as it is now. */
  const [doc, setDoc] = useState<SigmaDocument>();
  const [error, setError] = useState("");
  /** A note or a shared material is on its way to the front. Its editor says when it is there, as when SIGMA Studio starts. */
  const [opening, setOpening] = useState(false);
  const [importing, setImporting] = useState<ImportProgress>();
  /** Nothing has been shown since the page was loaded. */
  const [empty, setEmpty] = useState(!!splash);
  const [apart, setApart] = useState<{ from: string; to: string }>();
  const [renaming, setRenaming] = useState<{ name: string; typed?: string }>();
  const [creating, create] = useState<{ kind?: NewKind }>();
  const [notice, setNotice] = useState<Notice>();
  /** What the sharing dialog is open for, and the material whose sharing has ended while it has a tab. */
  const [sharing, setSharing] = useState<SharingItem>();
  const [ended, setEnded] = useState<string>();
  const sigma = useShared({ notice: setNotice,
    // A shared material which was opened is shown at once, in front of the notes.
    shown: (id: string) => { setFront(sharedScreen(id)); setLibrary(undefined); },
    opening: setOpening,
    ended(id, note) {
      const tab = tabs.find(tab => tab.shared === id);
      if (library) { showShared(sharedView && !note); sendToTablet({ action: "workspace" }); }
      // On the screen, the note which it is now takes its place.
      else if (note) sendToTablet({ action: "reference", operation: "note", id: note });
      else if (tab) sendToTablet({ action: "tabs", operation: "close", id: tab.id });
      setEnded(id);
    } });
  const sigmaRef = useRef(sigma);
  sigmaRef.current = sigma;
  const [sharedView, showShared] = useState(false);
  useEffect(() => {
    const tab = ended && tabs.find(tab => tab.shared === ended);
    if (tab && (library || front && front !== sharedScreen(ended))) sendToTablet({ action: "tabs", operation: "ended", id: tab.id });
  }, [ended, tabs, front, library]);
  /** Where the app has the note now. A listing has new handles each time, and a note which is read again has a new screen. */
  const placeOf = (item: SharingItem): NotePlace => {
    if ("screen" in item) return { session: notes.find(({ key }) => key === item.screen)?.opened.session ?? "" };
    const id = "note" in item ? item.note : "", files = library?.items.filter(({ folder }) => !folder);
    return { id: files?.some(file => file.id === id) ? id : files?.find(({ name }) => name === item.name)?.id ?? id };
  };
  /** What was just done and one press takes back: in the library by the app (`token`), in the note in front its name (`name`). */
  const [undoable, setUndoable] = useState<{ message: string; undo: string } & ({ token: string } | { name: string; doc: string })>();
  const takingBack = useRef(false);
  useEffect(() => {
    if (!undoable) return;
    const timer = window.setTimeout(() => setUndoable(undefined), 8000);
    return () => window.clearTimeout(timer);
  }, [undoable]);
  const t = useT("workspace");
  const visible = !!(library || notes.length || error);
  useEffect(() => {
    if (!visible) return;
    sendToTablet({ action: "visible" });
    setEmpty(false);
  }, [visible]);
  const over = !!(library || error || importing) && !opening;
  useEffect(() => { if (over) window.dispatchEvent(new Event(APP_READY_EVENT)); }, [over]);
  useEffect(() => {
    // At once, before the work of opening keeps the page busy.
    const loading = (event: Event) => flushSync(() => setOpening((event as CustomEvent<boolean>).detail));
    const there = () => setOpening(false);
    const progress = (event: Event) => { const { detail } = event as CustomEvent<ImportProgress>; setImporting(detail.name ? detail : undefined); };
    window.addEventListener("sigma-loading", loading);
    window.addEventListener(APP_READY_EVENT, there);
    window.addEventListener("sigma-import-progress", progress);
    return () => {
      window.removeEventListener("sigma-loading", loading);
      window.removeEventListener(APP_READY_EVENT, there);
      window.removeEventListener("sigma-import-progress", progress);
    };
  }, []);
  const events = useMemo<NoteEvents>(() => ({
    status: setStatus,
    warn: message => setNotice({ kind: "warning", message }),
    apart: setApart,
    error: message => { setError(message); setOpening(false); },
    changed: setDoc,
  }), []);
  useEffect(() => {
    const load = (event: Event) => {
      const detail = (event as CustomEvent<Opened>).detail;
      // Strokes written before a crash, which the file does not have yet, go back in when the note is on the screen.
      // At once: what the app sends next for this screen may come before the screen is drawn.
      openJournal(detail.session, detail.ink);
      // The open note was changed on another device. That does not take the library off the screen.
      if (!detail.again) setLibrary(undefined);
      setStatus("");
      setError("");
      // Read again: the same screen goes on with what the file has now. Without a word which one, the one in front.
      const replaces = detail.replaces || (detail.again ? frontRef.current : "");
      setNotes(notes => {
        const at = replaces ? notes.findIndex(note => note.opened.session === replaces) : -1;
        if (at >= 0) return notes.map((note, i) => i === at ? { key: note.key, opened: detail } : note);
        // Another note: the one which stays open in a tab behind keeps its screen.
        return [...notes.filter(note => note.opened.session === detail.keep), { key: detail.session, opened: detail }];
      });
      if (!replaces) setFront(detail.session);
      else setFront(front => front === replaces ? detail.session : front);
    };
    // The tabs, and which screens are kept. A screen which is not kept is let go with what it held.
    const listTabs = (event: Event) => {
      const { tabs, front, live } = (event as CustomEvent<{ tabs: Tab[]; front: string; live: string[] }>).detail;
      setTabs(tabs);
      setNotes(notes => notes.filter(note => live.includes(note.opened.session)));
      sigmaRef.current.keep(live);
      if (front) setFront(front);
    };
    const list = (event: Event) => {
      const { detail } = event as CustomEvent<Listing>;
      // Workspace adds the root itself. Keep only its descendants in the path.
      setLibrary(detail.path[0]?.id === detail.root ? { ...detail, path: detail.path.slice(1) } : detail);
    };
    // The note asked for is the one in front.
    const back = ()=>{ setLibrary(undefined); setOpening(false); };
    const message = (e:Event)=>setStatus((e as CustomEvent<string>).detail);
    const saved = ()=>setStatus("");
    const start = ()=>create({});
    // The file of a note went away. Without a session, the one in front.
    const closed = (e:Event)=>{
      const session = (e as CustomEvent<string | boolean>).detail;
      setNotes(notes => {
        const gone = typeof session === "string" ? session : notes.at(-1)?.opened.session;
        return notes.filter(note => note.opened.session !== gone);
      });
    };
    window.addEventListener("sigma-tabs",listTabs);
    window.addEventListener("sigma-create",start);
    window.addEventListener("sigma-closed",closed);
    window.addEventListener("sigma-saved",saved);
    window.addEventListener("sigma-status",message);
    window.addEventListener("sigma-workspace",list);
    window.addEventListener("sigma-return",back);
    window.addEventListener("sigma-open", load);
    window.addEventListener("sigma-import", openArchive);
    if (notebookHost()) sendToTablet({ action: "ready" });
    else load(new CustomEvent("sigma-open", { detail: {session:"browser", json:localStorage.getItem("sigma-ipad") ?? ""} }));
    return () => {
      window.removeEventListener("sigma-tabs",listTabs);
      window.removeEventListener("sigma-create",start);
      window.removeEventListener("sigma-closed",closed);
      window.removeEventListener("sigma-saved",saved);
      window.removeEventListener("sigma-status",message);
      window.removeEventListener("sigma-workspace",list);
      window.removeEventListener("sigma-return",back);
      window.removeEventListener("sigma-open", load);
      window.removeEventListener("sigma-import",openArchive);
    };
  }, []);
  useEffect(()=>{
    const changed=()=>{ if(library) sendToTablet({action:"workspace",operation:"default"}); };
    window.addEventListener("sigma-location",changed);
    return ()=>window.removeEventListener("sigma-location",changed);
  },[library]);
  // The app opens the keyboard with the letters of English for a formula.
  useEffect(()=>{
    let formula = false;
    const focused = (event: FocusEvent) => {
      const into = event.target instanceof Element && event.target.matches("math-field, .inline-math-tex-field");
      if (into || formula) sendToTablet({ action: "field", formula: into });
      formula = into;
    };
    window.addEventListener("focusin", focused);
    return () => window.removeEventListener("focusin", focused);
  },[]);
  // A reference to another note: a note of this iPad by its docId, or a shared one by its number in the catalog.
  useEffect(()=>{
    const openNote = (event: Event) => {
      const { note } = (event as CustomEvent<{ note: string }>).detail;
      const catalog = /^catalog_(.+)$/.exec(note)?.[1];
      if (!catalog) {
        if (notebookHost()) sendToTablet({ action: "reference", operation: "note", id: note });
        else { forgetWaitingNote(note); setStatus("ノートが見つかりません"); }
        return;
      }
      const node = sigmaRef.current.nodes?.find(item => item.id === catalog && item.kind === "document");
      if (!node) { forgetWaitingNote(note); setStatus("ノートが見つかりません"); return; }
      void sigmaRef.current.open(node);
    };
    window.addEventListener("sigma-open-note", openNote);
    return () => window.removeEventListener("sigma-open-note", openNote);
  },[]);
  // The shared material in front, when a tab of one is.
  const sharedFront = front.startsWith("shared:") ? front.slice(7) : undefined;
  useEffect(() => { sigma.show(sharedFront); }, [sigma.show, sharedFront]);
  const openedShared = sigma.opened;
  const sharedDocument = useMemo(() => openedShared?.view.renderer.project(), [openedShared]);
  useEffect(()=>{
    const catalog = openedShared && sigma.nodes?.find(node => node.sharedDocumentId === openedShared.id)?.id;
    if (catalog && sharedDocument) noteOpenedAs(`catalog_${catalog}`, sharedDocument.docId);
  },[openedShared, sharedDocument, sigma.nodes]);
  const user = sigma.account.user, actor = user?.actorId;
  useEffect(()=>{
    if (!status) return;
    const timer = window.setTimeout(()=>setStatus(""),6000);
    return ()=>window.clearTimeout(timer);
  },[status]);
  const shown = notes.find(note => note.opened.session === front);
  // A note which is not open any more is not counted in the library.
  useEffect(() => { if (!shown) setDoc(undefined); }, [shown]);
  const editing = !!shown && !error && !sharedFront;
  const frontNote = openedShared ? sharedDocument : doc, frontDoc = frontNote?.docId;
  useEffect(() => {
    const done = (event: Event) => setUndoable((event as CustomEvent<{ message: string; undo: string; token: string }>).detail);
    // The note in front got another name, from the dialog or on the bar.
    const renamed = (event: Event) => {
      const { from, to } = (event as CustomEvent<{ from: string; to: string }>).detail;
      // The app names the tab of a note after its file. A shared material has none here.
      if (openedShared && actor) sendToTablet({ action: "tabs", operation: "shared", shared: openedShared.id, actor, name: to });
      setUndoable(takingBack.current || !frontDoc ? undefined : { message: "名前を変えました", undo: "前の名前に戻す", name: from, doc: frontDoc });
    };
    window.addEventListener("sigma-undoable", done);
    window.addEventListener("sigma-renamed", renamed);
    return () => { window.removeEventListener("sigma-undoable", done); window.removeEventListener("sigma-renamed", renamed); };
  }, [frontDoc, openedShared, actor]);
  // The note in front gets another name, from the menu of its tab or from "…". Another note in front ends the dialog without
  // a word of it going there. The app or this page went away while a name was typed: the dialog comes back with it when the
  // note is in front again.
  const frontName = openedShared ? sharedDocument?.metadata.title : shown?.opened.name || doc?.metadata.title;
  const nameNow = useRef(frontName);
  nameNow.current = frontName;
  useEffect(() => {
    const typed = frontDoc && typedName(frontDoc);
    setRenaming(typed ? { name: nameNow.current ?? "", typed } : undefined);
    const rename = (event: Event) => setRenaming({ name: (event as CustomEvent<string>).detail });
    window.addEventListener("sigma-rename", rename);
    return () => window.removeEventListener("sigma-rename", rename);
  }, [frontDoc]);
  // Only the tabs of the account signed in now are drawn, even before the app has taken the others away.
  const barTabs = useMemo(() => {
    const listed = tabs.filter(tab => !tab.actor || tab.actor === actor);
    // Without a word of the app about its tabs, the note on the screen is the one there is.
    const open = listed.length || !shown ? listed : [{ id: shown.key, name: shown.opened.name ?? doc?.metadata.title ?? "", session: front }];
    return <NoteTabs tabs={open} front={front} materials={sigma.materials}/>;
  }, [tabs, front, actor, shown, doc?.metadata.title, sigma.materials]);
  return <AiAccount.Provider value={sigma.account}><BarTabs.Provider value={barTabs}>
    {error && !library && <div className="tablet-empty" role="alert">{error}
      <Button onClick={()=>sendToTablet({action:"workspace"})}>ノートの一覧へ</Button>
      <Button onClick={()=>sendToTablet({action:"open"})}>別のファイルを開く</Button>
    </div>}
    {/* Only the materials of the account signed in now: in the moment after another signs in, the last one's are not drawn. */}
    {user && sigma.materials.filter(material => material.actorId === user.actorId).map(material => <OpenShared key={material.id} material={material} user={user}
      front={!error && material === openedShared} covered={!!library} share={name => setSharing({ name, shared: material.id })}/>)}
    {/* Behind a shared material or a message, the notes keep their screens: coming back shows them as they were left. */}
    {notes.map(note => <OpenNote key={note.key} opened={note.opened} front={!error && !sharedFront && note.opened.session === front}
      covered={!!library} events={events} share={sigma.account.configured ? name => setSharing({ name, screen: note.key }) : undefined}/>)}
    {library && <Workspace data={library} create={kind=>create({kind})} note={openedShared ? sharedDocument : error ? undefined : doc}
      back={openedShared || editing ? ()=>{setLibrary(undefined);setStatus("");} : undefined}
      shared={sigma} sharedView={sharedView} showShared={showShared} share={setSharing}/>}
    {library && <ToolHints on={LIBRARY_BUTTONS}/>}
    {/* What was drawn is kept: nothing went wrong, but what to do next is one press away. */}
    {notice && <Toast kind={notice.kind ?? "error"} onClose={()=>setNotice(undefined)} action={(notice.draft || notice.note) && <Button size="sm" onClick={() => {
      setNotice(undefined);
      if (notice.draft) void sigma.openDraft(notice.draft); else sendToTablet({ action: "reference", operation: "note", id: notice.note });
    }}>{t(notice.draft ? "ipadShared.openDraft" : "ipadShared.openNote")}</Button>}>{notice.message}</Toast>}
    {openedShared && !library && !error && <SharedNotices material={openedShared} quiet={!!notice || !!status || !!apart}/>}
    {/* It stays until it is read: later saves clear the other messages. */}
    {apart && <Toast kind="warning" onClose={()=>setApart(undefined)}>元の「{apart.from}」は変えずに残しています。書き込みは「{apart.to}」に保存しています。</Toast>}
    {undoable && ("token" in undoable ? library : !library && undoable.doc === frontDoc) && !status && <Toast kind="success" onClose={() => setUndoable(undefined)}
      action={<Button size="sm" onClick={() => {
        setUndoable(undefined);
        if ("token" in undoable) { sendToTablet({ action: "workspace", operation: "undo", token: undoable.token }); return; }
        takingBack.current = true;
        renameFront(undoable.name);
        takingBack.current = false;
      }}>{undoable.undo}</Button>}>{undoable.message}</Toast>}
    {status && !apart && <Toast kind="info" onClose={()=>setStatus("")}>{status}</Toast>}
    {creating && <CreateDialog kind={creating.kind} close={()=>create(undefined)}/>}
    {renaming && frontDoc && <RenameDialog {...renaming} keep={name => keepTypedName(frontDoc, name)} submit={renameFront} close={() => setRenaming(undefined)}/>}
    {sharing && <SharingDialog item={sharing} shared={sigma} place={placeOf} close={() => setSharing(undefined)}
      moved={() => { showShared(true); sendToTablet({ action: "workspace" }); }}/>}
    <NotebookDialogs account={sigma.account}/>
    <Loading on={opening || empty || !!importing} late={<>
      <Shimmer>{opening ? "ノートを開いています" : "読み込んでいます"}</Shimmer>
      <Button tone="secondary" onClick={() => { sigma.giveUp(); setOpening(false); sendToTablet({ action: "workspace" }); }}>ノートの一覧へ</Button>
    </>}>{importing && <Importing {...importing}/>}</Loading>
  </BarTabs.Provider></AiAccount.Provider>;
}

// Keep the original Japanese default on devices without a choice.
try { setAppLocale(localStorage.getItem(UI_LOCALE_STORAGE_KEY) === "en" ? "en" : "ja"); }
catch { setAppLocale("ja"); }
if (splash) hydrateRoot(splash, <StartupSplash logo={NoteLogo} turnA={!!splash.querySelector(".startup-splash-mark")}/>);
createRoot(document.getElementById("root")!).render(
  <CommentAgentMentionsEnabled.Provider value={false}><NotebookPreferences.Provider value={props => <Settings {...props}/>}><App/></NotebookPreferences.Provider></CommentAgentMentionsEnabled.Provider>
);
