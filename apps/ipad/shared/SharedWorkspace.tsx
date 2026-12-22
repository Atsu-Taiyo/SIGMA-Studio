import { useState } from "react";
import { LogIn, LogOut, Trash2, UserRound, ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@/components/ui/Menu";
import { AccountDeletionDialog } from "@/features/collaboration/renderer/AccountDeletionDialog";
import { useT } from "@/lib/i18n/react";
import type { Shared } from "./useShared";

/**
 * The account's place in the left column of the library. Nothing of it shows elsewhere: signing in is a choice,
 * and the editor's bar stays as it was. A build without the shared service shows nothing at all.
 */
export function AccountMenu({ shared }: { shared: Shared }) {
  const t = useT("workspace"), tc = useT("chrome");
  const [deleting, setDeleting] = useState(false);
  const { account } = shared;
  if (!account.configured) return null;
  const user = account.user, name = user?.displayName || user?.email || "";
  return <>
    {!user
      ? <Button className="tablet-profile" tone="ghost" onClick={() => void shared.signIn()} disabled={shared.busy}><LogIn size={18}/><span>{t(shared.busy ? "ipadShared.signingIn" : "ipadShared.signIn")}</span></Button>
      : <>
        <Menu>
          <MenuTrigger asChild><Button className="tablet-profile" tone="ghost" aria-label={t("ipadShared.account", { name })}><UserRound size={18}/><span>{name}</span><ChevronDown size={16}/></Button></MenuTrigger>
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
