import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { WorkspaceSharingDialog } from "@/components/workspace/WorkspaceSharingDialog";
import type { CatalogNodeId, SharedDocumentId } from "@/features/collaboration/model/catalog";
import { useT } from "@/lib/i18n/react";
import type { LibrarySharingTarget } from "@/lib/runtime/shared-catalog";
import { sharingServices, startError, type SharingItem } from "./sharing";
import type { Shared } from "./useShared";

/**
 * The desktop app's sharing dialog, for a note of this iPad or a material which is shared already. `place`: where the note is now, as
 * a listing of the library has handles of its own.
 */
export function SharingDialog({ item, shared, place, close }: { item: SharingItem; shared: Shared; place(item: SharingItem): { id: string } | { session: string }; close(): void }) {
  const t = useT("workspace");
  const latest = useRef(shared);
  useLayoutEffect(() => { latest.current = shared; }, [shared]);
  const [sharing] = useState(() => sharingServices({
    now: () => latest.current,
    async end(target, action) { await latest.current.end(target, action); close(); },
    notes: { start: t("ipadShared.sharing.start"), stop: t("ipadShared.sharing.stop"), delete: t("ipadShared.sharing.delete"), leave: t("ipadShared.sharing.leave") },
  }));
  // The catalogue's own number of a material is not needed: the iPad finds it by its shared id.
  const [target] = useState<LibrarySharingTarget>(() => "shared" in item
    ? { source: "shared", shared: { kind: "document", catalogNodeId: "" as CatalogNodeId, sharedDocumentId: item.shared as SharedDocumentId } }
    : { source: "local", local: { kind: "document", fileId: "note" in item ? item.note : item.screen } });
  const { account, client } = shared;
  useEffect(() => { sharing.heard(); }, [sharing, account, client]);
  useEffect(() => {
    const names = ["online", "offline"];
    for (const name of names) window.addEventListener(name, sharing.heard);
    return () => { for (const name of names) window.removeEventListener(name, sharing.heard); };
  }, [sharing]);
  return <WorkspaceSharingDialog name={item.name} target={target} services={sharing.services} onClose={close} onChanged={() => void shared.refresh()}
    startTarget={async () => { try { sharing.begin(await latest.current.start(place(item))); } catch (error) { throw startError(error); } }}/>;
}
