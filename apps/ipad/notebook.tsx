import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Toast } from "@/components/ui/Toast";
import { Workspace, type Listing } from "./Workspace";
import { NotebookDialogs } from "./NotebookDialogs";
import { createRoot } from "react-dom/client";
import "../../packages/editor/src/styles.css";
import "./tablet.css";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { CreateDialog } from "./CreateDialog";
import { newDocument, NEW_NOTE, type NewKind } from "./new-note";
import { setAppLocale } from "@/lib/i18n";
import { CommentAgentMentionsEnabled } from "@/components/editor/CommentMentionMenu";
import { peopleInNotebook } from "@/components/editor/notebook/comments";
import { notebookHost, sendToTablet } from "@/components/editor/notebook/host";
import type { SigmaDocument } from "@/features/document";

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
  const [error, setError] = useState("");
  const [creating, create] = useState<{ kind?: NewKind }>();
  const visible = !!(library || doc || error);
  useEffect(() => {
    if (visible) sendToTablet({ action: "visible" });
  }, [visible]);
  const loadMembers = useCallback(async ()=>peopleInNotebook(doc?.comments),[doc?.comments]);
  useEffect(() => {
    const load = (event: Event) => {
      setLibrary(undefined);
      setStatus("");
      try {
        const {json, session, name} = (event as CustomEvent<{json:string;session:string;name?:string}>).detail;
        const read = json ? parseSigmaDocument(JSON.parse(json)) : newDocument(NEW_NOTE);
        // The library shows the name of the file, so the note has the same one.
        const next = name && name !== read.metadata.title ? {...read,metadata:{...read.metadata,title:name}} : read;
        setSession(session);
        setDoc(next);
        setError("");
      } catch {
        // An older or damaged file is neither changed nor deleted.
        setError("このノートは、この版では開けません。元のファイルはそのまま残っています。");
      }
    };
    const list = (e:Event)=>setLibrary((e as CustomEvent<Listing>).detail);
    const back = ()=>setLibrary(undefined);
    const message = (e:Event)=>setStatus((e as CustomEvent<string>).detail);
    const clear = ()=>setStatus("");
    const start = ()=>create({});
    const closed = ()=>setDoc(undefined);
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
  useEffect(()=>{
    if (!status) return;
    const timer = window.setTimeout(()=>setStatus(""),6000);
    return ()=>window.clearTimeout(timer);
  },[status]);
  function save(next: SigmaDocument) {
    const json = JSON.stringify(next);
    if (notebookHost()) sendToTablet({ action: "save", session, json });
    else localStorage.setItem("sigma-ipad", json);
  }
  return <>
    {error && !library && <div className="tablet-empty" role="alert">{error}
      <Button onClick={()=>sendToTablet({action:"workspace"})}>ノートの一覧へ</Button>
      <Button onClick={()=>sendToTablet({action:"open"})}>別のファイルを開く</Button>
    </div>}
    {doc && !error && <div inert={!!library} className="tablet-editor">
      <Suspense fallback={<div className="tablet-empty" role="status">ノートを開いています</div>}>
        <EditorShell key={session + doc.docId} loadCommentMentionCandidates={loadMembers} embeddedHost={{
          notebook:true, document:doc,
          onChange(next) {
            if (next === doc) return;
            if (next.metadata.title !== doc.metadata.title) sendToTablet({action:"workspace",operation:"rename",name:next.metadata.title});
            setDoc(next);
            save(next);
          },
          onSave:save,
        }}/>
      </Suspense>
    </div>}
    {library && <Workspace data={library} create={kind=>create({kind})} note={error ? undefined : doc} back={doc && !error ? ()=>{setLibrary(undefined);setStatus("");} : undefined}/>}
    {status && <Toast kind="info" onClose={()=>setStatus("")}>{status}</Toast>}
    {creating && <CreateDialog kind={creating.kind} close={()=>create(undefined)}/>}
    <NotebookDialogs/>
  </>;
}

setAppLocale("ja");
createRoot(document.getElementById("root")!).render(
  <CommentAgentMentionsEnabled.Provider value={false}><App/></CommentAgentMentionsEnabled.Provider>
);
