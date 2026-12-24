import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type RefObject } from "react";
import {
  ArrowLeft, AtSign, Circle, CircleCheck, Bookmark, BookmarkMinus, BookmarkPlus, ChevronRight, Clock3, CloudDownload, LayoutGrid, List, RefreshCw, Users, Copy, Folder,
  FolderInput, MessageSquare, MoreHorizontal, PanelLeft, Pencil, Share2, Tablet, Trash2, X,
} from "lucide-react";
import { Button, IconButton } from "@/components/ui/Button";
import { SearchField } from "@/components/ui/SearchField";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuSub, MenuSubContent, MenuSubTrigger, MenuTrigger } from "@/components/ui/Menu";
import { NoteMark } from "./NoteMark";
import { WorkspaceConfirmDialog } from "@/components/workspace/WorkspaceConfirmDialog";
import { DocumentTextImportDialog } from "@/components/editor/DocumentTextTransferDialog";
import { useWorkspaceViewPreference } from "@/lib/workspace-view-preferences";
import { formatDateTime } from "@/components/workspace/workspace-format";
import type { SigmaDocument } from "@/features/document";
import { discussionCounts, type NotebookDiscussion } from "@/components/editor/notebook/comments";
import { sendToTablet } from "@/components/editor/notebook/host";
import { KINDS } from "./CreateDialog";
import { NewFolderDialog, RenameDialog } from "./NameDialogs";
import type { NewKind } from "./new-note";
import { takeText } from "./read-file";
import { useT } from "@/lib/i18n/react";
import { scrollCovers, WorkspaceCover } from "./WorkspaceCover";
import { AccountMenu } from "./shared/SharedWorkspace";
import type { SharingItem } from "./shared/sharing";
import type { Shared } from "./shared/useShared";
import { callNative } from "./shared/native";
import { sorted, useWorkspaceData, type Item } from "./workspace-data";
import { CreateMenu, SortMenu } from "./WorkspaceMenus";
import { useNarrow } from "./use-narrow";

type Entry = Item;
export interface Listing {
  local:boolean;
  chosen:string;
  cloud:boolean;
  root:string;
  path: { id:string; name:string }[];
  items: Entry[];
}
type Asked = { kind:"folder" | "text" } | { kind:"rename" | "remove"; item:Entry };
const send = (operation:"enter"|"refresh"|"default"|"local"|"bookmark"|"duplicate"|"remove"|"move"|"rename"|"naming", more:{id?:string; ids?:string[]; to?:string; name?:string} = {}) =>
  sendToTablet({action:"workspace",operation,...more});

const box = (rect:DOMRect) => ({x:rect.x,y:rect.y,width:rect.width,height:rect.height});
/**
 * The app drags notes and folders with the system's drag and drop, and needs to know where they are: it asks
 * nothing of the page while a finger rests on one. The places go over again whenever the list moves.
 */
