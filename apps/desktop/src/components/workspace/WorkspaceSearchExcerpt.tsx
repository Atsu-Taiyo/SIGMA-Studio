"use client";

import type { WorkspaceBodySearchExcerpt } from "@/lib/workspace-body-search-contract";
import { useT } from "@/lib/i18n/react";

/**
 * 本文で検索に一致した教材の、一致した箇所の 1 行。幅が足りなければ後ろ、次に前の文の頭が薄れて消え、一致した語は残る。
 * 手書きの文字なら、その場所を頭に出す。狭いカードではページだけになる。
 */
export function WorkspaceSearchExcerpt({ excerpt }: { excerpt: WorkspaceBodySearchExcerpt }) {
  const t = useT("workspace"), { before, match, after, written } = excerpt, text = before + match + after;
  return (
    <span className="workspace-search-excerpt" title={text}>
      {written?.page && <span className="workspace-search-kind">{t("search.writtenOn")}</span>}
      {written && <span className="workspace-search-place">{written.page ? t("search.page", { page: written.page }) : t("search.written")}</span>}
      {/* 見せるほうは語ごとの箱に分かれているので、読み上げには 1 つの文で渡す。 */}
      <span className="visually-hidden">{!written && `${t("search.bodyMatch")} `}{text}</span>
      <span className="workspace-search-words" aria-hidden="true">
        <span className="workspace-search-before">{before}</span>
        <span><mark>{match}</mark></span>
        <span className="workspace-search-after">{after}</span>
      </span>
    </span>
  );
}
