"use client";

import { Button } from "@/components/ui/Button";
import { Inline } from "@/components/ui/layout";
import { ModalBody, ModalFrame, ModalHeader } from "@/components/ui/Modal";
import { useT } from "@/lib/i18n/react";
import type { ReferenceFailure } from "./editor-shell/use-document-references";

/**
 * Says why a reference in the text did not open. A dialog like the one for a material link
 * (`MaterialLinkFailureDialog`): the status at the top shows one cut-off line, and a click that seems to do
 * nothing is tried again and again.
 */
export function ReferenceFailureDialog({ failure, onClose }: { failure: ReferenceFailure | null; onClose: () => void }) {
  const t = useT("editor");
  if (!failure) return null;
  return (
    <ModalFrame open size="sm" onDismiss={onClose} data-reference-failure={failure}>
      <ModalHeader title={t("reference.failedTitle")} description={t(`reference.failure.${failure}`)} onClose={onClose} />
      <ModalBody padding="lg">
        <Inline justify="end">
          <Button data-modal-initial-focus tone="primary" onClick={onClose}>{t("common.close")}</Button>
        </Inline>
      </ModalBody>
    </ModalFrame>
  );
}
