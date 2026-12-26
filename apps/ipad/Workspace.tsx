import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type RefObject } from "react";
import { Button, IconButton } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Icon, useIconName } from "@/components/ui/Icon";
import { ICONS } from "@/components/ui/icons";
import { SearchField } from "@/components/ui/SearchField";
import { Shimmer } from "@/components/ui/Shimmer";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuSub, MenuSubContent, MenuSubTrigger, MenuTrigger } from "@/components/ui/Menu";
import { NoteMark } from "./NoteMark";
import { WorkspaceConfirmDialog } from "@/components/workspace/WorkspaceConfirmDialog";
import { WorkspaceSearchExcerpt } from "@/components/workspace/WorkspaceSearchExcerpt";
import { SEARCH_RESULT_PAGE_SIZE, WorkspaceSearchMore } from "@/components/workspace/WorkspaceSearchMore";
import { useWorkspaceViewPreference } from "@/lib/workspace-view-preferences";
import { formatDateTime } from "@/components/workspace/workspace-format";
import type { SigmaDocument } from "@/features/document";
import { DocumentTitleText } from "@/features/rendering/adapters/react";
import { countCommentThreads, type CommentView } from "@/lib/comments";
import { sendToTablet } from "@/components/editor/notebook/host";
import { bodySearch, type FoundIn } from "./body-search";
import { KINDS } from "./CreateDialog";
import { ImportNotes } from "./ImportNotes";
import { NewFolderDialog, RenameDialog } from "./NameDialogs";
import type { NewKind } from "./new-note";
import { useT } from "@/lib/i18n/react";
import { scrollCovers, WorkspaceCover } from "./WorkspaceCover";
import { AccountMenu } from "./shared/SharedWorkspace";
import type { SharingItem } from "./shared/sharing";
import type { Shared } from "./shared/useShared";
import { callNative } from "./shared/native";
import { bodyOf, sorted, useWorkspaceData, type Item } from "./workspace-data";
import { LoadingPart } from "./Loading";
import { CreateMenu, SortMenu, WRITE_ON_PDF } from "./WorkspaceMenus";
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
type Asked = { kind:"folder" } | { kind:"import"; wanted?:string } | { kind:"rename" | "remove"; item:Entry };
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

