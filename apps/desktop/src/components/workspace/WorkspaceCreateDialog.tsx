"use client";

import { Building2, FilePlus, FolderPlus, Loader2 } from "lucide-react";
import { useEffect, useRef } from "react";
import type { FormEvent } from "react";

import { Button } from "@/components/ui/Button";
import { ModalBody, ModalFrame, ModalHeader } from "@/components/ui/Modal";
import { Inline } from "@/components/ui/layout";
import { TextField } from "@/components/ui/TextField";
import type { WorkspaceFolderSummary } from "@/lib/workspace-repository";
import { useT } from "@/lib/i18n/react";

export type WorkspaceCreateKind = "folder" | "document" | "workspace";

export type WorkspaceCreateDialogState = {
  kind: WorkspaceCreateKind;
  folderId: string | null;
  name: string;
};

interface WorkspaceCreateDialogProps {
  dialog: WorkspaceCreateDialogState;
  folders: WorkspaceFolderSummary[];
  targetLabel?: string;
  documentTitle?: string;
  saving: boolean;
  onNameChange: (name: string) => void;
  onSubmit: (event: FormEvent, openAfterCreate: boolean) => void;
  onClose: () => void;
}

export function WorkspaceCreateDialog({
  dialog,
  folders,
  targetLabel,
  documentTitle,
  saving,
  onNameChange,
  onSubmit,
  onClose,
}: WorkspaceCreateDialogProps) {
  const t = useT("workspace");

  const nameInputRef = useRef<HTMLInputElement>(null);

  // 名前は開いたときにだけ全選択する (焦点は ModalFrame が名前の欄へ移す)。下書き文字列 (dialog.name) は
  // まだ親が保持しているため、この effect の依存に含めてはいけない
  // (含めると1文字ごとに全選択が走り直して次の入力を丸ごと置換してしまう)。
  useEffect(() => {
    nameInputRef.current?.select();
  }, []);

  const createTargetLabel = dialog.kind === "workspace"
    ? t("create.onThisPc")
    : dialog.folderId
      ? folders.find((folder) => folder.id === dialog.folderId)?.name ?? t("create.selectedFolder")
      : t("create.workspaceRoot");
  const nameLabel = dialog.kind === "folder"
    ? t("label.folderName")
    : dialog.kind === "workspace"
      ? t("nav.workspaceName")
      : t("label.materialName");

  return (
    <ModalFrame open size="sm" onDismiss={onClose}>
      <ModalHeader
        title={dialog.kind === "folder"
          ? t("newFolder")
          : dialog.kind === "workspace"
            ? t("newWorkspace")
            : documentTitle ?? t("create.newMaterialTitle")}
        description={targetLabel ?? createTargetLabel}
        onClose={onClose}
      />
      <ModalBody>
        {/* Enter はフォームの送信 (作成して開く)。変換を確定する Enter では送らない (ブラウザの既定のまま)。 */}
        <form className="workspace-create-form" onSubmit={(event) => onSubmit(event, true)}>
          <label>
            <span>{nameLabel}</span>
            <TextField
              ref={nameInputRef}
              data-modal-initial-focus
              aria-label={nameLabel}
              value={dialog.name}
              onChange={(event) => onNameChange(event.target.value)}
            />
          </label>
          <Inline justify="end" gap="sm">
            <Button tone="secondary" onClick={onClose}>
              {t("action.cancel")}
            </Button>
            {dialog.kind === "document" && (
              <Button tone="secondary" disabled={saving} onClick={(event) => onSubmit(event, false)}>
                {t("action.createOnly")}
              </Button>
            )}
            <Button type="submit" tone="primary" disabled={saving}>
              {saving
                ? <Loader2 className="workspace-spin" size={14} aria-hidden="true" />
                : dialog.kind === "folder"
                  ? <FolderPlus size={14} aria-hidden="true" />
                  : dialog.kind === "workspace"
                    ? <Building2 size={14} aria-hidden="true" />
                    : <FilePlus size={14} aria-hidden="true" />}
              {t(dialog.kind === "document" ? "action.createAndOpen" : "action.create")}
            </Button>
          </Inline>
        </form>
      </ModalBody>
    </ModalFrame>
  );
}
