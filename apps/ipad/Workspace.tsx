import { useEffect, useState } from "react";
import {
  ArrowDownWideNarrow, AtSign, Bookmark, BookmarkMinus, BookmarkPlus, ChevronRight, Cloud, CloudDownload, Copy, FileDown, FileText, Folder,
  FolderInput, FolderPlus, FolderSync, MessageSquare, MoreHorizontal, PanelLeft, Pencil, PenLine, Plus, Tablet, Trash2, X,
} from "lucide-react";
import { Button, IconButton } from "@/components/ui/Button";
import { SearchField } from "@/components/ui/SearchField";
import { Menu, MenuContent, MenuItem, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuSub, MenuSubContent, MenuSubTrigger, MenuTrigger } from "@/components/ui/Menu";
import { ModalBody, ModalFrame, ModalHeader } from "@/components/ui/Modal";
import { TextField } from "@/components/ui/TextField";
import { Inline, Stack } from "@/components/ui/layout";
import { NoteMark } from "./NoteMark";
import { WorkspaceConfirmDialog } from "@/components/workspace/WorkspaceConfirmDialog";
import { useWorkspaceViewPreference, type WorkspaceSortKey } from "@/lib/workspace-view-preferences";
import { formatDateTime } from "@/components/workspace/workspace-format";
import type { SigmaDocument } from "@/features/document";
import { discussionCounts, type NotebookDiscussion } from "@/components/editor/notebook/comments";
import { sendToTablet } from "@/components/editor/notebook/host";
import { KINDS } from "./CreateDialog";
import type { NewKind } from "./new-note";
import { SharedList, SharedSources } from "./shared/SharedWorkspace";
import type { Shared } from "./shared/useShared";

interface Entry { id:string; name:string; folder:boolean; modified:number; active:boolean; starred:boolean; cloudOnly:boolean; cover?:string }
export interface Listing {
  local:boolean;
  chosen:string;
  cloud:boolean;
  root:string;
  path: { id:string; name:string }[];
  items: Entry[];
}
type Asked = { kind:"folder" } | { kind:"rename" | "remove"; item:Entry };
const send = (operation:"enter"|"default"|"local"|"bookmark"|"duplicate"|"remove"|"move"|"rename", more:{id?:string; to?:string; name?:string} = {}) =>
  sendToTablet({action:"workspace",operation,...more});
const lower = (value:string)=>value.normalize("NFKC").toLocaleLowerCase("ja");

function NameDialog({title,name:initial,confirm,submit,close}:{title:string;name:string;confirm:string;submit(name:string):void;close():void}) {
  const [name,setName] = useState(initial);
  return <ModalFrame open size="sm" onDismiss={close}>
    <ModalHeader title={title} onClose={close}/>
    <ModalBody><form onSubmit={event=>{ event.preventDefault(); if (name.trim()) { submit(name.trim()); close(); } }}>
      <Stack gap="lg">
        <TextField data-modal-initial-focus aria-label="名前" enterKeyHint="done" value={name} onFocus={event=>event.target.select()} onChange={event=>setName(event.target.value)}/>
        <Inline justify="end" gap="sm">
          <Button tone="secondary" onClick={close}>キャンセル</Button>
          <Button type="submit" tone="primary" disabled={!name.trim()}>{confirm}</Button>
        </Inline>
      </Stack>
    </form></ModalBody>
  </ModalFrame>;
}

