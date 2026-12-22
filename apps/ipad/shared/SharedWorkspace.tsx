import { useState, type ReactNode } from "react";
import { FileText, Folder, LogIn, LogOut, RefreshCw, Trash2, UserRound, Users } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { SearchField } from "@/components/ui/SearchField";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@/components/ui/Menu";
import { AccountDeletionDialog } from "@/features/collaboration/renderer/AccountDeletionDialog";
import { formatDateTime } from "@/components/workspace/workspace-format";
import type { Item } from "../workspace-data";
import { useT } from "@/lib/i18n/react";
import type { Shared } from "./useShared";

/**
 * The account's place in the left column of the library. Nothing of it shows elsewhere: signing in is a choice,
 * and the editor's bar stays as it was. A build without the shared service shows nothing at all.
 */
export function SharedSources({ shared, active, show }: { shared: Shared; active: boolean; show(): void }) {
  const t = useT("workspace"), tc = useT("chrome");
  const [deleting, setDeleting] = useState(false);
  const { account } = shared;
  if (!account.configured) return null;
  const user = account.user, name = user?.displayName || user?.email || "";
  return <>
    <hr/>
    <h2>{t("ipadShared.section")}</h2>
    {!user
      ? <Button tone="ghost" onClick={() => void shared.signIn()} disabled={shared.busy}><LogIn size={18}/><span>{t(shared.busy ? "ipadShared.signingIn" : "ipadShared.signIn")}</span></Button>
      : <>
        <Button tone="ghost" aria-pressed={active} onClick={show}><Users size={18}/><span>{t("ipadShared.materials")}</span></Button>
        <Menu>
          <MenuTrigger asChild><Button tone="ghost" aria-label={t("ipadShared.account", { name })}><UserRound size={18}/><span>{name}</span></Button></MenuTrigger>
          <MenuContent align="start" className="tablet-menu">
            <MenuItem icon={<LogOut size={16}/>} onSelect={() => void shared.signOut()}>{t("ipadShared.signOut")}</MenuItem>
            <MenuSeparator/>
            <MenuItem danger icon={<Trash2 size={16}/>} onSelect={() => setDeleting(true)}>{tc("collaboration.accountDeletion.menu")}</MenuItem>
          </MenuContent>
        </Menu>
      </>}
    {deleting && user && shared.client?.bridge.accountDeletion && <AccountDeletionDialog actorId={user.actorId} bridge={shared.client.bridge.accountDeletion}
      onClose={() => setDeleting(false)} onDeleted={() => { setDeleting(false); void shared.accountDeleted(); }}/>}
  </>;
}

export function Thumbnail({ cover, paper }: { cover?: string; paper?: boolean }) {
  const [failed, setFailed] = useState(false);
  // The native cache can evict a cover between receiving the listing and painting the row.
  if (cover && !failed) return <img alt="" src={cover} draggable={false} onError={()=>setFailed(true)}/>;
  return paper ? <i className="notebook-paper"><FileText size={18}/></i> : <FileText size={18} aria-hidden/>;
}

export function LibraryRows({ files, shared, open }: { files: Item[]; shared?: Shared; open(item: Item): void }) {
  const t = useT("workspace");
  return <ul className="tablet-shared">
    {files.map(item => {
      const { node, cover, name, modified, location } = item;
      return <li key={(node ? "shared:" : "local:") + item.id}>
        <Button tone="ghost" onClick={()=>open(item)} disabled={!!node && shared?.busy}
          aria-current={!!node && shared?.opened?.info.binding.sharedDocumentId === node.sharedDocumentId}>
          {item.folder ? <Folder size={18}/> : <Thumbnail key={cover} cover={cover}/>}
          <span><strong>{name}</strong><small>{[location, modified && formatDateTime(new Date(modified).toISOString(),"ja")].filter(Boolean).join("　")}</small></span>
          {node && <Users size={16} aria-label={t("ipadShared.materials")}/>}
          {node && (node.role === "viewer" || !node.capabilities.editDocument) && <em>{t("webShared.viewer")}</em>}
        </Button>
      </li>;
    })}
  </ul>;
}

export function SharedList({ shared, toggle, trailing, files, open, query, search, sort, menu }: {
  shared: Shared; toggle: ReactNode; trailing?: ReactNode; files: Item[]; open(item: Item): void;
  query: string; search(value: string): void; sort: ReactNode; menu: ReactNode;
}) {
  const t = useT("workspace");
  return <>
    <header>
      {toggle}
      <nav aria-label={t("ipadShared.materials")}><h1>{t("ipadShared.materials")}</h1></nav>
      {trailing}
      <Button tone="ghost" onClick={() => void shared.refresh()} disabled={shared.busy}><RefreshCw size={16}/>{t("webShared.refresh")}</Button>
      {menu}
    </header>
    <div className="tablet-find">
      <SearchField size="lg" aria-label="すべてを検索" placeholder="すべてを検索" value={query} onChange={search}/>
      {sort}
    </div>
    <div className="tablet-items">
      {shared.error && <p role="alert" className="tablet-shared-error">{shared.error}</p>}
      {files.length ? <LibraryRows files={files} shared={shared} open={open}/>
        : !shared.nodes ? !shared.error && <div className="tablet-empty" role="status">{t("webShared.loading")}</div>
        : <div className="tablet-empty"><strong>{query.trim() ? "見つかりません" : t("webShared.empty")}</strong></div>}
    </div>
  </>;
}
