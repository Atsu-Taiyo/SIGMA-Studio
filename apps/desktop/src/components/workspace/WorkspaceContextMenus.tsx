"use client";

import { Bookmark, Building2, FilePlus, FolderPlus, LayoutTemplate, Pencil, Share2, Trash2 } from "lucide-react";

import { ContextMenu, ContextMenuItem } from "@/components/ui/ContextMenu";
import { Icon } from "@/components/ui/Icon";

import type { WorkspaceFileSummary } from "@/lib/workspace-repository";
import type { WorkspaceSummary } from "@/lib/runtime/types";

import { resolveFileDisplayName } from "./workspace-format";
import { useT } from "@/lib/i18n/react";

export type WorkspaceContextMenuState = {
  x: number;
  y: number;
  folderId: string | null;
};

export type WorkspaceFileActionMenuState = {
  x: number;
  y: number;
  fileId: string;
};

export type WorkspaceNavContextMenuState = {
  x: number;
  y: number;
  workspaceId: string;
};

/** 教材一覧のメニューの項目のアイコンの大きさ (前と同じ)。 */
const ICON_SIZE = 16;

interface WorkspaceCreateContextMenuProps {
  menu: WorkspaceContextMenuState;
  /** メニューを開いたフォルダの名前 (メニューの名前に使う)。フォルダの外で開いたときは無し。 */
  folderName?: string;
  onClose: () => void;
  onCreateFolder: (folderId: string | null) => void;
  onCreateDocument: (folderId: string | null) => void;
  onImport: (folderId: string | null) => void;
  onCreateWorkspace: () => void;
  onShare?: () => void;
  canRename?: boolean;
  canDelete?: boolean;
  canCreate?: boolean;
  /** Whether the folder the menu was opened on is bookmarked. */
  folderBookmarked?: boolean;
  onToggleFolderBookmark?: (folderId: string) => void;
  onRenameFolder: (folderId: string) => void;
  onDeleteFolder: (folderId: string) => void;
}

export function WorkspaceCreateContextMenu({
  menu,
  folderName,
  onClose,
  onCreateFolder,
  onCreateDocument,
  onImport,
  onCreateWorkspace,
  onShare,
  canRename = true,
  canDelete = true,
  canCreate = true,
  folderBookmarked = false,
  onToggleFolderBookmark,
  onRenameFolder,
  onDeleteFolder,
}: WorkspaceCreateContextMenuProps) {
  const t = useT("workspace");
  const tc = useT("chrome");

  const folderId = menu.folderId;
  return (
    <ContextMenu
      className="workspace-context-menu"
      // フォルダで開いたときはそのフォルダの操作、フォルダの外 (「新規」のボタン・一覧の余白) では新規作成のメニュー。
      aria-label={folderId !== null && folderName ? t("action.itemMenu", { replace: { name: folderName } }) : t("action.new")}
      point={menu}
      onClose={onClose}
    >
      {onShare && <ContextMenuItem icon={<Share2 size={ICON_SIZE} />} onSelect={onShare}>{tc("collaboration.shareAction")}</ContextMenuItem>}
      {folderId !== null && (
        <>
          {onToggleFolderBookmark && (
            <ContextMenuItem
              icon={<Bookmark size={ICON_SIZE} fill={folderBookmarked ? "currentColor" : "none"} />}
              onSelect={() => onToggleFolderBookmark(folderId)}
            >
              {t(folderBookmarked ? "bookmarks.menuRemove" : "bookmarks.menuAdd")}
            </ContextMenuItem>
          )}
          <ContextMenuItem icon={<Pencil size={ICON_SIZE} />} disabled={!canRename} onSelect={() => onRenameFolder(folderId)}>
            {t("action.rename")}
          </ContextMenuItem>
          <ContextMenuItem icon={<Trash2 size={ICON_SIZE} />} danger disabled={!canDelete} onSelect={() => onDeleteFolder(folderId)}>
            {t("action.deleteShort")}
          </ContextMenuItem>
        </>
      )}
      <ContextMenuItem icon={<FolderPlus size={ICON_SIZE} />} disabled={!canCreate} onSelect={() => onCreateFolder(menu.folderId)}>
        {t("newFolder")}
      </ContextMenuItem>
      <ContextMenuItem icon={<FilePlus size={ICON_SIZE} />} disabled={!canCreate} onSelect={() => onCreateDocument(menu.folderId)}>
        {t("create.newMaterialTitle")}
      </ContextMenuItem>
      <ContextMenuItem icon={<Icon name="import" />} disabled={!canCreate} onSelect={() => onImport(menu.folderId)}>
        {tc("appMenu.file.import")}
      </ContextMenuItem>
      <ContextMenuItem icon={<Building2 size={ICON_SIZE} />} onSelect={onCreateWorkspace}>
        {t("newWorkspace")}
      </ContextMenuItem>
    </ContextMenu>
  );
}

