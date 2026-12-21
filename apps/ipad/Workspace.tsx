import { useEffect, useState } from "react";
import {
  ArrowDown, ArrowUp, Bookmark, ChevronRight, Cloud, CloudDownload, FilePlus2, FileText,
  AtSign, MessageSquare, Folder, FolderOpen, FolderPlus, FolderSync, PanelLeft, PenLine, Plus, RefreshCw, Tablet, X,
} from "lucide-react";
import { Button, IconButton } from "@/components/ui/Button";
import { SearchField } from "@/components/ui/SearchField";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/components/ui/Menu";
import { SigmaMark } from "@/components/branding/SigmaMark";
import { WorkspaceBookmarkButton } from "@/components/workspace/WorkspaceBookmarkButton";
import { WorkspaceOpenInEditorBadge } from "@/components/workspace/WorkspaceOpenInEditorBadge";
import { WorkspaceCreateDialog, type WorkspaceCreateDialogState } from "@/components/workspace/WorkspaceCreateDialog";
import { useWorkspaceViewPreference, type WorkspaceSortKey } from "@/lib/workspace-view-preferences";
import { formatDateTime } from "@/components/workspace/workspace-format";
import { createBlankDocument } from "@/lib/blank-document";
import type { SigmaDocument } from "@/features/document";
import { discussionCounts, type NotebookDiscussion } from "@/components/editor/notebook/comments";
import { sendToTablet } from "@/components/editor/notebook/host";

interface Entry { id:string; name:string; folder:boolean; modified:number; active:boolean; starred:boolean; cloudOnly:boolean }
export interface Listing {
  local:boolean;
  chosen:string;
  cloud:boolean;
  root:string;
  path: { id:string; name:string }[];
  items: Entry[];
}

