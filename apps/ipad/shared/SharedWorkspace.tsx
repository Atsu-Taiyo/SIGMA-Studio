import { useEffect, useState, type ReactNode } from "react";
import { FileText, LogIn, LogOut, RefreshCw, Trash2, UserRound, Users } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { SearchField } from "@/components/ui/SearchField";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@/components/ui/Menu";
import { AccountDeletionDialog } from "@/features/collaboration/renderer/AccountDeletionDialog";
import type { CatalogNode } from "@/features/collaboration/model/catalog";
import { useT } from "@/lib/i18n/react";
import type { Shared } from "./useShared";

/** Where a material is: the names of the workspace and folders above it. */
export function locationName(node: CatalogNode, nodes: CatalogNode[]): string {
  const result: string[] = [], seen = new Set([node.id]);
  let parent = node.parentId;
  while (parent && !seen.has(parent)) {
    seen.add(parent);
    const item = nodes.find(item => item.id === parent);
    if (!item) break;
    result.unshift(item.name); parent = item.parentId;
  }
  return result.join(" / ");
}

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
      ? <Button tone="ghost" onClick={() => void shared.signIn()} disabled={shared.busy}><LogIn size={19}/><span>{t(shared.busy ? "ipadShared.signingIn" : "ipadShared.signIn")}</span></Button>
      : <>
        <Button tone="ghost" aria-pressed={active} onClick={show}><Users size={19}/><span>{t("ipadShared.materials")}</span></Button>
        <Menu>
          <MenuTrigger asChild><Button tone="ghost" aria-label={t("ipadShared.account", { name })}><UserRound size={19}/><span>{name}</span></Button></MenuTrigger>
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

/** The shared materials of the account, in the main part of the library. */
export function SharedList({ shared, toggle, trailing }: { shared: Shared; toggle: ReactNode; trailing?: ReactNode }) {
  const t = useT("workspace");
  const [query, setQuery] = useState("");
  const { nodes, refresh, client } = shared;
  // The list is fetched when it is shown, and again after another sign-in.
  useEffect(() => { if (client && !nodes) void refresh(); }, [client, nodes, refresh]);
  const needle = query.trim().toLocaleLowerCase();
  const files = (nodes ?? []).filter(node => node.kind === "document" && node.sharedDocumentId
    && `${node.name} ${locationName(node, nodes ?? [])}`.toLocaleLowerCase().includes(needle))
    .sort((a, b) => a.name.localeCompare(b.name, "ja", { numeric: true }));
  return <>
    <header>
      {toggle}
      <nav aria-label={t("ipadShared.materials")}><h1>{t("ipadShared.materials")}</h1></nav>
      {trailing}
      <Button tone="ghost" onClick={() => void refresh()} disabled={shared.busy}><RefreshCw size={17}/>{t("webShared.refresh")}</Button>
    </header>
    <div className="tablet-find">
      <SearchField size="lg" aria-label={t("webShared.search")} placeholder={t("webShared.search")} value={query} onChange={setQuery}/>
    </div>
    <div className="tablet-items">
      <p className="tablet-shared-help">{t("ipadShared.help")}</p>
      {shared.error && <p role="alert" className="tablet-shared-error">{shared.error}</p>}
      {!nodes ? !shared.error && <div className="tablet-empty" role="status">{t("webShared.loading")}</div>
        : files.length ? <ul className="tablet-shared">
          {files.map(node => <li key={node.id}>
            <Button tone="ghost" onClick={() => void shared.open(node)} disabled={shared.busy} aria-current={shared.opened?.info.binding.sharedDocumentId === node.sharedDocumentId}>
              <FileText size={20} aria-hidden/>
              <span><strong>{node.name}</strong><small>{locationName(node, nodes)}</small></span>
              <em>{t(node.role === "viewer" ? "webShared.viewer" : "webShared.editor")}</em>
            </Button>
          </li>)}
        </ul>
        : <div className="tablet-empty"><strong>{t("webShared.empty")}</strong></div>}
    </div>
  </>;
}