interface WorkspaceFileActionMenuProps {
  menu: WorkspaceFileActionMenuState;
  file: WorkspaceFileSummary;
  onClose: () => void;
  busy: boolean;
  saving: boolean;
  onShare?: () => void;
  canRename?: boolean;
  canDelete?: boolean;
  canCreate?: boolean;
  bookmarked?: boolean;
  onToggleBookmark?: () => void;
  onRename: () => void;
  onAddToTemplate: () => void;
  onDelete: () => void;
}

export function WorkspaceFileActionMenu({
  menu,
  file,
  onClose,
  busy,
  saving,
  onShare,
  canRename = true,
  canDelete = true,
  bookmarked = false,
  onToggleBookmark,
  onRename,
  onAddToTemplate,
  onDelete,
}: WorkspaceFileActionMenuProps) {
  const t = useT("workspace");
  const tc = useT("chrome");

  return (
    <ContextMenu
      className="workspace-context-menu"
      aria-label={t("action.itemMenu", { replace: { name: resolveFileDisplayName(file, t) } })}
      point={menu}
      onClose={onClose}
    >
      {onShare && <ContextMenuItem icon={<Share2 size={ICON_SIZE} />} onSelect={onShare}>{tc("collaboration.shareAction")}</ContextMenuItem>}
      {onToggleBookmark && (
        <ContextMenuItem icon={<Bookmark size={ICON_SIZE} fill={bookmarked ? "currentColor" : "none"} />} onSelect={onToggleBookmark}>
          {t(bookmarked ? "bookmarks.menuRemove" : "bookmarks.menuAdd")}
        </ContextMenuItem>
      )}
      <ContextMenuItem icon={<Pencil size={ICON_SIZE} />} disabled={busy || saving || !canRename} onSelect={onRename}>
        {t("action.rename")}
      </ContextMenuItem>
      <ContextMenuItem icon={<LayoutTemplate size={ICON_SIZE} />} disabled={busy || saving} onSelect={onAddToTemplate}>
        {t("action.addToTemplates")}
      </ContextMenuItem>
      <ContextMenuItem icon={<Trash2 size={ICON_SIZE} />} danger disabled={busy || saving || !canDelete} onSelect={onDelete}>
        {t("action.deleteShort")}
      </ContextMenuItem>
    </ContextMenu>
  );
}

interface WorkspaceNavContextMenuProps {
  menu: WorkspaceNavContextMenuState;
  workspace: WorkspaceSummary;
  onClose: () => void;
  targetIsActive: boolean;
  saving: boolean;
  deleteDisabled: boolean;
  deleteDisabledReason: string | null;
  onShare?: () => void;
  canRename?: boolean;
  canDelete?: boolean;
  canCreate?: boolean;
  onRename: () => void;
  onCreateFolder: () => void;
  onCreateDocument: () => void;
  onImport: () => void;
  onDelete: () => void;
}

export function WorkspaceNavContextMenu({
  menu,
  workspace,
  onClose,
  targetIsActive,
  saving,
  deleteDisabled,
  deleteDisabledReason,
  onShare,
  canRename = true,
  canDelete = true,
  canCreate = true,
  onRename,
  onCreateFolder,
  onCreateDocument,
  onImport,
  onDelete,
}: WorkspaceNavContextMenuProps) {
  const t = useT("workspace");
  const tc = useT("chrome");

  return (
    <ContextMenu
      className="workspace-context-menu"
      aria-label={t("action.itemMenu", { replace: { name: workspace.name } })}
      point={menu}
      onClose={onClose}
    >
      {onShare && <ContextMenuItem icon={<Share2 size={ICON_SIZE} />} onSelect={onShare}>{tc("collaboration.shareAction")}</ContextMenuItem>}
      <ContextMenuItem icon={<Pencil size={ICON_SIZE} />} disabled={saving || !canRename} onSelect={onRename}>
        {t("action.rename")}
      </ContextMenuItem>
      {targetIsActive && (
        <>
          <ContextMenuItem icon={<FolderPlus size={ICON_SIZE} />} disabled={!canCreate} onSelect={onCreateFolder}>
            {t("newFolder")}
          </ContextMenuItem>
          <ContextMenuItem icon={<FilePlus size={ICON_SIZE} />} disabled={!canCreate} onSelect={onCreateDocument}>
            {t("create.newMaterialTitle")}
          </ContextMenuItem>
          <ContextMenuItem icon={<Icon name="import" />} disabled={!canCreate} onSelect={onImport}>
            {tc("appMenu.file.import")}
          </ContextMenuItem>
        </>
      )}
      {/* 削除できない理由 (最後のワークスペース) は、前と同じく項目の title に出す。 */}
      <ContextMenuItem
        icon={<Trash2 size={ICON_SIZE} />}
        danger
        disabled={deleteDisabled || saving || !canDelete}
        title={deleteDisabledReason ?? undefined}
        onSelect={onDelete}
      >
        {t("action.deleteWorkspace")}
      </ContextMenuItem>
    </ContextMenu>
  );
}
