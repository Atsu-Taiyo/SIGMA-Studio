import { useState } from "react";
import { LogIn, LogOut, Trash2, UserPen, ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@/components/ui/Menu";
import { AccountDeletionDialog } from "@/features/collaboration/renderer/AccountDeletionDialog";
import { CollaborationProfileAvatar } from "@/features/collaboration/renderer/CollaborationProfileAvatar";
import { CollaborationProfileDialog } from "@/features/collaboration/renderer/CollaborationProfileDialog";
import { useT } from "@/lib/i18n/react";
import type { Shared } from "./useShared";

/**
 * The account's place in the left column of the library. Nothing of it shows elsewhere: signing in is a choice,
 * and the editor's bar stays as it was. A build without the shared service shows nothing at all.
 */
export function AccountMenu({ shared }: { shared: Shared }) {
  const t = useT("workspace"), tc = useT("chrome");
  const [deleting, setDeleting] = useState(false);
  /** Whose name and picture are being changed. Another account which signs in meanwhile is not that one. */
  const [editing, setEditing] = useState<string>();
  const { account } = shared;
  if (!account.configured) return null;
  const user = account.user, name = user?.displayName || user?.email || "";
  return <>
    {!user
      ? <Button className="tablet-profile" tone="ghost" onClick={() => void shared.signIn()} disabled={shared.busy}><LogIn size={18}/><span>{t(shared.busy ? "ipadShared.signingIn" : "ipadShared.signIn")}</span></Button>
      : <>
        <Menu>
          <MenuTrigger asChild><Button className="tablet-profile" tone="ghost" aria-label={t("ipadShared.account", { name })}><CollaborationProfileAvatar profile={user} initials/><span>{name}</span><ChevronDown size={16}/></Button></MenuTrigger>
          <MenuContent align="start" className="tablet-menu">
            <MenuItem icon={<UserPen size={16}/>} onSelect={() => setEditing(user.actorId)}>{tc("collaboration.editProfile")}</MenuItem>
            <MenuSeparator/>
            <MenuItem icon={<LogOut size={16}/>} onSelect={() => void shared.signOut()}>{t("ipadShared.signOut")}</MenuItem>
            <MenuItem danger icon={<Trash2 size={16}/>} onSelect={() => setDeleting(true)}>{tc("collaboration.accountDeletion.menu")}</MenuItem>
          </MenuContent>
        </Menu>
      </>}
    {/* The app tells the page of the new name, and of the new picture once it is here. */}
    {user && editing === user.actorId && shared.client && <CollaborationProfileDialog user={user} services={shared.client.bridge}
      onClose={() => setEditing(undefined)} onSaved={async () => {}}/>}
    {deleting && user && shared.client?.bridge.accountDeletion && <AccountDeletionDialog actorId={user.actorId} bridge={shared.client.bridge.accountDeletion}
      onClose={() => setDeleting(false)} onDeleted={() => { setDeleting(false); void shared.accountDeleted(); }}/>}
  </>;
}
