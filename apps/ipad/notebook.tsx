import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { OpenNote, type NoteEvents, type Opened } from "./OpenNote";
import { NoteTabs, type Tab } from "./NoteTabs";
import { Button } from "@/components/ui/Button";
import { Toast } from "@/components/ui/Toast";
import { NameDialog, Workspace, type Listing } from "./Workspace";
import { NotebookPreferences } from "@/components/editor/notebook/NotebookPreferences";
import { AiAccount } from "./ai/AiSettings";
import { Settings } from "./Settings";
import { NotebookDialogs } from "./NotebookDialogs";
import { createRoot } from "react-dom/client";
import "../../packages/editor/src/styles.css";
import "./tablet.css";
import "./pages.css";
import { CreateDialog } from "./CreateDialog";
import type { NewKind } from "./new-note";
import { setAppLocale, UI_LOCALE_STORAGE_KEY } from "@/lib/i18n";
import { CommentAgentMentionsEnabled } from "@/components/editor/CommentMentionMenu";
import { notebookHost, sendToTablet } from "@/components/editor/notebook/host";
import { BarTabs } from "@/components/editor/notebook/bar-tabs";
import { openJournal } from "@/components/editor/notebook/ink-journal";
import type { SigmaDocument } from "@/features/document";
import { useT } from "@/lib/i18n/react";
import { sharedScreen, useShared } from "./shared/useShared";
import type { Notice } from "./shared/material";
import { OpenShared } from "./shared/OpenShared";
import { SharedNotices } from "./shared/SharedNotices";
import { forgetWaitingNote, noteOpenedAs } from "@/components/editor/notebook/reference-places";

