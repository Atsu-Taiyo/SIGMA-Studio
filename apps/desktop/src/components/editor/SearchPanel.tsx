"use client";

import { useRef, type KeyboardEvent } from "react";
import { flushSync } from "react-dom";
import { Button, IconButton } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { SearchField } from "@/components/ui/SearchField";
import { Shimmer } from "@/components/ui/Shimmer";
import { TextField } from "@/components/ui/TextField";
import { useT } from "@/lib/i18n/react";
import styles from "./SearchPanel.module.css";

/** 探す文字と、代わりに入れる文字。 */
export interface SearchWords {
  query: string;
  by: string;
  /** 置き換えの欄を開いている。 */
  replacing: boolean;
}
export const NO_WORDS: SearchWords = { query: "", by: "", replacing: false };

/** 探した結果と、次・前への移動。 */
export interface Found {
  matches: number;
  /** いま見せているのが何番目か (1 から)。分からなければ件数だけを出す。 */
  at?: number;
  /** まだ探している (手書きの文字を読んでいる)。件数は増えるかもしれない。 */
  searching?: boolean;
  next(): void;
  previous(): void;
}

/** 見つけた文字の置き換え。 */
export interface Replace {
  /** 置き換えの欄に入ったとき。どれが変わるかを先に見せる。 */
  begin(): void;
  /** 置き換えられるものがあるか。 */
  can: boolean;
  one(): void;
  all(): void;
}

const entered = (event: KeyboardEvent) => event.key === "Enter";

/**
 * 教材の中の検索と置換の欄。欄とボタンは1行に並び、幅が足りない所ではボタンが次の行へ折り返す。
 * 何をどう探して換えるかは、PC も iPad も `NoteSearchPanel` が持つ。
 */
export function SearchPanel({ words: { query, by, replacing }, change, found: { matches, at, searching, next, previous }, replace: { begin, can, one, all } }: {
  words: SearchWords;
  change(words: Partial<SearchWords>): void;
  found: Found;
  replace: Replace;
}) {
  const t = useT("chrome"), tEditor = useT("editor"), field = useRef<HTMLInputElement>(null);
  /** iPad のキーボードは、押している間に欄へ入ったときだけ残る。 */
  const toggle = () => { flushSync(() => change({ replacing: !replacing })); field.current?.focus(); };
  const count = at ? tEditor("notebook.searchAt", { at, matches }) : query.trim() ? t("search.matchCount", { matches }) : "";
  return (
    <div className={styles.panel}>
      <div className={styles.row}>
        <SearchField
          size="sm"
          className={styles.field}
          data-popover-initial-focus
          autoFocus
          aria-label={t("search.find")}
          placeholder={t("search.find")}
          value={query}
          onChange={(query) => change({ query })}
          onKeyDown={(event) => { if (entered(event) && matches) (event.shiftKey ? previous : next)(); }}
          trailing={<span role="status">{searching && count ? <Shimmer>{matches ? count : t("search.searching")}</Shimmer> : count}</span>}
        />
        <div className={styles.steps}>
          <IconButton tone="ghost" size="sm" label={replacing ? t("search.closeReplace") : t("search.openReplace")} aria-expanded={replacing} onClick={toggle}>
            <Icon name="replace" size={16} />
          </IconButton>
          <IconButton tone="ghost" size="sm" label={t("search.previous")} disabled={!matches} onClick={previous}><Icon name="findPrevious" size={16} /></IconButton>
          <IconButton tone="ghost" size="sm" label={t("search.next")} disabled={!matches} onClick={next}><Icon name="findNext" size={16} /></IconButton>
        </div>
      </div>
      {replacing && (
        <div className={styles.row}>
          <TextField
            ref={field}
            className={styles.words}
            aria-label={t("search.replace")}
            placeholder={t("search.replace")}
            value={by}
            onChange={(event) => change({ by: event.target.value })}
            onFocus={begin}
            onKeyDown={(event) => { if (entered(event) && can) one(); }}
          />
          <div className={styles.replace}>
            <Button disabled={!can} onClick={one}>{t("search.replace")}</Button>
            <Button disabled={!can} onClick={all}>{t("search.replaceAll")}</Button>
          </div>
        </div>
      )}
      {replacing && matches > 0 && !can && <p className={styles.note}>{tEditor("notebook.replacesNothing")}</p>}
    </div>
  );
}
