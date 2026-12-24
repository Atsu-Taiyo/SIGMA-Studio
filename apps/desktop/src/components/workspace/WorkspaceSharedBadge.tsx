"use client";
import { useT } from "@/lib/i18n/react";
import { Icon } from "@/components/ui/Icon";
export function WorkspaceSharedBadge() {
  const t = useT("chrome");
  return <span className="workspace-shared-badge" title={t("collaboration.sharedBadge")} aria-label={t("collaboration.sharedBadge")} role="img"><Icon name="shared" size={14} /></span>;
}
