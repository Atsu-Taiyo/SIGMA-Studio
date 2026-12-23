import { useSyncExternalStore } from "react";
import { Loader2 } from "lucide-react";
import { InkStashNotice } from "@/components/editor/notebook/InkStashNotice";
import { Button } from "@/components/ui/Button";
import { ModalBody, ModalFrame, ModalHeader } from "@/components/ui/Modal";
import { Toast } from "@/components/ui/Toast";
import { Inline, Stack } from "@/components/ui/layout";
import { useT } from "@/lib/i18n/react";
import type { SharedMaterial } from "./material";

/** What has to be asked about the shared material in front. One at a time. `quiet`: another message is on the screen. */
export function SharedNotices({ material, quiet }: { material: SharedMaterial; quiet: boolean }) {
  const t = useT("workspace");
  const { renderer, move, refused, draft } = useSyncExternalStore(material.subscribe, () => material.view);
  const stash = useSyncExternalStore(listener => renderer.subscribeStatus(listener), () => renderer.stashCount);
  if (move) return <MoveDialog material={material}/>;
  if (quiet) return null;
  if (refused) return <Toast kind="warning" action={<Button size="sm" onClick={() => void material.leaveRefused()}>{t("ipadShared.keepNote")}</Button>}>
    {t("ipadShared.refused")}</Toast>;
  if (stash) return <InkStashNotice count={stash} onPlace={() => void renderer.resolveStash(true)} onDiscard={() => void renderer.resolveStash(false)}/>;
  if (draft) return <Toast kind="warning" onClose={() => material.leaveDraft()} action={<>
    <Button size="sm" onClick={() => void material.takeDraft()}>{t("ipadShared.draftIn")}</Button>
    <Button size="sm" tone="ghost" onClick={() => void material.keepDraft()}>{t("ipadShared.keepNote")}</Button>
  </>}>{t("ipadShared.draftWaits")}</Toast>;
  return null;
}

/** Before a material takes handwriting or a paper which its version does not have: those with an older version of SIGMA cannot open it after that. */
function MoveDialog({ material }: { material: SharedMaterial }) {
  const t = useT("workspace"), tCommon = useT("common");
  const { move, moveFor } = material.view, moving = move === "moving", paper = moveFor === "paper";
  const stay = () => material.stay();
  return <ModalFrame open size="sm" onDismiss={stay}>
    <ModalHeader title={t(paper ? "ipadShared.paperTitle" : "ipadShared.moveTitle")} onClose={stay}/>
    <ModalBody>
      <Stack gap="lg">
        <p>{t(paper ? "ipadShared.paperText" : "ipadShared.moveText")}</p>
        {move === "failed" && <p role="alert">{t("webShared.actionFailed")}</p>}
        <Inline justify="end" gap="sm">
          <Button tone="secondary" disabled={moving} onClick={stay}>{paper ? tCommon("actions.cancel") : t("ipadShared.moveNo")}</Button>
          <Button tone="primary" disabled={moving} data-modal-initial-focus onClick={() => void material.move()}>
            {moving && <Loader2 className="workspace-spin" size={14} aria-hidden="true"/>}{t(paper ? "ipadShared.paperYes" : "ipadShared.moveYes")}</Button>
        </Inline>
      </Stack>
    </ModalBody>
  </ModalFrame>;
}
