"use client";

import { useEffect, useRef, type HTMLAttributes } from "react";

import { isComposingKeyboardEvent } from "@/lib/composing-key";
import {
  CommentThreadsPanel,
  type CommentThreadsPanelProps,
} from "@/components/editor/CommentThreadsPanel";
import type { SigmaDocument } from "@/features/document";
import { countCommentThreads } from "@/lib/comments";
import { useT } from "@/lib/i18n/react";
import { IconButton } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";

type CommentDockPanelContent = Omit<
  CommentThreadsPanelProps,
  "candidateTop" | "document" | "panelHeight" | "pendingTop" | "threadPositions"
>;

export interface CommentDockPanelProps extends Omit<HTMLAttributes<HTMLElement>, "children"> {
  document: SigmaDocument;
  panel: CommentDockPanelContent;
  /** 付け先の案内のあとに続ける、その画面だけのひとこと。 */
  note?: string;
  onClose: () => void;
}

/**
 * コメントの一覧と、その見出し (題・未解決の数・追加・閉じる)。PC の Dock も iPad のノートも、これをそのまま出す。
 */
export function CommentDockPanel({ document, panel, note, onClose, className, ...rest }: CommentDockPanelProps) {
  const t = useT("editor");
  const { open } = countCommentThreads(document.comments);
  const hint = panel.candidateAnchor || panel.pendingAnchor ? undefined : t("comment.selectTargetHint");
  const add = () => {
    // 書きかけのまま押すと、付け先だけが替わる。書いた文は残す。
    const written = panel.pendingAnchor ? panel.pendingDraft : [];
    panel.onStartThread(panel.candidateAnchor);
    if (written.length > 0) panel.onPendingDraftChange(written);
  };

  return (
    <section {...rest} className={["comment-dock", className].filter(Boolean).join(" ")}>
      <header className="comment-dock-header">
        <span className="comment-dock-heading">
          <span className="comment-dock-title">{t("comment.toggle")}</span>
          {open > 0 && <span className="comment-dock-count">{open}</span>}
        </span>
        <button type="button" className="comment-dock-add" onClick={add}>
          <Icon name="addComment" size={14} />
          <span>{t("comment.addComment")}</span>
        </button>
        <IconButton label={t("comment.closeDock")} title={t("comment.close")} tone="ghost" size="sm" onClick={onClose}>
          <Icon name="close" size={14} />
        </IconButton>
      </header>
      {(hint || note) && (
        <p className="comment-dock-target-hint" role="status">{[hint, note].filter(Boolean).join(" ")}</p>
      )}
      <CommentThreadsPanel {...panel} document={document} />
    </section>
  );
}

export interface CommentDockProps {
  document: SigmaDocument;
  open: boolean;
  panel: CommentDockPanelContent;
  onOpenChange: (open: boolean) => void;
}

/**
 * キャンバス右上に常駐するコメントの入口。ページやホワイトボードの
 * 座標系とは分離し、ユーザーが明示的に開いたときだけパネルを表示する。
 */
export function CommentDock({ document, open, panel, onOpenChange }: CommentDockProps) {
  const t = useT("editor");
  const rootRef = useRef<HTMLDivElement>(null);
  const { open: unresolvedCount, mentions } = countCommentThreads(document.comments, panel.currentUserId);
  const mentionCount = panel.currentUserId ? mentions : 0;
  const toggleLabel = unresolvedCount > 0
    ? t("comment.toggleWithCount", { comments: unresolvedCount })
    : t("comment.toggle");

  useEffect(() => {
    if (!open) {
      return;
    }

    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !isComposingKeyboardEvent(event)) {
        onOpenChange(false);
      }
    };
    const closeOnOutsideClick = (event: MouseEvent) => {
      const target = event.target as Node | null;
      // メンションの候補は body へ浮かべるので、Dock の外にあっても内側として扱う。
      if (target instanceof Element && target.closest("[data-comment-popover]")) {
        return;
      }
      if (target && !rootRef.current?.contains(target)) {
        onOpenChange(false);
      }
    };

    window.addEventListener("keydown", closeOnEscape);
    window.addEventListener("mousedown", closeOnOutsideClick);
    return () => {
      window.removeEventListener("keydown", closeOnEscape);
      window.removeEventListener("mousedown", closeOnOutsideClick);
    };
  }, [onOpenChange, open]);

  return (
    <div
      className="comment-dock-root"
      ref={rootRef}
      onClick={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
      onPointerUp={(event) => event.stopPropagation()}
      onTouchStart={(event) => event.stopPropagation()}
      onTouchEnd={(event) => event.stopPropagation()}
    >
      <button
        type="button"
        className={`comment-dock-toggle${open ? " is-panel-open" : ""}`}
        aria-expanded={open}
        aria-label={toggleLabel}
        title={toggleLabel}
        onClick={() => onOpenChange(!open)}
      >
        <Icon name="comments" />
        {unresolvedCount > 0 && (
          <span className="comment-dock-badge" aria-hidden="true">
            {unresolvedCount}
          </span>
        )}
        {mentionCount > 0 && <span className="comment-dock-mention-badge" title={t("comment.mentionsYou")} aria-label={t("comment.mentionsYou")}>@{mentionCount}</span>}
      </button>

      {open && (
        <div className="comment-dock-motion is-expanded">
          <CommentDockPanel
            aria-label={t("comment.dockPanel")}
            document={document}
            panel={panel}
            onClose={() => onOpenChange(false)}
          />
        </div>
      )}
    </div>
  );
}
