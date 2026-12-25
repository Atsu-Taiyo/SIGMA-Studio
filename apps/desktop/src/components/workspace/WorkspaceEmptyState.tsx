"use client";

import { FileText } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Icon } from "@/components/ui/Icon";
import { ICONS } from "@/components/ui/icons";
import { useT } from "@/lib/i18n/react";

export type WorkspaceEmptyVariant = "root" | "folder" | "search";

/** 文言ではなく辞書キー。module 直下に訳文を置くと読み込み時の言語で焼き付く。 */
const COPY_KEYS: Record<WorkspaceEmptyVariant, { message: "empty.rootMessage" | "empty.folderMessage" | "empty.searchMessage"; action: "action.createMaterial" | "search.clear" }> = {
  root: { message: "empty.rootMessage", action: "action.createMaterial" },
  folder: { message: "empty.folderMessage", action: "action.createMaterial" },
  search: { message: "empty.searchMessage", action: "search.clear" },
};

interface WorkspaceEmptyStateProps {
  variant: WorkspaceEmptyVariant;
  canCreate: boolean;
  onCreateDocument: () => void;
  onClearSearch: () => void;
}

/**
 * The three empty-state variants for the workspace listing (root, an empty
 * folder, and no search results), per the "one icon, one line, one action"
 * empty-state rule in DESIGN.md (Components > Empty And Error States).
 * Rendered inside WorkspaceItemList.
 */
export function WorkspaceEmptyState({
  variant,
  canCreate,
  onCreateDocument,
  onClearSearch,
}: WorkspaceEmptyStateProps) {
  const t = useT("workspace");
  const copy = COPY_KEYS[variant];
  const isSearch = variant === "search";

  return (
    <EmptyState
      className="workspace-empty-state"
      data-empty-variant={variant}
      icon={isSearch ? ICONS.notFound.picture : FileText}
      message={t(copy.message)}
      action={
        <Button
          tone="secondary"
          disabled={!isSearch && !canCreate}
          onClick={isSearch ? onClearSearch : onCreateDocument}
        >
          {isSearch ? <Icon name="close" size={14} /> : <Icon name="newDocument" size={14} />}
          {t(copy.action)}
        </Button>
      }
    />
  );
}