export function Workspace({ data, back, note, create, shared, sharedView=false, showShared }: {data:Listing; back?():void; note?:SigmaDocument; create(kind?:NewKind):void;
  shared?:Shared; sharedView?:boolean; showShared?(shown:boolean):void}) {
  const counts = discussionCounts(note?.comments);
  function openDiscussion(filter: NotebookDiscussion) {
    if (!back) return;
    back();
    requestAnimationFrame(()=>window.dispatchEvent(new CustomEvent("sigma-notebook-comments",{detail:filter})));
  }
  const [query, search] = useState("");
  const [bookmarks, setBookmarks] = useState(false);
  const [view, setView] = useWorkspaceViewPreference();
  const [asked, ask] = useState<Asked>();
  const localName = "このiPad内";
  const rootName = data.local ? localName : data.cloud ? "iCloud Drive" : data.chosen;
  const path = [{id:data.root,name:rootName},...data.path];
  const place = path[path.length-1];
  const needle = lower(query.trim());
  const shown = data.items.filter(item=>(!bookmarks || item.starred) && lower(item.name).includes(needle)).sort((a,b)=>{
    const byName = a.name.localeCompare(b.name,"ja",{numeric:true});
    return view.sortKey==="name" ? byName : b.modified-a.modified || byName;
  });
  const folders = shown.filter(item=>item.folder), notes = shown.filter(item=>!item.folder);
  // A folder which was opened starts with everything in it.
  useEffect(()=>{ search(""); setBookmarks(false); },[place.name,data.local]);

  // The bookmarks are a view of the same folder. Its place shows everything in it again.
  const source = (name:string, Icon:typeof Folder, onClick:()=>void, active=false) =>
    <Button tone="ghost" aria-pressed={active} onClick={()=>{ setBookmarks(false); onClick(); }}><Icon size={19}/><span>{name}</span></Button>;
  const open = (item:Entry) => item.active && back ? back() : send("enter",{id:item.id});
  const targets = [
    ...path.slice(0,-1).reverse().map(folder=>({id:folder.id,name:folder.name})),
    ...data.items.filter(item=>item.folder).sort((a,b)=>a.name.localeCompare(b.name,"ja",{numeric:true})),
  ];
  const actions = (item:Entry) => {
    const others = targets.filter(target=>target.id!==item.id);
    return <Menu>
      <MenuTrigger asChild><IconButton className="tablet-item-more" tone="ghost" label={item.name+"の操作"}><MoreHorizontal size={18}/></IconButton></MenuTrigger>
      <MenuContent align="end" className="tablet-menu">
        <MenuItem icon={<Pencil size={16}/>} onSelect={()=>ask({kind:"rename",item})}>名前を変える</MenuItem>
        {!item.folder && <MenuItem icon={<Copy size={16}/>} onSelect={()=>send("duplicate",{id:item.id})}>複製</MenuItem>}
        {others.length>0 && <MenuSub>
          <MenuSubTrigger icon={<FolderInput size={16}/>}>移動</MenuSubTrigger>
          <MenuSubContent className="tablet-menu">
            {others.map(target=><MenuItem key={target.id} icon={<Folder size={16}/>} onSelect={()=>send("move",{id:item.id,to:target.id})}>{target.name}</MenuItem>)}
          </MenuSubContent>
        </MenuSub>}
        <MenuItem icon={item.starred ? <BookmarkMinus size={16}/> : <BookmarkPlus size={16}/>} onSelect={()=>send("bookmark",{id:item.id})}>
          {item.starred ? "ブックマークを外す" : "ブックマークに追加"}</MenuItem>
        <MenuSeparator/>
        <MenuItem danger icon={<Trash2 size={16}/>} onSelect={()=>ask({kind:"remove",item})}>削除</MenuItem>
      </MenuContent>
    </Menu>;
  };

  const toggle = <IconButton label={view.sidebarCollapsed ? "サイドバーを開く" : "サイドバーを閉じる"} tone="ghost"
    onClick={()=>setView({sidebarCollapsed:!view.sidebarCollapsed})}><PanelLeft size={20}/></IconButton>;
  return <div className="tablet-library" data-collapsed={view.sidebarCollapsed} data-notebook-control="">
    <aside aria-label="保存場所" inert={view.sidebarCollapsed}>
      <div className="tablet-brand"><NoteMark size={28}/><strong>sigma note</strong></div>
      {source(localName,Tablet,()=>{ showShared?.(false); send("local"); },data.local && !bookmarks && !sharedView)}
      {data.chosen && source(data.cloud ? "iCloud Drive" : data.chosen,data.cloud ? Cloud : Folder,()=>{ showShared?.(false); send("default"); },!data.local && !bookmarks && !sharedView)}
      {source("保存先を選ぶ",FolderSync,()=>sendToTablet({action:"folder"}))}
      <hr/>
      {source("ブックマーク",Bookmark,()=>{ showShared?.(false); search(""); setBookmarks(!bookmarks || sharedView); },bookmarks && !sharedView)}
      {shared && <SharedSources shared={shared} active={sharedView} show={()=>showShared?.(true)}/>}
      {back && counts.all>0 && <>
        <hr/>
        <h2>編集中のノート</h2>
        {source("コメント "+counts.all,MessageSquare,()=>openDiscussion("all"))}
        {counts.mentions>0 && source("メンション "+counts.mentions,AtSign,()=>openDiscussion("mentions"))}
      </>}
    </aside>
    {sharedView && shared?.account.user ? <main><SharedList shared={shared} toggle={toggle}
      trailing={back && <Button tone="ghost" className="tablet-back" onClick={back}><PenLine size={17}/>編集に戻る</Button>}/></main> : <main>
      <header>
        {toggle}
        <nav aria-label="現在のフォルダ">
          {path.slice(0,-1).map(folder=><div key={folder.id}>
            <Button tone="ghost" onClick={()=>send("enter",{id:folder.id})}>{folder.name}</Button><ChevronRight size={16} aria-hidden="true"/>
          </div>)}
          <h1>{bookmarks ? "ブックマーク" : place.name}</h1>
        </nav>
        {back && <Button tone="ghost" className="tablet-back" onClick={back}><PenLine size={17}/>編集に戻る</Button>}
        <Button tone="secondary" onClick={()=>sendToTablet({action:"open"})}><FileDown size={17}/>読み込む</Button>
        <Button tone="primary" onClick={()=>create()}><Plus size={18}/>新しく作る</Button>
      </header>
      {data.items.length>0 && <div className="tablet-find">
        <SearchField size="lg" aria-label="ノートを検索" placeholder="このフォルダを検索" value={query} onChange={value=>{ search(value); setBookmarks(false); }}/>
        <Menu>
          <MenuTrigger asChild><Button tone="ghost"><ArrowDownWideNarrow size={17}/>{view.sortKey==="name" ? "名前順" : "新しい順"}</Button></MenuTrigger>
          <MenuContent align="end" className="tablet-menu">
            <MenuRadioGroup value={view.sortKey} onValueChange={key=>setView({sortKey:key as WorkspaceSortKey})}>
              <MenuRadioItem value="updatedAt">新しい順</MenuRadioItem>
              <MenuRadioItem value="name">名前順</MenuRadioItem>
            </MenuRadioGroup>
          </MenuContent>
        </Menu>
        <IconButton label="新しいフォルダ" tone="ghost" onClick={()=>ask({kind:"folder"})}><FolderPlus size={19}/></IconButton>
      </div>}
      <div className="tablet-items">
        {folders.length>0 && <div className="tablet-folders">
          {folders.map(item=><div key={item.id} className="tablet-folder">
            <Button tone="ghost" aria-label={item.name} onClick={()=>open(item)}><Folder size={20} fill="currentColor"/><span>{item.name}</span></Button>
            {actions(item)}
          </div>)}
        </div>}
        {notes.length>0 && <div className="tablet-notes">
          {notes.map(item=><article key={item.id} data-active={item.active}>
            <Button tone="ghost" aria-label={item.name} onClick={()=>open(item)}>
              <span className="tablet-cover">{item.cover ? <img key={item.cover} src={item.cover} alt="" draggable={false}/> : <i className="notebook-paper"><FileText size={30} strokeWidth={1.3}/></i>}</span>
              <span className="tablet-note-name">{item.starred && <Bookmark size={14} fill="currentColor"/>}{item.name}{item.cloudOnly && <CloudDownload size={15}/>}</span>
              <time>{item.active ? "編集中" : formatDateTime(new Date(item.modified).toISOString(),"ja")}</time>
            </Button>
            {actions(item)}
          </article>)}
        </div>}
        {!shown.length && (needle || bookmarks
          ? <div className="tablet-empty">
              <strong>{needle ? "「"+query.trim()+"」は見つかりません" : "このフォルダにブックマークはありません"}</strong>
              <Button tone="secondary" onClick={()=>{search("");setBookmarks(false);}}><X size={16}/>すべて表示</Button>
            </div>
          : <div className="tablet-empty tablet-start">
              <strong>最初のノートを作りましょう</strong>
              <div>{KINDS.map(({value,label,hint,icon:Icon})=><Button key={value} tone="secondary" aria-label={label} onClick={()=>create(value)}>
                <Icon size={30} aria-hidden/><b>{label}</b><small>{hint}</small></Button>)}</div>
            </div>)}
      </div>
    </main>}
    {asked?.kind==="folder" && <NameDialog title="新しいフォルダ" name="新しいフォルダ" confirm="作成" close={()=>ask(undefined)}
      submit={name=>sendToTablet({action:"workspace",operation:"create",folder:true,name})}/>}
    {asked?.kind==="rename" && <NameDialog title="名前を変える" name={asked.item.name} confirm="変更" close={()=>ask(undefined)}
      submit={name=>send("rename",{id:asked.item.id,name})}/>}
    {asked?.kind==="remove" && <WorkspaceConfirmDialog title={asked.item.folder ? "フォルダを削除" : "ノートを削除"} itemLabel={asked.item.name} saving={false}
      warning={(asked.item.folder ? "中のノートもまとめて削除します。" : "")+"「ファイル」アプリの「最近削除した項目」から元に戻せます。"}
      onClose={()=>ask(undefined)} onConfirm={()=>{ send("remove",{id:asked.item.id}); ask(undefined); }}/>}
  </div>;
}