// Loading the library does not need the Goodnotes converter.
async function openArchive(event: Event) {
  const converter = await import("./import");
  return converter.openArchive(event);
}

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
  const [apart, setApart] = useState<{ from: string; to: string }>();
  const [renaming, setRenaming] = useState<string>();
  const [creating, create] = useState<{ kind?: NewKind }>();
  const [notice, setNotice] = useState<Notice>();
  const sigma = useShared({ notice: setNotice,
    // A shared material which was opened is shown at once, in front of the notes.
    shown: useCallback((id: string) => { setFront(sharedScreen(id)); setLibrary(undefined); }, []) });
  const sigmaRef = useRef(sigma);
  sigmaRef.current = sigma;
  const [sharedView, showShared] = useState(false);
  /** A move or an import in the library, which one press takes back. */
  const [undoable, setUndoable] = useState<{ message: string; token: string }>();
  useEffect(() => {
    const done = (event: Event) => setUndoable((event as CustomEvent<{ message: string; token: string }>).detail);
    window.addEventListener("sigma-undoable", done);
    return () => window.removeEventListener("sigma-undoable", done);
  }, []);
  useEffect(() => {
    if (!undoable) return;
    const timer = window.setTimeout(() => setUndoable(undefined), 8000);
    return () => window.clearTimeout(timer);
  }, [undoable]);
  const t = useT("workspace");
  const visible = !!(library || notes.length || error);
  useEffect(() => {
    if (visible) sendToTablet({ action: "visible" });
  }, [visible]);
  const events = useMemo<NoteEvents>(() => ({
    status: setStatus,
    warn: message => setNotice({ kind: "warning", message }),
    apart: setApart,
    error: setError,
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
    const back = ()=>setLibrary(undefined);
    const message = (e:Event)=>setStatus((e as CustomEvent<string>).detail);
    const saved = ()=>setStatus("");
    const start = ()=>create({});
    // The note in front gets another name, from the menu of its tab or from "…".
    const rename = (e:Event)=>setRenaming((e as CustomEvent<string>).detail);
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
    window.addEventListener("sigma-rename",rename);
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
      window.removeEventListener("sigma-rename",rename);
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
  const user = sigma.account.user;
  useEffect(()=>{
    if (!status) return;
    const timer = window.setTimeout(()=>setStatus(""),6000);
    return ()=>window.clearTimeout(timer);
  },[status]);
  const shown = notes.find(note => note.opened.session === front);
  // A note which is not open any more is not counted in the library.
  useEffect(() => { if (!shown) setDoc(undefined); }, [shown]);
  const editing = !!shown && !error && !sharedFront;
  // Only the tabs of the account signed in now are drawn, even before the app has taken the others away.
  const actor = user?.actorId;
  const barTabs = useMemo(() => {
    const listed = tabs.filter(tab => !tab.actor || tab.actor === actor);
    // Without a word of the app about its tabs, the note on the screen is the one there is.
    const open = listed.length || !shown ? listed : [{ id: shown.key, name: shown.opened.name ?? doc?.metadata.title ?? "", session: front }];
    return <NoteTabs tabs={open} front={front}/>;
  }, [tabs, front, actor, shown, doc?.metadata.title]);
  return <AiAccount.Provider value={sigma.account}><BarTabs.Provider value={barTabs}>
    {error && !library && <div className="tablet-empty" role="alert">{error}
      <Button onClick={()=>sendToTablet({action:"workspace"})}>ノートの一覧へ</Button>
      <Button onClick={()=>sendToTablet({action:"open"})}>別のファイルを開く</Button>
    </div>}
    {/* Only the materials of the account signed in now: in the moment after another signs in, the last one's are not drawn. */}
    {user && sigma.materials.filter(material => material.actorId === user.actorId).map(material => <OpenShared key={material.id} material={material} user={user}
      front={!error && material === openedShared} covered={!!library} mentions={sigma.mentionCandidates}/>)}
    {/* Behind a shared material or a message, the notes keep their screens: coming back shows them as they were left. */}
    {notes.map(note => <OpenNote key={note.key} opened={note.opened} front={!error && !sharedFront && note.opened.session === front}
      covered={!!library} events={events}/>)}
    {library && <Workspace data={library} create={kind=>create({kind})} note={openedShared ? sharedDocument : error ? undefined : doc}
      back={openedShared || editing ? ()=>{setLibrary(undefined);setStatus("");} : undefined}
      shared={sigma} sharedView={sharedView} showShared={showShared}/>}
    {/* What was drawn is kept: nothing went wrong, but what to do next is one press away. */}
    {notice && <Toast kind={notice.kind ?? "error"} onClose={()=>setNotice(undefined)} action={(notice.draft || notice.note) && <Button size="sm" onClick={() => {
      setNotice(undefined);
      if (notice.draft) void sigma.openDraft(notice.draft); else sendToTablet({ action: "reference", operation: "note", id: notice.note });
    }}>{t(notice.draft ? "ipadShared.openDraft" : "ipadShared.openNote")}</Button>}>{notice.message}</Toast>}
    {openedShared && !library && !error && <SharedNotices material={openedShared} quiet={!!notice || !!status || !!apart}/>}
    {/* It stays until it is read: later saves clear the other messages. */}
    {apart && <Toast kind="warning" onClose={()=>setApart(undefined)}>元の「{apart.from}」は変えずに残しています。書き込みは「{apart.to}」に保存しています。</Toast>}
    {undoable && library && !status && <Toast kind="success" onClose={() => setUndoable(undefined)}
      action={<Button size="sm" onClick={() => { sendToTablet({ action: "workspace", operation: "undo", token: undoable.token }); setUndoable(undefined); }}>取り消す</Button>}>
      {undoable.message}</Toast>}
    {status && !apart && <Toast kind="info" onClose={()=>setStatus("")}>{status}</Toast>}
    {creating && <CreateDialog kind={creating.kind} close={()=>create(undefined)}/>}
    {renaming !== undefined && <NameDialog title="名前を変える" name={renaming} confirm="変更" close={()=>setRenaming(undefined)}
      submit={name=>window.dispatchEvent(new CustomEvent("sigma-rename-note",{detail:name.trim()}))}/>}
    <NotebookDialogs account={sigma.account}/>
  </BarTabs.Provider></AiAccount.Provider>;
}

// Keep the original Japanese default on devices without a choice.
try { setAppLocale(localStorage.getItem(UI_LOCALE_STORAGE_KEY) === "en" ? "en" : "ja"); }
catch { setAppLocale("ja"); }
createRoot(document.getElementById("root")!).render(
  <CommentAgentMentionsEnabled.Provider value={false}><NotebookPreferences.Provider value={props => <Settings {...props}/>}><App/></NotebookPreferences.Provider></CommentAgentMentionsEnabled.Provider>
);
