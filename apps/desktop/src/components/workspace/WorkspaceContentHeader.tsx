"use client";

import { ChevronRight, Trash2 } from "lucide-react";
import { Fragment } from "react";
import type { DragEvent as ReactDragEvent } from "react";

import type { WorkspaceFolderSummary } from "@/lib/workspace-repository";

import type { WorkspaceDropTarget } from "./workspace-drag";
import { resolveFolderDisplayName } from "./workspace-format";
import { WorkspaceInlineRenameInput } from "./WorkspaceInlineRenameInput";
import { Icon } from "@/components/ui/Icon";
import { Shimmer } from "@/components/ui/Shimmer";
import { useT } from "@/lib/i18n/react";

interface WorkspaceContentHeaderProps {
  workspaceName: string;
  folderPath: WorkspaceFolderSummary[];
  selectedFolder: WorkspaceFolderSummary | null;
  searchActive: boolean;
  /** 本文検索の結果がまだ出そろっていない。 */
  bodySearchPending?: boolean;
  dropTarget: WorkspaceDropTarget;
  dropProps: (target: WorkspaceDropTarget) => {
    onDragOver: (event: ReactDragEvent) => void;
    onDragLeave: (event: ReactDragEvent) => void;
    onDrop: (event: ReactDragEvent) => void;
  };
  onNavigateRoot: () => void;
  onNavigateFolder: (folderId: string) => void;
  /** 開いているフォルダの名前を変えている間、見出しの名前を入力欄にする (一覧には、そのフォルダの行が無い)。 */
  renaming?: boolean;
  onCommitRename: (nextName: string) => void;
  onCancelRename: () => void;
  canEditFolder?: boolean;
  canDeleteFolder?: boolean;
  onEditFolder: () => void;
  onDeleteFolder: () => void;
}

export function WorkspaceContentHeader({
  workspaceName,
  folderPath,
  selectedFolder,
  searchActive,
  bodySearchPending = false,
  dropTarget,
  dropProps,
  onNavigateRoot,
  onNavigateFolder,
  renaming = false,
  onCommitRename,
  onCancelRename,
  canEditFolder = true,
  canDeleteFolder = true,
  onEditFolder,
  onDeleteFolder,
}: WorkspaceContentHeaderProps) {
  const t = useT("workspace");

  const atRoot = !searchActive && folderPath.length === 0;
  const showFolderActions = !searchActive && Boolean(selectedFolder);

  return (
    <div className="workspace-content-header">
      <nav className="workspace-breadcrumb" aria-label={t("nav.currentLocation")}>
        {atRoot ? (
          <span className="workspace-breadcrumb-item" data-current="true">{workspaceName}</span>
        ) : (
          <button
            type="button"
            className={`workspace-breadcrumb-item workspace-breadcrumb-crumb ${dropTarget === "root" ? "drop-active" : ""}`}
            onClick={onNavigateRoot}
            {...dropProps("root")}
          >
            {workspaceName}
          </button>
        )}
        {searchActive ? (
          <Fragment>
            <ChevronRight size={14} aria-hidden="true" />
            <span className="workspace-breadcrumb-item" data-current="true">{t("search.results")}</span>
          </Fragment>
        ) : (
          folderPath.map((folder, index) => {
            const isLast = index === folderPath.length - 1;
            const target = `folder:${folder.id}` as const;
            return (
              <Fragment key={folder.id}>
                <ChevronRight size={14} aria-hidden="true" />
                {isLast ? (
                  <span className="workspace-breadcrumb-item" data-current="true">
                    {renaming ? (
                      <WorkspaceInlineRenameInput
                        key={folder.id}
                        original={resolveFolderDisplayName(folder)}
                        ariaLabel={t("label.folderName")}
                        className="workspace-inline-rename-input"
                        onCommit={onCommitRename}
                        onCancel={onCancelRename}
                      />
                    ) : resolveFolderDisplayName(folder)}
                  </span>
                ) : (
                  <button
                    type="button"
                    className={`workspace-breadcrumb-item workspace-breadcrumb-crumb ${dropTarget === target ? "drop-active" : ""}`}
                    onClick={() => onNavigateFolder(folder.id)}
                    {...dropProps(target)}
                  >
                    {resolveFolderDisplayName(folder)}
                  </button>
                )}
              </Fragment>
            );
          })
        )}
      </nav>
      {searchActive && bodySearchPending && (
        // 索引からすぐ答えが返るときは出さない (CSS で少し遅れて現れる)。結果の領域は aria-busy で伝える。
        <span className="workspace-body-search-progress">
          <Shimmer>{t("search.searchingBody")}</Shimmer>
        </span>
      )}
      {showFolderActions && selectedFolder && (
        <div className="workspace-content-header-actions">
          <button
            type="button"
            className="icon-button"
            title={t("action.moveFolder")}
            aria-label={t("action.moveFolder")}
            disabled={!canEditFolder}
            onClick={onEditFolder}
          >
            <Icon name="moveTo" size={14} />
          </button>
          <button
            type="button"
            className="icon-button danger"
            title={t("action.deleteFolder")}
            aria-label={t("action.deleteFolder")}
            disabled={!canDeleteFolder}
            onClick={onDeleteFolder}
          >
            <Trash2 size={14} />
          </button>
        </div>
      )}
    </div>
  );
}
