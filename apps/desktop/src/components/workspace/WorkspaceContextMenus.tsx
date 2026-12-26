"use client";

import { Bookmark, Building2, FilePlus, Folder, FolderPlus, LayoutTemplate, Pencil, Share2, Trash2 } from "lucide-react";

import {
  ContextMenu,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "@/components/ui/ContextMenu";
import { Icon } from "@/components/ui/Icon";

import type { WorkspaceFileSummary } from "@/lib/workspace-repository";
import type { WorkspaceSummary } from "@/lib/runtime/types";

import { resolveFileDisplayName } from "./workspace-format";
import type { WorkspaceMoveTarget } from "./workspace-move";
import { useT } from "@/lib/i18n/react";

export type WorkspaceContextMenuState = {
  x: number;
  y: number;
  folderId: string | null;
  /** 「新規」のボタンで開いた。`folderId` は作る先だけを表し、そのフォルダの操作 (共有・名前の変更など) は並べない。 */
  createOnly?: boolean;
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

/** 作る操作の行。どのメニューでも同じ順に並べる。 */
function CreateItems({ disabled, onCreateDocument, onImport, onCreateFolder }: {
  disabled: boolean;
  onCreateDocument: () => void;
  onImport: () => void;
  onCreateFolder: () => void;
}) {
  const t = useT("workspace");
  const tc = useT("chrome");

  return (
    <>
      <ContextMenuItem icon={<FilePlus size={ICON_SIZE} />} disabled={disabled} onSelect={onCreateDocument}>
        {t("create.newMaterialTitle")}
      </ContextMenuItem>
      <ContextMenuItem icon={<Icon name="import" />} disabled={disabled} onSelect={onImport}>
        {tc("appMenu.file.import")}
      </ContextMenuItem>
      <ContextMenuItem icon={<FolderPlus size={ICON_SIZE} />} disabled={disabled} onSelect={onCreateFolder}>
        {t("newFolder")}
      </ContextMenuItem>
    </>
  );
}

/**
 * 「複製」と「移動」(iPad の「…」と同じ言葉・同じ絵・同じ順)。複製は教材にだけ出し、移動は行き先が1つでもあれば出す。
 * 移動の行き先は、開いているワークスペースのいちばん上とフォルダ、ほかのワークスペースの順に並べ、間を線で分ける。
 */
function DuplicateMoveItems({ disabled, onDuplicate, moveTargets, onMove }: {
  disabled: boolean;
  onDuplicate?: () => void;
  moveTargets: readonly WorkspaceMoveTarget[];
  onMove: (target: WorkspaceMoveTarget) => void;
}) {
  const t = useT("workspace");
  // 名前は絵の表 (`icons.ts`) の `duplicate` と同じ語。
  const tShape = useT("shape");
  const here = moveTargets.filter((target) => !target.target.startsWith("workspace:"));
  const elsewhere = moveTargets.filter((target) => target.target.startsWith("workspace:"));
  const row = (target: WorkspaceMoveTarget) => (
    <ContextMenuItem
      key={target.target}
      icon={target.kind === "folder" ? <Folder size={ICON_SIZE} /> : <Building2 size={ICON_SIZE} />}
      onSelect={() => onMove(target)}
    >
      {target.label}
    </ContextMenuItem>
  );
  return (
    <>
      {onDuplicate && (
        <ContextMenuItem icon={<Icon name="duplicate" />} disabled={disabled} onSelect={onDuplicate}>
          {tShape("menu.duplicate")}
        </ContextMenuItem>
      )}
      {moveTargets.length > 0 && (
        <ContextMenuSub>
          <ContextMenuSubTrigger icon={<Icon name="moveTo" />} disabled={disabled}>{t("action.move")}</ContextMenuSubTrigger>
          <ContextMenuSubContent className="workspace-context-menu" aria-label={t("action.moveTo")}>
            {here.map(row)}
            {here.length > 0 && elsewhere.length > 0 && <ContextMenuSeparator />}
            {elsewhere.map(row)}
          </ContextMenuSubContent>
        </ContextMenuSub>
      )}
    </>
  );
}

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
  /** いくつか選んだ中で開き、選んだものに教材があるときだけ渡す (選んだ教材を複製する)。 */
  onDuplicateSelection?: () => void;
  /** フォルダ (と、いっしょに選んだもの) を動かせる行き先。 */
  moveTargets?: readonly WorkspaceMoveTarget[];
  onMove?: (target: WorkspaceMoveTarget) => void;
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
  onDuplicateSelection,
  moveTargets = [],
  onMove,
}: WorkspaceCreateContextMenuProps) {
  const t = useT("workspace");
  const tc = useT("chrome");

  // フォルダで開いたときはそのフォルダの操作、「新規」のボタンとフォルダの外の余白では、作る操作だけのメニュー。
  const folderId = menu.createOnly ? null : menu.folderId;
  return (
    <ContextMenu
      className="workspace-context-menu"
      aria-label={folderId !== null && folderName ? t("action.itemMenu", { replace: { name: folderName } }) : t("action.new")}
      point={menu}
      onClose={onClose}
    >
      {folderId !== null && (
        <>
          {onShare && <ContextMenuItem icon={<Share2 size={ICON_SIZE} />} onSelect={onShare}>{tc("collaboration.shareAction")}</ContextMenuItem>}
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
          {onMove && (
            <DuplicateMoveItems disabled={false} onDuplicate={onDuplicateSelection} moveTargets={moveTargets} onMove={onMove} />
          )}
        </>
      )}
      <CreateItems
        disabled={!canCreate}
        onCreateDocument={() => onCreateDocument(menu.folderId)}
        onImport={() => onImport(menu.folderId)}
        onCreateFolder={() => onCreateFolder(menu.folderId)}
      />
      <ContextMenuItem icon={<Building2 size={ICON_SIZE} />} onSelect={onCreateWorkspace}>
        {t("newWorkspace")}
      </ContextMenuItem>
      {/* 消す操作は、教材・ワークスペースのメニューと同じく一番下に置く。 */}
      {folderId !== null && (
        <ContextMenuItem icon={<Trash2 size={ICON_SIZE} />} danger disabled={!canDelete} onSelect={() => onDeleteFolder(folderId)}>
          {t("action.deleteShort")}
        </ContextMenuItem>
      )}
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
  /** 教材を複製する (いくつか選んだ中で開いたときは、選んだ教材を全部)。 */
  onDuplicate?: () => void;
  /** 教材 (と、いっしょに選んだもの) を動かせる行き先。 */
  moveTargets?: readonly WorkspaceMoveTarget[];
  onMove?: (target: WorkspaceMoveTarget) => void;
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
  onDuplicate,
  moveTargets = [],
  onMove,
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
      {onMove && (
        <DuplicateMoveItems disabled={busy || saving} onDuplicate={onDuplicate} moveTargets={moveTargets} onMove={onMove} />
      )}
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
        <CreateItems disabled={!canCreate} onCreateDocument={onCreateDocument} onImport={onImport} onCreateFolder={onCreateFolder} />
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