export function Workspace({ data, back, note, create, shared, sharedView=false, showShared, share, find }: {data:Listing; back?():void; note?:Pick<SigmaDocument, "comments">; create(kind?:NewKind):void;
  shared?:Shared; sharedView?:boolean; showShared?(shown:boolean):void; share?(item:SharingItem):void;
  /** Said before anything opens: what is to be shown in it, when it is a result with the words inside. */
  find?(found?:FoundIn):void}) {
  const counts = countCommentThreads(note?.comments);
  function openDiscussion(filter: CommentView) {
    if (!back) return;
    back();
    requestAnimationFrame(()=>window.dispatchEvent(new CustomEvent("sigma-notebook-comments",{detail:filter})));
  }
  useEffect(()=>()=>{ void callNative("libraryCoverStop").catch(()=>{}); },[]);
  const [query, search] = useState("");
  const [searching, setSearching] = useState(false);
  const [more, showMore] = useState({needle:"",count:SEARCH_RESULT_PAGE_SIZE});
  const t = useT("workspace"), nameOf = useIconName();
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
  const library = useWorkspaceData(data,shared,query,view.sortKey,searching);
  const looking = library.pending || library.unread>0;
  const limit = more.needle===needle ? more.count : SEARCH_RESULT_PAGE_SIZE;
  const sharing = !!(sharedView && shared?.account.user);
  const bookmarks = !sharing && section==="bookmarks";
  const recent = !sharing && section==="recent";
  const folderView = !needle && !sharing && section==="folder";
  const shown = needle ? library.matches.slice(0,limit) : sharing ? library.files : recent ? library.recent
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
  // Over 「取り込む」 a file is dropped on the dialog, and not on the list behind it.
  useDragMap(root,(folderView || bookmarks && !needle) && asked?.kind!=="import",place.id,selected,data,[query,section,view.sortKey,view.sidebarCollapsed,selecting,list,resume.length,drawer].join("|"));
  const choose = (item:Entry) => setSelected(old=>{
    const next = new Set(old);
    if (!next.delete(item.id)) next.add(item.id);
    return next;
  });

  const writable = (item:Item)=>!item.node && !item.lookup;
  const open = (item:Item) => {
    if (selecting && writable(item)) { choose(item); return; }
    const docId = item.excerpt && bodySearch.docId(bodyOf(item));
    find?.(docId === undefined ? undefined : {docId,query:needle});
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
  const takeIn = (wanted?:string) => ask({kind:"import",wanted});
  const menu = <CreateMenu chosen={data.chosen && (data.cloud ? "iCloud Drive" : data.chosen)}
    openChosen={()=>{go("folder");send("default");}} destination={folderView ? undefined : path.map(f=>f.name).join(" / ")} create={create} takeIn={takeIn} folder={()=>ask({kind:"folder"})}/>;
  const sort = <SortMenu value={view.sortKey} change={sortKey=>setView({sortKey})}/>;
  const targets = [
    ...path.slice(0,-1).reverse().map(folder=>({id:folder.id,name:folder.name})),
    ...data.items.filter(item=>item.folder).sort((a,b)=>a.name.localeCompare(b.name,"ja",{numeric:true})),
  ];
  const mark = (item:Entry) => <span className="tablet-item-mark" aria-hidden="true">
    {selected.has(item.id) ? <Icon name="chosen" size={18} filled color="var(--surface)"/> : <Icon name="notChosen" size={18}/>}</span>;
  const anchor = useRef<HTMLButtonElement>(null);
  const [actionItem, setActionItem] = useState<Entry>();
  // Files can be changed in another app meanwhile. A new list has new handles, so it waits for the end of what is done with one.
  const [returned, setReturned] = useState(false);
  useEffect(()=>{
    const seen = ()=>{ if (!document.hidden) setReturned(true); };
    document.addEventListener("visibilitychange",seen);
    window.addEventListener("sigma-front",seen);
    return ()=>{ document.removeEventListener("visibilitychange",seen); window.removeEventListener("sigma-front",seen); };
  },[]);
  const busy = !!(asked || actionItem || lifted.length);
  useEffect(()=>{
    if (!returned || busy) return;
    setReturned(false);
    send("refresh");
  },[returned,busy]);
  const actions = (item:Entry) => <IconButton className="tablet-item-more" tone="ghost" label={t("action.itemMenu",{name:item.name})} aria-haspopup="menu"
    onClick={event=>{ anchor.current = event.currentTarget; setActionItem(item); }}><Icon name="more" size={14}/></IconButton>;
  // A single, anchored menu avoids constructing hundreds of identical trees before a note can open.
  const actionMenu = (item:Entry) => {
    const others = targets.filter(target=>target.id!==item.id), {name,node} = item;
    return <Menu anchorRef={anchor} open returnFocusToAnchor onOpenChange={open=>{ if (!open) setActionItem(undefined); }}>
      <MenuContent align="end" className="tablet-menu">
        {!item.folder && shared?.account.configured && <MenuItem icon={<Icon name="share"/>}
          onSelect={()=>share?.(node ? {name,shared:node.sharedDocumentId!} : {name,note:item.id})}>{nameOf("share")}</MenuItem>}
        {!node && <>
          <MenuItem icon={<Icon name="rename"/>} onSelect={()=>ask({kind:"rename",item})}>{nameOf("rename")}</MenuItem>
          {!item.folder && <MenuItem icon={<Icon name="duplicate"/>} onSelect={()=>send("duplicate",{id:item.id})}>{nameOf("duplicate")}</MenuItem>}
          {others.length>0 && <MenuSub>
            {/* The word of the PC is that of a folder: it has no such item for a material. */}
            <MenuSubTrigger icon={<Icon name="moveTo"/>}>{item.folder ? nameOf("moveTo") : "移動"}</MenuSubTrigger>
            <MenuSubContent className="tablet-menu">
              {others.map(target=><MenuItem key={target.id} icon={<Icon name="folder"/>} onSelect={()=>send("move",{id:item.id,to:target.id})}>{target.name}</MenuItem>)}
            </MenuSubContent>
          </MenuSub>}
          <MenuItem icon={<Icon name="bookmark" filled={item.starred}/>} onSelect={()=>send("bookmark",{id:item.id})}>
            {t(item.starred ? "bookmarks.menuRemove" : "bookmarks.menuAdd")}</MenuItem>
          <MenuSeparator/>
          <MenuItem danger icon={<Icon name="delete"/>} onSelect={()=>ask({kind:"remove",item})}>{nameOf("delete")}</MenuItem>
        </>}
      </MenuContent>
    </Menu>;
  };

  const chosen = data.items.filter(item=>selected.has(item.id));
  const moveTargets = targets.filter(target=>!selected.has(target.id));
  const collapsed = compact ? !drawer : view.sidebarCollapsed;
  const title = needle ? t("search.results") : sharing ? t("sharedItems") : recent ? "最近" : bookmarks ? "ブックマーク" : place.name;
  const showLocation = !!needle || recent || sharing;
  const card = (item: Item, mini=false) => {
    const {node,name,modified} = item;
    const canEdit = !mini && writable(item);
    const viewer = node && (node.role==="viewer" || !node.capabilities.editDocument);
    const active = node ? shared?.opened?.id===node.sharedDocumentId : item.active && !shared?.opened;
    const stamp = mini || recent ? item.opened : modified;
    const date = stamp ? formatDateTime(new Date(stamp).toISOString(),"ja") : "";
    const key = node ? shared?.account.user?.actorId+":"+node.id : item.id;
    const excerpt = item.excerpt && "found-"+bodyOf(item);
    return <article key={key} data-active={active} data-drag-id={canEdit ? item.id : undefined} data-drag-kind="note" data-drag-name={name}
      data-drag-cover={item.cover} data-lifted={canEdit && lifted.includes(item.id) || undefined}>
      <Button tone="ghost" aria-label={name+(viewer ? "、"+t("webShared.viewer") : "")} disabled={!!node && shared?.busy} aria-describedby={excerpt}
        aria-pressed={canEdit && selecting ? selected.has(item.id) : undefined} onClick={()=>open(item)}>
        <WorkspaceCover key={item.cover} item={item}/>
        <span className="tablet-meta">
          <span className="tablet-note-name">{item.starred && <Icon name="bookmark" size={14} filled/>}
            <strong><DocumentTitleText title={name}/></strong>{node && <Icon name="shared" size={14} aria-label={t("sharedItems")}/>}{item.cloudOnly && <Icon name="inCloud" size={14}/>}</span>
          {item.excerpt && <span id={excerpt}><WorkspaceSearchExcerpt excerpt={item.excerpt}/></span>}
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
        {compact && <IconButton tone="ghost" label={nameOf("closeSidebar")} onClick={()=>setDrawer(false)}><Icon name="closeSidebar" size={18}/></IconButton>}</div>
      <Button tone="ghost" aria-pressed={recent} onClick={()=>go("recent")}><Icon name="recent"/>最近</Button>
      <Button tone="ghost" aria-pressed={folderView && data.local} onClick={()=>{go("folder");send("local");}}><Icon name="thisTablet"/>{localName}</Button>
      {shared?.account.user && <Button tone="ghost" aria-pressed={sharing} onClick={()=>go("shared")}><Icon name="shared"/>{t("sharedItems")}</Button>}
      <Button tone="ghost" aria-pressed={bookmarks} onClick={()=>go("bookmarks")}><Icon name="bookmark"/>{nameOf("bookmark")}</Button>
      {shared && <AccountMenu key={shared.account.user?.actorId} shared={shared}/>}
    </aside>
    <main inert={compact && drawer}>
      <header>
        {back && <Button tone="ghost" aria-label={nameOf("backToEditor")} className="tablet-back" onClick={back}><Icon name="backToEditor" size={14}/><span>{nameOf("backToEditor")}</span></Button>}
        <IconButton label={nameOf(collapsed ? "openSidebar" : "closeSidebar")} tone="ghost"
          onClick={()=>compact ? setDrawer(!drawer) : setView({sidebarCollapsed:!collapsed})}><Icon name={collapsed ? "openSidebar" : "closeSidebar"} size={18}/></IconButton>
        <SearchField className="tablet-search" size="lg" aria-label="すべてを検索" placeholder="すべてを検索" value={query}
          onFocus={()=>setSearching(true)} onBlur={()=>setSearching(false)} onChange={value=>{ search(value); setSelecting(false); }}/>
        {back && counts.open>0 && <Menu>
          <MenuTrigger asChild><IconButton tone="ghost" label={nameOf("comments")}><Icon name="comments" size={18}/></IconButton></MenuTrigger>
          <MenuContent className="tablet-menu">
            <MenuItem icon={<Icon name="comments"/>} onSelect={()=>openDiscussion("open")}>{nameOf("comments")} {counts.open}</MenuItem>
            {counts.mentions>0 && <MenuItem icon={<Icon name="mentions"/>} onSelect={()=>openDiscussion("mentions")}>{nameOf("mentions")} {counts.mentions}</MenuItem>}
          </MenuContent>
        </Menu>}
        {menu}
      </header>
      <div className="tablet-items" onScroll={event=>scrollCovers(event.currentTarget.scrollTop)} key={[place.id,section,sharing,!!needle].join("|")} data-list={list} aria-busy={looking || undefined}
        data-drop={target!=="" && target===place.id || undefined} {...taps}>
      {!!resume.length && <section className="tablet-resume">
        <Button tone="ghost" onClick={()=>go("recent")}>最近<Icon name="next"/></Button>
        <div className="tablet-mini">{resume.map(item=>card(item,true))}</div>
      </section>}
      {selecting ? <div className="tablet-find tablet-selecting">
        <strong>{chosen.length ? chosen.length+"件を選択" : "動かすものを選んでください"}</strong>
        <Menu>
          <MenuTrigger asChild><Button tone="secondary" disabled={!chosen.length || !moveTargets.length}><Icon name="moveTo" size={14}/>移動</Button></MenuTrigger>
          <MenuContent align="end" className="tablet-menu">
            {moveTargets.map(to=><MenuItem key={to.id} icon={<Icon name="folder"/>} onSelect={()=>{ send("move",{ids:chosen.map(item=>item.id),to:to.id}); setSelecting(false); }}>{to.name}</MenuItem>)}
          </MenuContent>
        </Menu>
        <IconButton tone="ghost" label="選択解除" onClick={()=>setSelecting(false)}><Icon name="close" size={18}/></IconButton>
      </div> : <div className="tablet-find">
        <nav aria-label="現在のフォルダ">
          {folderView && path.slice(0,-1).map(folder=><div key={folder.id}>
            <Button tone="ghost" data-drag-id={folder.id} data-drag-kind="crumb" data-drop={target===folder.id || undefined}
              onClick={()=>send("enter",{id:folder.id})}>{folder.name}</Button><Icon name="next" size={14}/>
          </div>)}
          <h1>{title}</h1>
          {looking && <span className="workspace-body-search-progress"><Shimmer>
            <span>{t(library.pending ? "search.searchingBody" : "search.searchingHandwriting")}</span>
            {!library.pending && <span>{t("search.handwritingLeft",{count:library.unread})}</span>}
          </Shimmer></span>}
        </nav>
        {sharing && shared && <IconButton tone="ghost" label={nameOf("refresh")} onClick={()=>void shared.refresh()} disabled={shared.busy}><Icon name="refresh" size={18}/></IconButton>}
        {shown.some(writable) && <Button tone="ghost" onClick={()=>setSelecting(true)}>選択</Button>}
        {(!recent || needle) && sort}
        <IconButton tone="ghost" label={list ? "表紙表示" : "リスト表示"} onClick={()=>setList(!list)}>
          <Icon name={list ? "covers" : "list"} size={18}/>
        </IconButton>
      </div>}
      {(sharing || needle || recent) && shared?.error && <p role="alert" className="tablet-shared-error">{shared.error}</p>}
      {!!needle && library.away>0 && <p className="tablet-away"><Icon name="inCloud" size={14}/>{t("search.notHere",{count:library.away})}</p>}
      <LoadingPart on={sharing && !needle && !shared?.nodes && !shared?.error} words={t("webShared.loading")}>
        {folders.length>0 && <div className="tablet-folders">
          {folders.map(item=><div key={item.id} className="tablet-folder" data-drag-id={writable(item) ? item.id : undefined} data-drag-kind="folder" data-drag-name={item.name}
            data-drop={target===item.id || undefined} data-lifted={lifted.includes(item.id) || undefined}>
            <Button tone="ghost" aria-label={item.name} aria-pressed={selecting && writable(item) ? selected.has(item.id) : undefined} onClick={()=>open(item)}>
              <Icon name="folder"/><span>{item.name}</span></Button>
            {writable(item) && (selecting ? mark(item) : actions(item))}
          </div>)}
        </div>}
        {notes.length>0 && <div className="tablet-notes">{notes.map(item=>card(item))}</div>}
        {!!needle && library.matches.length>limit && <WorkspaceSearchMore remaining={library.matches.length-limit}
          onShowMore={()=>showMore({needle,count:limit+SEARCH_RESULT_PAGE_SIZE})}/>}
        {/* The words may still be found inside a note. */}
        {!shown.length && !looking && (sharing && !needle
          ? !!shared?.nodes && <EmptyState className="tablet-empty" icon={ICONS.shared.picture} message={t("webShared.empty")}/>
          : recent && !needle ? <EmptyState className="tablet-empty" icon={ICONS.recent.picture} message="最近開いたノートはありません"/>
          : needle || bookmarks
          ? <EmptyState className="tablet-empty" icon={needle ? ICONS.notFound.picture : ICONS.bookmark.picture}
              message={needle ? "「"+query.trim()+"」は見つかりません" : "このフォルダにブックマークはありません"}
              action={<Button tone="secondary" onClick={()=>{go("folder");}}><Icon name="close" size={14}/>すべて表示</Button>}/>
          : <div className="tablet-start">
              <strong>最初のノートを作りましょう</strong>
              <div>{[...KINDS.map(({value,...shown})=>({...shown,start:()=>create(value)})),{...WRITE_ON_PDF,start:()=>takeIn("pdf")}].map(({label,icon,start})=>
                <Button key={label} tone="secondary" aria-label={label} onClick={start}><Icon name={icon} size={18}/><b>{label}</b></Button>)}</div>
            </div>)}
      </LoadingPart>
      </div>
    </main>
    {actionItem && actionMenu(actionItem)}
    {asked?.kind==="folder" && <NewFolderDialog close={()=>ask(undefined)}
      submit={name=>{go("folder"); sendToTablet({action:"workspace",operation:"create",folder:true,name});}}/>}
    {asked?.kind==="import" && <ImportNotes kind={asked.wanted} folder={place.name} close={()=>ask(undefined)}/>}
    {asked?.kind==="rename" && <RenameDialog name={asked.item.name} keep={name=>send("naming",{id:asked.item.id,name})}
      submit={name=>send("rename",{id:asked.item.id,name})} close={()=>ask(undefined)}/>}
    {asked?.kind==="remove" && <WorkspaceConfirmDialog title={asked.item.folder ? "フォルダを削除" : "ノートを削除"} itemLabel={asked.item.name} saving={false}
      warning={(asked.item.folder ? "中のノートもまとめて削除します。" : "")+"「ファイル」アプリの「最近削除した項目」から元に戻せます。"}
      onClose={()=>ask(undefined)} onConfirm={()=>{ send("remove",{id:asked.item.id}); ask(undefined); }}/>}
  </div>;
}
