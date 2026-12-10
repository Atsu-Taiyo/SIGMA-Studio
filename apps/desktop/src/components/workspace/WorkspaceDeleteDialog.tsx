"use client";

import { useT } from "@/lib/i18n/react";
import { WorkspaceConfirmDialog } from "./WorkspaceConfirmDialog";

export type WorkspaceDeleteDialogState = {
  workspaceId: string;
  workspaceName: string;
  fileCount: number;
  folderCount: number;
};

interface WorkspaceDeleteDialogProps {
  dialog: WorkspaceDeleteDialogState;
  saving: boolean;
  onConfirm: () => void;
  onClose: () => void;
}

export function WorkspaceDeleteDialog({
  dialog,
  saving,
  onConfirm,
  onClose,
}: WorkspaceDeleteDialogProps) {
  const t = useT("workspace");
  return (
    <WorkspaceConfirmDialog
      title={t("action.deleteWorkspace")}
      itemLabel={dialog.workspaceName}
      warning={t("confirm.deleteWorkspaceBody", { replace: { files: dialog.fileCount, folders: dialog.folderCount } })}
      confirmLabel={t("action.delete")}
      saving={saving}
      onConfirm={onConfirm}
      onClose={onClose}
    />
  );
}