function useDragMap(root:RefObject<HTMLElement|null>, shown:boolean, here:string, selected:Set<string>, data:unknown, layout:string) {
  useLayoutEffect(()=>{
    const element = root.current;
    if (!shown || !element) { sendToTablet({action:"dragmap",items:[]}); return; }
    let frame = 0;
    const scroller = element.querySelector(".tablet-items");
    // Rows do not resize as images load. Translate the last measurement during a fling.
    let measured: { item: HTMLElement; rect: ReturnType<typeof box> }[] = [];
    const measure = ()=>{
      const offset = scroller?.scrollTop ?? 0;
      measured = [...element.querySelectorAll<HTMLElement>("[data-drag-id]")].map(item=>{
        const rect = box(item.getBoundingClientRect());
        rect.y += offset;
        return { item, rect };
      });
    };
    const post = ()=>{
      frame = 0;
      const area = scroller?.getBoundingClientRect(), offset = scroller?.scrollTop ?? 0;
      const items = measured.filter(({rect})=>rect.width>0 && (!area || rect.y+rect.height>offset+area.top && rect.y<offset+area.bottom))
        .map(({item,rect})=>{
          const id = item.dataset.dragId!;
          return {id,kind:item.dataset.dragKind as "note"|"folder"|"crumb",rect:{...rect,y:rect.y-offset},selected:selected.has(id),
            name:item.dataset.dragName ?? "",cover:item.querySelector("img")?.src ?? item.dataset.dragCover ?? ""};
        });
      sendToTablet({action:"dragmap",items,here,area:area ? box(area) : undefined});
    };
    const later = ()=>{ if (!frame) frame = requestAnimationFrame(post); };
    const update = ()=>{ measure(); later(); };
    measure(); post();
    const resize = new ResizeObserver(update);
    resize.observe(scroller ?? element);
    const scroll = (event:Event)=>{ if (event.target!==scroller) measure(); later(); };
    element.addEventListener("scroll",scroll,true);
    // The side bar opens and closes with a short motion.
    element.addEventListener("transitionend",update);
    return ()=>{
      cancelAnimationFrame(frame);
      resize.disconnect();
      element.removeEventListener("scroll",scroll,true);
      element.removeEventListener("transitionend",update);
    };
  },[root,shown,here,selected,data,layout]);
  useEffect(()=>()=>sendToTablet({action:"dragmap",items:[]}),[]);
}
/** What the app says about a drag: which items are in the hand, and where they would land. */
function useDragState() {
  const [lifted,setLifted] = useState<string[]>([]);
  const [target,setTarget] = useState("");
  // The finger which lifted something ends with a click when it lets go in place. Only a new touch is a tap again.
  const carried = useRef(false);
  useEffect(()=>{
    const lift = (event:Event)=>{
      const {lifted} = (event as CustomEvent<{lifted:string[]}>).detail;
      if (lifted.length) carried.current = true;
      setLifted(lifted);
    };
    const drop = (event:Event)=>setTarget((event as CustomEvent<{target:string}>).detail.target);
    window.addEventListener("sigma-drag",lift);
    window.addEventListener("sigma-drop",drop);
    return ()=>{ window.removeEventListener("sigma-drag",lift); window.removeEventListener("sigma-drop",drop); };
  },[]);
  const taps = {
    onPointerDownCapture:()=>{ carried.current = false; },
    onClickCapture:(event:MouseEvent)=>{ if (carried.current) event.stopPropagation(); },
  };
  return {lifted,target,taps};
}

