"use client";
import { useState } from "react";
import { Trash2 } from "lucide-react";
import { sigmaFileName } from "@/components/editor/editor-shell/use-document-file-commands";
import { Button, IconButton } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { Inline, Stack } from "@/components/ui/layout";
import { WorkspaceConfirmDialog } from "@/components/workspace/WorkspaceConfirmDialog";
import { formatDateTime } from "@/components/workspace/workspace-format";
import type { SigmaDocument } from "@/features/document";
import { isNotebookVersion } from "@/features/document/model/version";
import { serializeDocumentText } from "@/lib/document-text-transfer";
import { resolveDocumentTitle } from "@/lib/document-title";
import { downloadBlobInBrowser } from "@/lib/download-file";
import { useAppLocale, useT } from "@/lib/i18n/react";
import type { KeptCopy } from "./kept-copies";
import styles from "./SharedWebApp.module.css";

export function SaveCopyButton({ document }: { document: SigmaDocument }) {
  const t = useT("workspace");
  return <Button size="sm" onClick={() => downloadBlobInBrowser(new Blob([serializeDocumentText(document)], { type: "application/json" }), sigmaFileName(document))}>
    <Icon name="export" size={14} />{t("webShared.kept.save")}
  </Button>;
}

/** What this browser could not send of shared materials. It is nowhere else, so it is told here until it is deleted. */
export function KeptCopyList({ copies, onRemove }: { copies: readonly KeptCopy[]; onRemove: (copy: KeptCopy) => void }) {
  const t = useT("workspace"), locale = useAppLocale();
  const [removing, setRemoving] = useState<KeptCopy | null>(null);
  return <Stack as="section" gap="md" className={styles.kept} aria-labelledby="kept-copies-title">
    <Stack gap="xs">
      <h2 id="kept-copies-title">{t("webShared.kept.title")}</h2>
      <p>{t("webShared.kept.help")}</p>
    </Stack>
    <Stack as="ul" gap="none">
      {copies.map(copy => {
        const title = resolveDocumentTitle(copy.document);
        return <li key={copy.id}><Inline gap="md">
          <span className={styles.keptTitle} title={title}>{title}</span>
          {isNotebookVersion(copy.document.version) && <span className={styles.caption}>{t("webShared.kept.withoutInk")}</span>}
          <time className={styles.caption} dateTime={copy.keptAt}>{formatDateTime(copy.keptAt, locale)}</time>
          <SaveCopyButton document={copy.document} />
          <IconButton size="sm" tone="danger" label={t("webShared.kept.remove", { title })} onClick={() => setRemoving(copy)}><Trash2 size={14} /></IconButton>
        </Inline></li>;
      })}
    </Stack>
    {removing && <WorkspaceConfirmDialog title={t("webShared.kept.removeTitle")} itemLabel={resolveDocumentTitle(removing.document)} warning={t("webShared.kept.removeWarning")}
      saving={false} onConfirm={() => { setRemoving(null); onRemove(removing); }} onClose={() => setRemoving(null)} />}
  </Stack>;
}
