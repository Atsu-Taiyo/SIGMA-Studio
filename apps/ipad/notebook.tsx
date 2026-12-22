import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Toast } from "@/components/ui/Toast";
import { Workspace, type Listing } from "./Workspace";
import { NotebookDialogs } from "./NotebookDialogs";
import { createRoot } from "react-dom/client";
import "../../packages/editor/src/styles.css";
import "./tablet.css";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { CreateDialog } from "./CreateDialog";
import { NoteMark } from "./NoteMark";
import { newDocument, NEW_NOTE, type NewKind } from "./new-note";
import { anchoredOnly, for20, opened, printsTitle } from "./sections";
import { setAppLocale } from "@/lib/i18n";
import { CommentAgentMentionsEnabled } from "@/components/editor/CommentMentionMenu";
import { peopleInNotebook } from "@/components/editor/notebook/comments";
import { notebookHost, sendToTablet } from "@/components/editor/notebook/host";
import type { SigmaDocument } from "@/features/document";
import { useT } from "@/lib/i18n/react";
import { useShared } from "./shared/useShared";
import { forgetWaitingNote, noteOpenedAs } from "@/components/editor/notebook/reference-places";

// Loading the library does not need the editor or the Goodnotes converter.
const EditorShell = lazy(async () => ({ default: (await import("@/components/editor/EditorShell")).EditorShell }));
async function openArchive(event: Event) {
  const converter = await import("./import");
  return converter.openArchive(event);
}

