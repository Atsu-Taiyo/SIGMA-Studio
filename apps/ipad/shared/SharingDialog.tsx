import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { WorkspaceSharingDialog } from "@/components/workspace/WorkspaceSharingDialog";
import type { CatalogNodeId, SharedDocumentId } from "@/features/collaboration/model/catalog";
import type { LibrarySharingTarget } from "@/lib/runtime/shared-catalog";
import { sharingServices, startError, type NotePlace, type SharingItem } from "./sharing";
import type { Shared } from "./useShared";

/**
 * The desktop app's sharing dialog, for a note of this iPad or a material which is shared already. `place`: where the app has the
 * note now. `moved`: a note of the library is among the shared items now.
 */
export function SharingDialog({ item, shared, place, moved, close }: { item: SharingItem; shared: Shared; place(item: SharingItem): NotePlace; moved(): void; close(): void }) {
  const latest = useRef({ shared, place, close });
  useLayoutEffect(() => { latest.current = { shared, place, close }; }, [shared, place, close]);
  const [sharing] = useState(() => sharingServices({
    now: () => latest.current.shared,
    async end(target, action) { await latest.current.shared.end(target, action); latest.current.close(); },
  }));
  // The iPad finds a material by its shared id, and does not know its number in the catalogue yet.
  const [target] = useState<LibrarySharingTarget>(() => "shared" in item
    ? { source: "shared", shared: { kind: "document", catalogNodeId: "" as CatalogNodeId, sharedDocumentId: item.shared as SharedDocumentId } }
    : { source: "local", local: { kind: "document", fileId: "note" in item ? item.note : item.screen } });
  const { account, client } = shared, known = useRef({ account, client });
  useEffect(() => {
    if (known.current.account === account && known.current.client === client) return;
    known.current = { account, client };
    sharing.heard();
  }, [sharing, account, client]);
  useEffect(() => {
    const names = ["online", "offline"];
    for (const name of names) window.addEventListener(name, sharing.heard);
    return () => {
      for (const name of names) window.removeEventListener(name, sharing.heard);
      latest.current.shared.settle();
    };
  }, [sharing]);
  return <WorkspaceSharingDialog name={item.name} target={target} services={sharing.services} onClose={close} onChanged={() => void shared.refresh()}
    startTarget={async () => {
      const { shared, place } = latest.current;
      try { sharing.begin(await shared.start(place(item))); } catch (error) { throw startError(error); }
      if ("note" in item) moved();
    }}/>;
}
