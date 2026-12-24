import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Icon, useIconName } from "@/components/ui/Icon";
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
  const t = useT("workspace"), chrome = useT("chrome"), nameOf = useIconName();
  const [deleting, setDeleting] = useState(false);
  /** Whose name and picture are being changed. Another account which signs in meanwhile is not that one. */
  const [editing, setEditing] = useState<string>();
  const { account } = shared;
  if (!account.configured) return null;
  const user = account.user, name = user?.displayName || user?.email || "";
  return <>
    {!user
      ? <Button className="tablet-profile" tone="ghost" onClick={() => void shared.signIn()} disabled={shared.busy}><Icon name="signIn"/><span>{t(shared.busy ? "ipadShared.signingIn" : "ipadShared.signIn")}</span></Button>
      : <>
        <Menu>
          <MenuTrigger asChild><Button className="tablet-profile" tone="ghost" aria-label={t("ipadShared.account", { name })}><CollaborationProfileAvatar profile={user} initials/><span>{name}</span><Icon name="openDown" size={14}/></Button></MenuTrigger>
          <MenuContent align="start" className="tablet-menu">
            <MenuItem icon={<Icon name="profile"/>} onSelect={() => setEditing(user.actorId)}>{nameOf("profile")}</MenuItem>
            <MenuSeparator/>
            <MenuItem icon={<Icon name="signOut"/>} onSelect={() => void shared.signOut()}>{t("ipadShared.signOut")}</MenuItem>
            <MenuItem danger icon={<Icon name="delete"/>} onSelect={() => setDeleting(true)}>{chrome("collaboration.accountDeletion.menu")}</MenuItem>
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