export function Workspace({ data, back, note }: {data:Listing; back?:()=>void; note?:SigmaDocument}) {
  const counts = discussionCounts(note?.comments);
  function openDiscussion(filter: NotebookDiscussion) {
    if (!back) return;
    back();
    requestAnimationFrame(()=>window.dispatchEvent(new CustomEvent("sigma-notebook-comments",{detail:filter})));
  }
  const [query, search] = useState("");
  const [bookmarks, setBookmarks] = useState(false);
  const [view, setView] = useWorkspaceViewPreference();
  const [dialog, setDialog] = useState<WorkspaceCreateDialogState>();
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    const reset = () => setSaving(false);
    const complete = () => { setSaving(false); setDialog(undefined); };
    window.addEventListener("sigma-status",reset);
    window.addEventListener("sigma-workspace",complete);
    return () => {
      window.removeEventListener("sigma-status",reset);
      window.removeEventListener("sigma-workspace",complete);
    };
  },[]);
  const localName = "このiPad内";
  const location = data.local ? localName : data.cloud ? "iCloud Drive" : data.chosen;
  const rootName = data.local ? location : data.chosen;
  const path = [{id:data.root,name:rootName},...data.path];
  const current = path[path.length-1];
  const lower = (value:string)=>value.normalize("NFKC").toLocaleLowerCase("ja");
  const needle = lower(query.trim());
  const rows = data.items.filter(row=>(!bookmarks || row.starred) && lower(row.name).includes(needle));
  rows.sort((a,b)=>{
    if (a.folder!==b.folder) return a.folder ? -1 : 1;
    const compare = view.sortKey==="name" ? a.name.localeCompare(b.name,"ja",{numeric:true}) : a.modified-b.modified;
    return (view.sortDirection==="asc" ? compare : -compare) || a.name.localeCompare(b.name,"ja");
  });
  const sort = (key:WorkspaceSortKey,label:string)=>{
    const active = view.sortKey===key;
    const Arrow = view.sortDirection==="asc" ? ArrowUp : ArrowDown;
    return <Button tone="ghost" onClick={()=>setView({sortKey:key, sortDirection:active
      ? view.sortDirection==="asc" ? "desc" : "asc" : key==="name" ? "asc" : "desc"})}>
      {label}{active && <Arrow size={16}/>}
    </Button>;
  };
  const navigate = (operation:"enter"|"default"|"local",id?:string) => {
    setBookmarks(false);
    search("");
    sendToTablet({action:"workspace",operation,...(id && {id})});
  };
  const create = (kind:"folder"|"document") => {
    const base = kind==="folder" ? "新しいフォルダ" : "無題のノート";
    let name=base, n=2;
    while(data.items.some(i=>i.name===name)) name=base+" "+n++;
    setDialog({kind,name,folderId:null});
  };
  const collapsed = view.sidebarCollapsed;
  const place = (name:string, Icon:typeof Folder, onClick:()=>void, active=false) =>
    <Button tone="ghost" aria-label={name} title={name} aria-pressed={active} onClick={onClick}>
      <Icon size={19}/><span>{name}</span>
    </Button>;

  return <div className="tablet-library" data-collapsed={collapsed} data-notebook-control="">
    <header>
      <div className="tablet-brand"><SigmaMark size={32}/><strong>sigma note</strong></div>
      <SearchField size="lg" aria-label="ノートを検索" placeholder="このフォルダを検索" value={query} onChange={value=>{ search(value); setBookmarks(false); }}/>
      <div className="tablet-head-actions">
        <IconButton tone="ghost" label="ファイルを開く" onClick={()=>sendToTablet({action:"open"})}><FolderOpen size={21}/></IconButton>
        {back && <Button tone="secondary" aria-label="編集画面に戻る" onClick={back}><PenLine size={17}/><span>編集に戻る</span></Button>}
      </div>
    </header>
    <aside aria-label="ワークスペース">
      <div className="tablet-new">
        <IconButton label={collapsed ? "サイドバーを開く" : "サイドバーを閉じる"} tone="ghost"
          onClick={()=>setView({sidebarCollapsed:!collapsed})}><PanelLeft size={20}/></IconButton>
        <Menu>
          <MenuTrigger asChild><Button tone="primary" aria-label="新規"><Plus size={18}/><span>新規</span></Button></MenuTrigger>
          <MenuContent align="start" className="tablet-new-menu">
            <MenuItem icon={<FilePlus2 size={17}/>} onSelect={()=>create("document")}>新規ノート</MenuItem>
            <MenuItem icon={<FolderPlus size={17}/>} onSelect={()=>create("folder")}>新規フォルダ</MenuItem>
          </MenuContent>
        </Menu>
      </div>
      {place("ブックマーク",Bookmark,()=>{search("");setBookmarks(!bookmarks);},bookmarks)}
      <hr/>
      {note && back && <>
        <h2 className="tablet-current-note">編集中のノート</h2>
        {place("コメント　"+counts.all,MessageSquare,()=>openDiscussion("all"))}
        {place("メンション　"+counts.mentions,AtSign,()=>openDiscussion("mentions"))}
        <hr/>
      </>}
      <h2>ワークスペース</h2>
      {place(localName,Tablet,()=>navigate("local"),data.local && !bookmarks)}
      {data.chosen && place(data.cloud ? "iCloud Drive" : data.chosen,data.cloud ? Cloud : Folder,()=>navigate("default"),!data.local && !bookmarks)}
      {place("保存先を選択",FolderSync,()=>sendToTablet({action:"folder"}))}
      <hr/>
      <h2>フォルダ</h2>
      <div className="tablet-tree">
        {data.items.filter(i=>i.folder).sort((a,b)=>a.name.localeCompare(b.name,"ja")).map(dir=>
          <div key={dir.id}>{place(dir.name,Folder,()=>navigate("enter",dir.id))}</div>)}
        {!data.items.some(i=>i.folder) && <small>フォルダはありません</small>}
      </div>
    </aside>
    <main>
      <nav aria-label="現在のフォルダ">
        {path.map((item,i)=><div key={item.id}>
          {!!i && <ChevronRight size={16}/>}
          <Button tone="ghost" onClick={()=>navigate("enter",item.id)}>{item.name}</Button>
        </div>)}
        {(bookmarks || needle) && <div><ChevronRight size={16}/><strong>{needle ? "検索結果" : "ブックマーク"}</strong></div>}
        <IconButton label="再読み込み" tone="ghost" onClick={()=>sendToTablet({action:"workspace"})}><RefreshCw size={17}/></IconButton>
      </nav>
      <div className="tablet-table">
        <div className="tablet-row tablet-heading">{sort("name","名前")}{sort("updatedAt","更新日時")}<span>場所</span></div>
        {rows.map(row=><div key={row.id} className="tablet-row" data-active={row.active}>
          <Button aria-label={row.name} className="tablet-row-open" tone="ghost" onClick={()=>row.active && back ? back() : navigate("enter",row.id)}>
            <span>{row.folder ? <Folder size={22} fill="currentColor"/> : <FileText size={21}/>}
              <span>{row.name}</span>{row.active && <WorkspaceOpenInEditorBadge/>}{row.cloudOnly && <CloudDownload size={17}/>}</span>
            <time>{formatDateTime(new Date(row.modified).toISOString(),"ja")}</time>
            <span>{location}</span>
          </Button>
          <WorkspaceBookmarkButton name={row.name} bookmarked={row.starred}
            onToggle={()=>sendToTablet({action:"workspace",operation:"bookmark",id:row.id})}/>
        </div>)}
        {!rows.length && <div className="tablet-empty">
          <FolderOpen size={34}/>
          <strong>{needle ? "一致する項目はありません" : bookmarks ? "このフォルダにブックマークはありません" : "まだノートがありません"}</strong>
          {needle || bookmarks
            ? <Button tone="secondary" onClick={()=>{search("");setBookmarks(false);}}><X size={16}/>一覧に戻る</Button>
            : <Button tone="primary" onClick={()=>create("document")}><Plus size={16}/>ノートを作成</Button>}
        </div>}
      </div>
      <footer>{rows.length} 項目</footer>
    </main>
    {dialog && <WorkspaceCreateDialog dialog={dialog} targetLabel={current.name} documentTitle="新しいノート" folders={[]} saving={saving}
      onClose={()=>setDialog(undefined)} onNameChange={name=>setDialog({...dialog,name})}
      onSubmit={(event,open)=>{
        event.preventDefault();
        const name=dialog.name.trim();
        if (!name || saving) return;
        setSaving(true);
        search("");
        setBookmarks(false);
        sendToTablet({action:"workspace", operation:"create",folder:dialog.kind==="folder",name,open,
          ...(dialog.kind==="document" && {json:JSON.stringify(createBlankDocument(name))})});
      }}/>}
  </div>;
}
