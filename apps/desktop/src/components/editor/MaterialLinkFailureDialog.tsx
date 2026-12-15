"use client";

import { Globe } from "lucide-react";

import { useT } from "@/lib/i18n/react";
import type { MaterialLinkFailureNotice } from "./editor-shell/use-document-file-commands";
import { ModalBody, ModalFrame, ModalHeader } from "../ui/Modal";
import { Stack } from "../ui/layout";
import styles from "./NewMaterialCreatedDialog.module.css";

/**
 * 公開サイトの「SIGMA Studio で開く」リンクで教材を開けなかった理由を示す。
 * ブラウザから切り替わってきた直後なので、右上の状態表示ではなくダイアログで知らせ、
 * いつでも使えるダウンロードの道も添える。見た目は「教材を開きました」(`NewMaterialCreatedDialog`) と揃える。
 */
export function MaterialLinkFailureDialog({ failure, onClose }: { failure: MaterialLinkFailureNotice | null; onClose: () => void }) {
  const t = useT("editor");
  if (!failure) return null;
  return (
    <ModalFrame open size="sm" onDismiss={onClose} data-material-link-failure={failure.reason}>
      <ModalHeader title={t("materialLink.failedTitle")} description={t(`materialLink.failure.${failure.reason}`)} onClose={onClose} />
      <ModalBody padding="lg">
        <Stack gap="md">
          {failure.host && <dl className={styles.location}>
            <div className={styles.row}>
              <dt>{t("materialLink.source")}</dt>
              <dd data-material-link-source="">
                <Globe size={15} aria-hidden="true" />
                <span>{failure.host}</span>
              </dd>
            </div>
          </dl>}
          <p className={styles.note}>{t("materialLink.downloadHint")}</p>
        </Stack>
      </ModalBody>
    </ModalFrame>
  );
}