function App() {
  const [library, setLibrary] = useState<Listing>();
  const [status, setStatus] = useState("");
  const [session, setSession] = useState("");
  const [doc, setDoc] = useState<SigmaDocument>();
  const [name, setName] = useState<string>();
  const [error, setError] = useState("");
  const [apart, setApart] = useState<{ from: string; to: string }>();
  const [creating, create] = useState<{ kind?: NewKind }>();
  /** The file is a material of version 2.0, which the desktop app opens as well. */
  const shared = useRef(false);
  const touched = useRef(false);
  /** Something in it was changed by hand. Opening a note alone never writes to its file. */
  const edited = useRef(false);
  const [notice, setNotice] = useState<{ message: string; draft?: string }>();
  const sigma = useShared({ notice: useCallback((message: string, draft?: string) => setNotice({ message, draft }), []) });
  const sigmaRef = useRef(sigma);
  sigmaRef.current = sigma;
  const [sharedView, showShared] = useState(false);
  const t = useT("workspace");
  const visible = !!(library || doc || error);
  useEffect(() => {
    if (visible) sendToTablet({ action: "visible" });
  }, [visible]);
  const loadMembers = useCallback(async ()=>peopleInNotebook(doc?.comments),[doc?.comments]);
  useEffect(() => {
    const load = (event: Event) => {
      // A note of this iPad takes the place of an open shared material, which keeps what was written.
      void sigmaRef.current.close();
      setLibrary(undefined);
      setStatus("");
      try {
        const {json, session, name} = (event as CustomEvent<{json:string;session:string;name?:string}>).detail;
        const file = json ? JSON.parse(json) : undefined;
        const read = file ? opened(parseSigmaDocument(file)) : newDocument(NEW_NOTE);
        shared.current = file?.version === "2.0";
        touched.current = edited.current = false;
        setApart(undefined);
        // The library shows the name of the file, so the note has the same one. What is printed on the paper stays.
        const next = name && name !== read.metadata.title && !printsTitle(read) ? {...read,metadata:{...read.metadata,title:name}} : read;
        setName(name || undefined);
        setSession(session);
        setDoc(next);
        setError("");
      } catch {
        // An older or damaged file is neither changed nor deleted.
        setError("このノートは、この版では開けません。元のファイルはそのまま残っています。");
      }
    };
    const list = (e:Event)=>setLibrary((e as CustomEvent<Listing>).detail);
    // The note asked for is the one open under the shared material.
    const back = ()=>{ void sigmaRef.current.close(); setLibrary(undefined); };
    const message = (e:Event)=>setStatus((e as CustomEvent<string>).detail);
    const clear = ()=>setStatus("");
    const start = ()=>create({});
    const closed = ()=>setDoc(undefined);
    // The writing has a file of its own from now on.
    const separated = (e:Event)=>{
      const names = (e as CustomEvent<{from:string;to:string}>).detail;
      shared.current = false;
      setApart(names);
      setName(names.to);
    };
    const touch = ()=>{ touched.current = true; };
    const touches = ["pointerdown","keydown","beforeinput","paste","drop","sigma-undo","sigma-redo"];
    for (const name of touches) window.addEventListener(name,touch,true);
    window.addEventListener("sigma-separated",separated);
    window.addEventListener("sigma-create",start);
    window.addEventListener("sigma-closed",closed);
    window.addEventListener("sigma-saved",clear);
    window.addEventListener("sigma-status",message);
    window.addEventListener("sigma-workspace",list);
    window.addEventListener("sigma-return",back);
    window.addEventListener("sigma-open", load);
    window.addEventListener("sigma-import", openArchive);
    if (notebookHost()) sendToTablet({ action: "ready" });
    else load(new CustomEvent("sigma-open", { detail: {session:"browser", json:localStorage.getItem("sigma-ipad") ?? ""} }));
    return () => {
      for (const name of touches) window.removeEventListener(name,touch,true);
      window.removeEventListener("sigma-separated",separated);
      window.removeEventListener("sigma-create",start);
      window.removeEventListener("sigma-closed",closed);
      window.removeEventListener("sigma-saved",clear);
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
  // A shared material which was opened from the list is shown at once.
  const openedShared = sigma.opened;
  useEffect(()=>{ if (openedShared) setLibrary(undefined); },[openedShared]);
  const sharedHost = useMemo(() => openedShared && {
    get: (file: string) => openedShared.info.binding.localFileId === file ? openedShared.session : undefined,
    isReadOnly: (file: string) => openedShared.info.binding.localFileId !== file,
  }, [openedShared]);
  const sharedDocument = useMemo(() => openedShared?.renderer.project(), [openedShared]);
  useEffect(()=>{
    const catalog = openedShared && sigma.nodes?.find(node => node.sharedDocumentId === openedShared.info.binding.sharedDocumentId)?.id;
    if (catalog && sharedDocument) noteOpenedAs(`catalog_${catalog}`, sharedDocument.docId);
  },[openedShared, sharedDocument, sigma.nodes]);
  const user = sigma.account.user;
  useEffect(()=>{
    if (!status) return;
    const timer = window.setTimeout(()=>setStatus(""),6000);
    return ()=>window.clearTimeout(timer);
  },[status]);
  /** A material of the desktop app stays readable there: 2.0 for as long as its content allows. */
  const contents = (next: SigmaDocument) => JSON.stringify((shared.current && for20(next)) || next);
  function save(next: SigmaDocument) {
    if (!edited.current) return;
    const plain = shared.current ? for20(next) : undefined, json = JSON.stringify(plain ?? next);
    // Pen strokes need 2.1. They go into a note next to the material, which stays as it is.
    const separate = shared.current && !plain;
    if (notebookHost()) sendToTablet({ action: "save", session, json, ...(separate && { separate }) });
    else localStorage.setItem("sigma-ipad", json);
  }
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
    {doc && !error && !openedShared && <div inert={!!library} className="tablet-editor">
      <Suspense fallback={<div className="tablet-empty" role="status">ノートを開いています</div>}>
        <EditorShell key={session + doc.docId} loadCommentMentionCandidates={loadMembers} embeddedHost={{
          notebook:true, mark:<NoteMark size={32}/>, document:doc, name,
          rename(name) {
            setName(name);
            sendToTablet({action:"workspace",operation:"rename",name});
          },
          onChange(next) {
            if (next === doc) return;
            setDoc(next);
            if (touched.current || !anchoredOnly(next, doc)) edited.current = true;
            save(next);
          },
          onSave:save,
          contents,
        }}/>
      </Suspense>
    </div>}
    {library && <Workspace data={library} create={kind=>create({kind})} note={openedShared ? sharedDocument : error ? undefined : doc}
      back={openedShared || (doc && !error) ? ()=>{setLibrary(undefined);setStatus("");} : undefined}
      shared={sigma} sharedView={sharedView} showShared={showShared}/>}
    {/* What was drawn is kept: nothing went wrong, but what to do next is one press away. */}
    {notice && <Toast kind={notice.draft ? "info" : "error"} onClose={()=>setNotice(undefined)}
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
