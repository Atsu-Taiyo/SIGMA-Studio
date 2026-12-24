"use client";

import { MessageSquare } from "lucide-react";
import { useState } from "react";

import { DocumentTitleText } from "@/features/rendering/adapters/react";
import { useAppLocale, useT } from "@/lib/i18n/react";

import { formatDateTime } from "./workspace-format";
import { filterCommentEntries, type WorkspaceCommentEntry, type WorkspaceCommentFilter } from "./workspace-panels-model";
import { WorkspaceSharedBadge } from "./WorkspaceSharedBadge";
import { EmptyState } from "@/components/ui/EmptyState";
import { Icon } from "@/components/ui/Icon";
import { Segmented } from "@/components/ui/Segmented";
import { SwitchField } from "@/components/ui/settings";

const FILTERS: readonly { value: WorkspaceCommentFilter; label: "comments.filterAll" | "comments.filterMentioned" | "comments.filterAuthored" }[] = [
  { value: "all", label: "comments.filterAll" },
  { value: "mentioned", label: "comments.filterMentioned" },
  { value: "authored", label: "comments.filterAuthored" },
];

/**
 * Every comment thread that involves the signed-in user across all workspaces: threads that mention them and
 * threads they wrote in. Choosing one opens that material at that thread.
 */
export function WorkspaceCommentsPanel({ entries, signedIn, scanning, onOpen }: {
  entries: readonly WorkspaceCommentEntry[];
  signedIn: boolean;
  /** The first pass over the materials has not finished yet. */
  scanning: boolean;
  onOpen: (entry: WorkspaceCommentEntry) => void;
}) {
  const t = useT("workspace");
  const locale = useAppLocale();
  const [relation, setRelation] = useState<WorkspaceCommentFilter>("all");
  const [includeResolved, setIncludeResolved] = useState(false);
  const visible = filterCommentEntries(entries, { relation, includeResolved });

  return (
    <>
      <header className="workspace-panel-header">
        <h2><Icon name="comments" size={18} />{t("comments.title")}</h2>
        {signedIn && (
          <div className="workspace-panel-tools">
            <Segmented role="group" aria-label={t("comments.filterLabel")}>
              {FILTERS.map((filter) => (
                <button
                  key={filter.value}
                  type="button"
                  aria-pressed={relation === filter.value}
                  onClick={() => setRelation(filter.value)}
                >{t(filter.label)}</button>
              ))}
            </Segmented>
            <SwitchField label={t("comments.showResolved")} checked={includeResolved} onCheckedChange={setIncludeResolved} />
          </div>
        )}
      </header>

      {!signedIn ? (
        <EmptyState className="workspace-empty-state" data-empty-variant="comments-signed-out" icon={MessageSquare} message={t("comments.signedOutTitle")} detail={t("comments.signedOutHint")} />
      ) : visible.length === 0 ? (
        scanning && entries.length === 0 ? (
          <p className="workspace-panel-status" role="status"><Icon name="loading" className="workspace-spin" size={14} />{t("comments.loading")}</p>
        ) : (
          <EmptyState
            className="workspace-empty-state"
            data-empty-variant="comments"
            icon={MessageSquare}
            message={entries.length === 0 ? t("comments.emptyTitle") : t("comments.emptyFilteredTitle")}
            detail={entries.length === 0 ? t("comments.emptyHint") : undefined}
          />
        )
      ) : (
        <ul className="workspace-comment-list">
          {visible.map((entry) => (
            <li key={entry.key}>
              <button
                type="button"
                className={`workspace-comment-item${entry.resolved ? " is-resolved" : ""}`}
                data-comment-thread-id={entry.threadId}
                aria-label={t("comments.open", { replace: { title: entry.title || entry.location } })}
                onClick={() => onOpen(entry)}
              >
                <span className="workspace-comment-item-main">
                  <span className="workspace-comment-item-head">
                    <strong className="workspace-comment-item-title"><DocumentTitleText title={entry.title} /></strong>
                    {entry.shared && <WorkspaceSharedBadge />}
                    {entry.mentioned && <span className="workspace-comment-tag is-mention"><Icon name="mentions" size={14} />{t("comments.tagMentioned")}</span>}
                    {entry.authored && <span className="workspace-comment-tag">{t("comments.tagAuthored")}</span>}
                    {entry.resolved && <span className="workspace-comment-tag"><Icon name="check" size={14} />{t("comments.resolved")}</span>}
                    <time className="workspace-comment-item-time" dateTime={entry.activityAt}>{formatDateTime(entry.activityAt, locale)}</time>
                  </span>
                  {entry.location && <span className="workspace-comment-item-location">{entry.location}</span>}
                  {entry.excerpt && (
                    <span className="workspace-comment-item-message">
                      <span className="workspace-comment-item-author">{entry.ownMessage ? t("comments.you") : entry.authorName ?? t("comments.unknownAuthor")}</span>
                      {entry.excerpt}
                    </span>
                  )}
                  {entry.quote && <span className="workspace-comment-item-quote">{entry.quote}</span>}
                  {entry.messageCount > 1 && <span className="workspace-comment-item-count">{t("comments.messageCount", { count: entry.messageCount })}</span>}
                </span>
                <Icon name="next" className="workspace-comment-item-go" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
