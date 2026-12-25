"use client";

import { useRef, type KeyboardEvent } from "react";
import { flushSync } from "react-dom";
import { Button, IconButton } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { SearchField } from "@/components/ui/SearchField";
import { TextField } from "@/components/ui/TextField";
import { useT } from "@/lib/i18n/react";
import styles from "./SearchPanel.module.css";

/** 探した結果と、次・前への移動。 */
export interface Found {
  matches: number;
  /** いま見せているのが何番目か (1 から)。分からなければ件数だけを出す。 */
  at?: number;
  next(): void;
  previous(): void;
}

/** 見つけた文字の置き換え。 */
export interface Replacing {
  open: boolean;
  setOpen(open: boolean): void;
  by: string;
  setBy(by: string): void;
  /** 置き換えの欄に入ったとき。どれが変わるかを先に見せる。 */
  begin?(): void;
  /** 置き換えられるものがあるか。 */
  can: boolean;
  one(): void;
  all(): void;
}

/** 変換を確定する Enter は、次へ進む操作ではない。 */
const entered = (event: KeyboardEvent) => event.key === "Enter" && !event.nativeEvent.isComposing;

/**
 * 教材の中の検索と置換。PC のツールバーと iPad の「検索」が、同じこの中身を出す。欄とボタンは1行に並び、
 * 幅が足りない所ではボタンが次の行へ折り返す。何をどう探すかと、開いているかは呼び出し側が持つ。
 */
export function SearchPanel({ query, change, found: { matches, at, next, previous }, replacing }: {
  query: string;
  change(query: string): void;
  found: Found;
  replacing?: Replacing;
}) {
  const t = useT("chrome"), tEditor = useT("editor"), field = useRef<HTMLInputElement>(null);
  /** iPad のキーボードは、押している間に欄へ入ったときだけ残る。 */
  const toggle = ({ open, setOpen }: Replacing) => { flushSync(() => setOpen(!open)); field.current?.focus(); };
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
          onChange={change}
          onKeyDown={(event) => { if (entered(event) && matches) (event.shiftKey ? previous : next)(); }}
          trailing={<span role="status">{at ? tEditor("notebook.searchAt", { at, matches }) : query.trim() ? t("search.matchCount", { matches }) : ""}</span>}
        />
        <div className={styles.steps}>
          {replacing && (
            <IconButton tone="ghost" size="sm" label={replacing.open ? t("search.closeReplace") : t("search.openReplace")} aria-expanded={replacing.open} onClick={() => toggle(replacing)}>
              <Icon name="replace" size={16} />
            </IconButton>
          )}
          <IconButton tone="ghost" size="sm" label={t("search.previous")} disabled={!matches} onClick={previous}><Icon name="findPrevious" size={16} /></IconButton>
          <IconButton tone="ghost" size="sm" label={t("search.next")} disabled={!matches} onClick={next}><Icon name="findNext" size={16} /></IconButton>
        </div>
      </div>
      {replacing?.open && (
        <div className={styles.row}>
          <TextField
            ref={field}
            className={styles.words}
            aria-label={t("search.replace")}
            placeholder={t("search.replace")}
            value={replacing.by}
            onChange={(event) => replacing.setBy(event.target.value)}
            onFocus={replacing.begin}
            onKeyDown={(event) => { if (entered(event) && replacing.can) replacing.one(); }}
          />
          <div className={styles.replace}>
            <Button disabled={!replacing.can} onClick={replacing.one}>{t("search.replace")}</Button>
            <Button disabled={!replacing.can} onClick={replacing.all}>{t("search.replaceAll")}</Button>
          </div>
        </div>
      )}
      {replacing?.open && matches > 0 && !replacing.can && <p className={styles.note}>{tEditor("notebook.replacesNothing")}</p>}
    </div>
  );
}