export function Workspace({ data, back, note, create, shared, sharedView=false, showShared, share }: {data:Listing; back?():void; note?:SigmaDocument; create(kind?:NewKind):void;
  shared?:Shared; sharedView?:boolean; showShared?(shown:boolean):void; share?(item:SharingItem):void}) {
  const counts = discussionCounts(note?.comments);
  function openDiscussion(filter: NotebookDiscussion) {
    if (!back) return;
    back();
    requestAnimationFrame(()=>window.dispatchEvent(new CustomEvent("sigma-notebook-comments",{detail:filter})));
  }
  useEffect(()=>()=>{ void callNative("libraryCoverStop").catch(()=>{}); },[]);
  const [query, search] = useState("");
  const t = useT("workspace"), chrome = useT("chrome");
  const [section, setSection] = useState<"folder"|"bookmarks"|"recent">("folder");
  const [list, setList] = useState(false);
  const compact = useNarrow(700);
  const [drawer, setDrawer] = useState(false);
  useEffect(()=>setDrawer(false),[compact]);
  const [view, setView] = useWorkspaceViewPreference();
  const [asked, ask] = useState<Asked>();
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(()=>new Set());
  const root = useRef<HTMLDivElement>(null);
  const {lifted, target, taps} = useDragState();
  const localName = "このiPad内";
  const rootName = data.local ? localName : data.cloud ? "iCloud Drive" : data.chosen;
  const path = [{id:data.root,name:rootName},...data.path];
  const place = path[path.length-1];
  const needle = query.trim();
  const library = useWorkspaceData(data,shared,query,view.sortKey);
  const sharing = !!(sharedView && shared?.account.user);
  const bookmarks = !sharing && section==="bookmarks";
  const recent = !sharing && section==="recent";
  const folderView = !needle && !sharing && section==="folder";
  const shown = needle ? library.matches : sharing ? library.files : recent ? library.recent
    : sorted(data.items.filter(item=>!bookmarks || item.starred),view.sortKey);
  const folders = shown.filter(item=>item.folder), notes = shown.filter(item=>!item.folder);
  const resume = folderView && !data.path.length && !selecting ? library.recent.slice(0,3) : [];
  function go(next: typeof section | "shared") {
    setSection(next==="shared" ? "folder" : next);
    showShared?.(next==="shared");
    search(""); setSelecting(false); setDrawer(false);
  }
  useEffect(()=>{ search(""); setSection("folder"); setSelecting(false); },[place.name,data.local]);
  // A listing has new handles. What was chosen keeps its name across them.
  const names = useRef(new Map<string,string>());
  useEffect(()=>{
    const ids = new Map(data.items.map(item=>[item.name+"\u0000"+item.folder,item.id]));
    setSelected(old=>new Set([...old].map(id=>ids.get(names.current.get(id) ?? "")).filter((id):id is string=>!!id)));
    names.current = new Map(data.items.map(item=>[item.id,item.name+"\u0000"+item.folder]));
  },[data.items]);
  useEffect(()=>{ if (!selecting) setSelected(new Set()); },[selecting]);
  useDragMap(root,folderView || bookmarks && !needle,place.id,selected,data,[query,section,view.sortKey,view.sidebarCollapsed,selecting,list,resume.length,drawer].join("|"));
  const choose = (item:Entry) => setSelected(old=>{
    const next = new Set(old);
    if (!next.delete(item.id)) next.add(item.id);
    return next;
  });

  const writable = (item:Item)=>!item.node && !item.lookup;
  const open = (item:Item) => {
    if (selecting && writable(item)) { choose(item); return; }
    if (item.node) {
      if (item.node.sharedDocumentId === shared?.opened?.id && back) back();
      else void shared?.open(item.node);
      return;
    }
    if (item.folder) go("folder");
    if (item.lookup) void callNative("libraryOpen",{id:item.id}).catch(()=>{});
    else if (item.active && back && !shared?.opened) back();
    else send("enter",{id:item.id});
  };
  const menu = <CreateMenu chosen={data.chosen && (data.cloud ? "iCloud Drive" : data.chosen)}
    openChosen={()=>{go("folder");send("default");}} destination={folderView ? undefined : path.map(f=>f.name).join(" / ")} create={create} folder={()=>ask({kind:"folder"})} paste={()=>ask({kind:"text"})}/>;
  const sort = <SortMenu value={view.sortKey} change={sortKey=>setView({sortKey})}/>;
  const targets = [
    ...path.slice(0,-1).reverse().map(folder=>({id:folder.id,name:folder.name})),
    ...data.items.filter(item=>item.folder).sort((a,b)=>a.name.localeCompare(b.name,"ja",{numeric:true})),
  ];
  const mark = (item:Entry) => <span className="tablet-item-mark" aria-hidden="true">
    {selected.has(item.id) ? <CircleCheck size={18} fill="currentColor" color="var(--surface)"/> : <Circle size={18}/>}</span>;
  const anchor = useRef<HTMLButtonElement>(null);
  const [actionItem, setActionItem] = useState<Entry>();
  // Files can be changed in another app meanwhile. A new list has new handles, so it waits for the end of what is done with one.
  const [returned, setReturned] = useState(false);
  useEffect(()=>{
    const seen = ()=>{ if (!document.hidden) setReturned(true); };
    document.addEventListener("visibilitychange",seen);
    return ()=>document.removeEventListener("visibilitychange",seen);
  },[]);
  const busy = !!(asked || actionItem || lifted.length);
  useEffect(()=>{
    if (!returned || busy) return;
    setReturned(false);
    send("refresh");
  },[returned,busy]);
  const actions = (item:Entry) => <IconButton className="tablet-item-more" tone="ghost" label={item.name+"の操作"} aria-haspopup="menu"
    onClick={event=>{ anchor.current = event.currentTarget; setActionItem(item); }}><MoreHorizontal size={18}/></IconButton>;
  // A single, anchored menu avoids constructing hundreds of identical trees before a note can open.
  const actionMenu = (item:Entry) => {
    const others = targets.filter(target=>target.id!==item.id), {name,node} = item;
    return <Menu anchorRef={anchor} open returnFocusToAnchor onOpenChange={open=>{ if (!open) setActionItem(undefined); }}>
      <MenuContent align="end" className="tablet-menu">
        {!item.folder && shared?.account.configured && <MenuItem icon={<Share2 size={16}/>}
          onSelect={()=>share?.(node ? {name,shared:node.sharedDocumentId!} : {name,note:item.id})}>{chrome("collaboration.shareAction")}</MenuItem>}
        {!node && <>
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
        </>}
      </MenuContent>
    </Menu>;
  };

  const chosen = data.items.filter(item=>selected.has(item.id));
  const moveTargets = targets.filter(target=>!selected.has(target.id));
  const collapsed = compact ? !drawer : view.sidebarCollapsed;
  const title = needle ? "検索結果" : sharing ? t("sharedItems") : recent ? "最近" : bookmarks ? "ブックマーク" : place.name;
  const showLocation = !!needle || recent || sharing;
  const card = (item: Item, mini=false) => {
    const {node,name,modified} = item;
    const canEdit = !mini && writable(item);
    const viewer = node && (node.role==="viewer" || !node.capabilities.editDocument);
    const active = node ? shared?.opened?.id===node.sharedDocumentId : item.active && !shared?.opened;
    const stamp = mini || recent ? item.opened : modified;
    const date = stamp ? formatDateTime(new Date(stamp).toISOString(),"ja") : "";
    const key = node ? shared?.account.user?.actorId+":"+node.id : item.id;
    return <article key={key} data-active={active} data-drag-id={canEdit ? item.id : undefined} data-drag-kind="note" data-drag-name={name}
      data-drag-cover={item.cover} data-lifted={canEdit && lifted.includes(item.id) || undefined}>
      <Button tone="ghost" aria-label={name+(viewer ? "、"+t("webShared.viewer") : "")} disabled={!!node && shared?.busy}
        aria-pressed={canEdit && selecting ? selected.has(item.id) : undefined} onClick={()=>open(item)}>
        <WorkspaceCover key={item.cover} item={item}/>
        <span className="tablet-meta">
          <span className="tablet-note-name">{item.starred && <Bookmark size={14} fill="currentColor"/>}
            <strong>{name}</strong>{node && <Users size={16} aria-label={t("sharedItems")}/>}{item.cloudOnly && <CloudDownload size={18}/>}</span>
          <span className="tablet-details">{viewer && <em>{t("webShared.viewer")}</em>}
            {showLocation && item.location && <span>{item.location}</span>}<time>{active ? "編集中" : date}</time></span>
        </span>
      </Button>
      {canEdit && selecting ? mark(item) : (canEdit || node && !mini) && actions(item)}
    </article>;
  };
  return <div ref={root} className="tablet-library" data-collapsed={collapsed} data-notebook-control="">
    <aside aria-label="保存場所" inert={collapsed}>
      <div className="tablet-brand"><NoteMark size={28}/><strong>sigma note</strong>
        {compact && <IconButton tone="ghost" label="サイドバーを閉じる" onClick={()=>setDrawer(false)}><X size={18}/></IconButton>}</div>
      <Button tone="ghost" aria-pressed={recent} onClick={()=>go("recent")}><Clock3 size={18}/>最近</Button>
      <Button tone="ghost" aria-pressed={folderView && data.local} onClick={()=>{go("folder");send("local");}}><Tablet size={18}/>{localName}</Button>
      {shared?.account.user && <Button tone="ghost" aria-pressed={sharing} onClick={()=>go("shared")}><Users size={18}/>{t("sharedItems")}</Button>}
      <Button tone="ghost" aria-pressed={bookmarks} onClick={()=>go("bookmarks")}><Bookmark size={18}/>ブックマーク</Button>
      {shared && <AccountMenu key={shared.account.user?.actorId} shared={shared}/>}
    </aside>
    <main inert={compact && drawer}>
      <header>
        {back && <Button tone="ghost" aria-label="編集に戻る" className="tablet-back" onClick={back}><ArrowLeft size={18}/><span>編集に戻る</span></Button>}
        <IconButton label={collapsed ? "サイドバーを開く" : "サイドバーを閉じる"} tone="ghost"
          onClick={()=>compact ? setDrawer(!drawer) : setView({sidebarCollapsed:!collapsed})}><PanelLeft size={18}/></IconButton>
        <SearchField className="tablet-search" size="lg" aria-label="すべてを検索" placeholder="すべてを検索" value={query}
          onChange={value=>{ search(value); setSelecting(false); }}/>
        {back && counts.all>0 && <Menu>
          <MenuTrigger asChild><IconButton tone="ghost" label="コメント"><MessageSquare size={18}/></IconButton></MenuTrigger>
          <MenuContent className="tablet-menu">
            <MenuItem icon={<MessageSquare size={16}/>} onSelect={()=>openDiscussion("all")}>コメント {counts.all}</MenuItem>
            {counts.mentions>0 && <MenuItem icon={<AtSign size={16}/>} onSelect={()=>openDiscussion("mentions")}>メンション {counts.mentions}</MenuItem>}
          </MenuContent>
        </Menu>}
        {menu}
      </header>
      <div className="tablet-items" onScroll={event=>scrollCovers(event.currentTarget.scrollTop)} key={[place.id,section,sharing,!!needle].join("|")} data-list={list}
        data-drop={target!=="" && target===place.id || undefined} {...taps}>
      {!!resume.length && <section className="tablet-resume">
        <Button tone="ghost" onClick={()=>go("recent")}>最近<ChevronRight size={18}/></Button>
        <div className="tablet-mini">{resume.map(item=>card(item,true))}</div>
      </section>}
      {selecting ? <div className="tablet-find tablet-selecting">
        <strong>{chosen.length ? chosen.length+"件を選択" : "動かすものを選んでください"}</strong>
        <Menu>
          <MenuTrigger asChild><Button tone="secondary" disabled={!chosen.length || !moveTargets.length}><FolderInput size={18}/>移動</Button></MenuTrigger>
          <MenuContent align="end" className="tablet-menu">
            {moveTargets.map(to=><MenuItem key={to.id} icon={<Folder size={16}/>} onSelect={()=>{ send("move",{ids:chosen.map(item=>item.id),to:to.id}); setSelecting(false); }}>{to.name}</MenuItem>)}
          </MenuContent>
        </Menu>
        <IconButton tone="ghost" label="選択解除" onClick={()=>setSelecting(false)}><X size={18}/></IconButton>
      </div> : <div className="tablet-find">
        <nav aria-label="現在のフォルダ">
          {folderView && path.slice(0,-1).map(folder=><div key={folder.id}>
            <Button tone="ghost" data-drag-id={folder.id} data-drag-kind="crumb" data-drop={target===folder.id || undefined}
              onClick={()=>send("enter",{id:folder.id})}>{folder.name}</Button><ChevronRight size={16} aria-hidden="true"/>
          </div>)}
          <h1>{title}</h1>
        </nav>
        {sharing && shared && <IconButton tone="ghost" label={t("webShared.refresh")} onClick={()=>void shared.refresh()} disabled={shared.busy}><RefreshCw size={18}/></IconButton>}
        {shown.some(writable) && <Button tone="ghost" onClick={()=>setSelecting(true)}>選択</Button>}
        {(!recent || needle) && sort}
        <IconButton tone="ghost" label={list ? "表紙表示" : "リスト表示"} onClick={()=>setList(!list)}>
          {list ? <LayoutGrid size={18}/> : <List size={18}/>}
        </IconButton>
      </div>}
      {(sharing || needle || recent) && shared?.error && <p role="alert" className="tablet-shared-error">{shared.error}</p>}
        {folders.length>0 && <div className="tablet-folders">
          {folders.map(item=><div key={item.id} className="tablet-folder" data-drag-id={writable(item) ? item.id : undefined} data-drag-kind="folder" data-drag-name={item.name}
            data-drop={target===item.id || undefined} data-lifted={lifted.includes(item.id) || undefined}>
            <Button tone="ghost" aria-label={item.name} aria-pressed={selecting && writable(item) ? selected.has(item.id) : undefined} onClick={()=>open(item)}>
              <Folder size={18} fill="currentColor"/><span>{item.name}</span></Button>
            {writable(item) && (selecting ? mark(item) : actions(item))}
          </div>)}
        </div>}
        {notes.length>0 && <div className="tablet-notes">{notes.map(item=>card(item))}</div>}
        {!shown.length && (sharing && !needle
          ? !shared?.nodes ? !shared?.error && <div className="tablet-empty" role="status">{t("webShared.loading")}</div>
            : <div className="tablet-empty">{t("webShared.empty")}</div>
          : recent && !needle ? <div className="tablet-empty">最近開いたノートはありません</div>
          : needle || bookmarks
          ? <div className="tablet-empty">
              <strong>{needle ? "「"+query.trim()+"」は見つかりません" : "このフォルダにブックマークはありません"}</strong>
              <Button tone="secondary" onClick={()=>{go("folder");}}><X size={16}/>すべて表示</Button>
            </div>
          : <div className="tablet-empty tablet-start">
              <strong>最初のノートを作りましょう</strong>
              <div>{KINDS.map(({value,label,icon:Icon})=><Button key={value} tone="secondary" aria-label={label} onClick={()=>create(value)}>
                <Icon size={18} aria-hidden/><b>{label}</b></Button>)}</div>
            </div>)}
      </div>
    </main>
    {actionItem && actionMenu(actionItem)}
    {asked?.kind==="folder" && <NewFolderDialog close={()=>ask(undefined)}
      submit={name=>{go("folder"); sendToTablet({action:"workspace",operation:"create",folder:true,name});}}/>}
    {asked?.kind==="text" && <DocumentTextImportDialog touch onImport={takeText} onClose={()=>ask(undefined)}/>}
    {asked?.kind==="rename" && <RenameDialog name={asked.item.name} keep={name=>send("naming",{id:asked.item.id,name})}
      submit={name=>send("rename",{id:asked.item.id,name})} close={()=>ask(undefined)}/>}
    {asked?.kind==="remove" && <WorkspaceConfirmDialog title={asked.item.folder ? "フォルダを削除" : "ノートを削除"} itemLabel={asked.item.name} saving={false}
      warning={(asked.item.folder ? "中のノートもまとめて削除します。" : "")+"「ファイル」アプリの「最近削除した項目」から元に戻せます。"}
      onClose={()=>ask(undefined)} onConfirm={()=>{ send("remove",{id:asked.item.id}); ask(undefined); }}/>}
  </div>;
}
