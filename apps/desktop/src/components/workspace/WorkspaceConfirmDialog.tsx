"use client";

import { Loader2, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { ModalBody, ModalFrame, ModalHeader } from "@/components/ui/Modal";
import { Inline, Stack } from "@/components/ui/layout";
import { useT } from "@/lib/i18n/react";

interface WorkspaceConfirmDialogProps {
  title: string;
  itemLabel: string;
  warning: string;
  confirmLabel?: string;
  saving: boolean;
  onConfirm: () => void;
  onClose: () => void;
}

/** 教材一覧で消す前の確かめ。開くと「取消」に焦点を置き、続けて押した Enter で消さない。 */
export function WorkspaceConfirmDialog({
  title,
  itemLabel,
  warning,
  confirmLabel: confirmLabelProp,
  saving,
  onConfirm,
  onClose,
}: WorkspaceConfirmDialogProps) {
  const t = useT("workspace");
  // 既定値を引数に書くと、本体で宣言した `t` より前に評価されて TDZ で落ちる。
  const confirmLabel = confirmLabelProp ?? t("action.delete");

  return (
    <ModalFrame open size="sm" onDismiss={onClose}>
      <ModalHeader title={title} description={itemLabel} onClose={onClose} />
      <ModalBody>
        <Stack gap="lg">
          <p className="workspace-delete-warning">{warning}</p>
          <Inline justify="end" gap="sm">
            <Button data-modal-initial-focus tone="secondary" onClick={onClose}>
              {t("action.cancel")}
            </Button>
            <Button tone="danger-solid" disabled={saving} onClick={onConfirm}>
              {saving
                ? <Loader2 className="workspace-spin" size={15} aria-hidden="true" />
                : <Trash2 size={15} aria-hidden="true" />}
              {confirmLabel}
            </Button>
          </Inline>
        </Stack>
      </ModalBody>
    </ModalFrame>
  );
}
