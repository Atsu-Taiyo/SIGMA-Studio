import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { OpenNote, type NoteEvents, type Opened } from "./OpenNote";
import { NoteTabs, type Tab } from "./NoteTabs";
import { Button } from "@/components/ui/Button";
import { Toast } from "@/components/ui/Toast";
import { Workspace, type Listing } from "./Workspace";
import { NotebookDialogs } from "./NotebookDialogs";
import { createRoot } from "react-dom/client";
import "../../packages/editor/src/styles.css";
import "./tablet.css";
import { CreateDialog } from "./CreateDialog";
import { NoteMark } from "./NoteMark";
import type { NewKind } from "./new-note";
import { setAppLocale } from "@/lib/i18n";
import { CommentAgentMentionsEnabled } from "@/components/editor/CommentMentionMenu";
import { notebookHost, sendToTablet } from "@/components/editor/notebook/host";
import { openJournal } from "@/components/editor/notebook/ink-journal";
import type { SigmaDocument } from "@/features/document";
import { useT } from "@/lib/i18n/react";
import { useShared } from "./shared/useShared";

// Loading the library does not need the editor or the Goodnotes converter.
const EditorShell = lazy(async () => ({ default: (await import("@/components/editor/EditorShell")).EditorShell }));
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
  const [creating, create] = useState<{ kind?: NewKind }>();
  const [notice, setNotice] = useState<{ message: string; draft?: string; kind?: "warning" }>();
  const sigma = useShared({ notice: useCallback((message: string, draft?: string) => setNotice({ message, draft }), []) });
  const sigmaRef = useRef(sigma);
  sigmaRef.current = sigma;
  const [sharedView, showShared] = useState(false);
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
      // The open note was changed on another device. That does not take the library or a shared material off the screen.
      if (!detail.again) {
        // A note of this iPad takes the place of an open shared material, which keeps what was written.
        void sigmaRef.current.close();
        setLibrary(undefined);
      }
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
      if (front) setFront(front);
    };
    const list = (e:Event)=>setLibrary((e as CustomEvent<Listing>).detail);
    // The note asked for is the one open under the shared material.
    const back = ()=>{ void sigmaRef.current.close(); setLibrary(undefined); };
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
  // A shared material which was opened from the list is shown at once.
  const openedShared = sigma.opened;
  useEffect(()=>{ if (openedShared) setLibrary(undefined); },[openedShared]);
  const sharedHost = useMemo(() => openedShared && {
    get: (file: string) => openedShared.info.binding.localFileId === file ? openedShared.session : undefined,
    isReadOnly: (file: string) => openedShared.info.binding.localFileId !== file,
  }, [openedShared]);
  const sharedDocument = useMemo(() => openedShared?.renderer.project(), [openedShared]);
  const user = sigma.account.user;
  useEffect(()=>{
    if (!status) return;
    const timer = window.setTimeout(()=>setStatus(""),6000);
    return ()=>window.clearTimeout(timer);
  },[status]);
  const shown = notes.find(note => note.opened.session === front);
  // A note which is not open any more is not counted in the library.
  useEffect(() => { if (!shown) setDoc(undefined); }, [shown]);
  const editing = !!shown && !error && !openedShared;
  return <>
    {error && !library && <div className="tablet-empty" role="alert">{error}
      <Button onClick={()=>sendToTablet({action:"workspace"})}>ノートの一覧へ</Button>
      <Button onClick={()=>sendToTablet({action:"open"})}>別のファイルを開く</Button>
    </div>}
    {openedShared && sharedHost && sharedDocument && user && <div inert={!!library} className="tablet-editor">
      <Suspense fallback={<div className="tablet-empty" role="status">ノートを開いています</div>}>
        <EditorShell key={openedShared.info.binding.sharedDocumentId} sessionHost={sharedHost} loadCommentMentionCandidates={sigma.mentionCandidates}
          commentIdentity={{ userId: user.actorId, name: user.displayName || user.email || user.actorId }}
          embeddedHost={{ notebook:true, mark:<NoteMark size={32}/>, document:sharedDocument, name:openedShared.name, onChange:()=>{}, onSave:()=>openedShared.renderer.flush() }}/>
      </Suspense>
    </div>}
    {editing && tabs.length > 1 && !library && <NoteTabs tabs={tabs} front={front}/>}
    {/* Behind a shared material or a message, the notes keep their screens: coming back shows them as they were left. */}
    {notes.map(note => <OpenNote key={note.key} opened={note.opened} front={!error && !openedShared && note.opened.session === front}
      covered={!!library} events={events}/>)}
    {library && <Workspace data={library} create={kind=>create({kind})} note={openedShared ? sharedDocument : error ? undefined : doc}
      back={openedShared || editing ? ()=>{setLibrary(undefined);setStatus("");} : undefined}
      shared={sigma} sharedView={sharedView} showShared={showShared}/>}
    {/* What was drawn is kept: nothing went wrong, but what to do next is one press away. */}
    {notice && <Toast kind={notice.kind ?? (notice.draft ? "info" : "error")} onClose={()=>setNotice(undefined)}
      action={notice.draft && <Button size="sm" onClick={() => { const id = notice.draft!; setNotice(undefined); void sigma.openDraft(id); }}>{t("ipadShared.openDraft")}</Button>}>{notice.message}</Toast>}
    {/* It stays until it is read: later saves clear the other messages. */}
    {apart && <Toast kind="warning" onClose={()=>setApart(undefined)}>元の「{apart.from}」は変えずに残しています。書き込みは「{apart.to}」に保存しています。</Toast>}
    {status && !apart && <Toast kind="info" onClose={()=>setStatus("")}>{status}</Toast>}
    {creating && <CreateDialog kind={creating.kind} close={()=>create(undefined)}/>}
    <NotebookDialogs account={sigma.account}/>
  </>;
}

setAppLocale("ja");
createRoot(document.getElementById("root")!).render(
  <CommentAgentMentionsEnabled.Provider value={false}><App/></CommentAgentMentionsEnabled.Provider>
);
