"use client";

import { memo, useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEventHandler, ReactNode } from "react";

import { WorkspaceSearchMore } from "@/components/workspace/WorkspaceSearchMore";
import type { FileTreeRow } from "../model/files-tree-model";
import styles from "./FilesPanel.module.css";

const BATCH_SIZE = 100;

interface TreeRows {
  rows: readonly FileTreeRow[];
  children: (row: FileTreeRow, index: number) => ReactNode;
}

// 行を親の直下で ID ごとに保つ。追加時は既存行を描き直さず、改名で100行目を
// またいでも同じボタンにフォーカスが残るように、ページ単位ではまとめない。
const Entry = memo(function Entry({ row, index, children }: {
  row: FileTreeRow;
  index: number;
  children: TreeRows["children"];
}) {
  return children(row, index);
});

/** 変動する題名や検索パスの高さを決め打ちせず、スクロールに合わせて一覧の続きを出す。 */
export function FileTreeList({ rows, children, label, onKeyDown }: TreeRows & {
  label: string;
  onKeyDown: KeyboardEventHandler<HTMLUListElement>;
}) {
  const [limit, setLimit] = useState(BATCH_SIZE);
  const list = useRef<HTMLUListElement>(null);
  const more = useRef<HTMLDivElement>(null);
  const focusNext = useRef<number | null>(null);
  const remaining = rows.length - limit;

  const showMore = () => {
    if (remaining <= 0) return;
    // ボタンを押した場合のみ、ボタンが消えても焦点を次の行に渡す。スクロールでは奪わない。
    if (more.current?.contains(document.activeElement)) focusNext.current = limit;
    setLimit(limit + BATCH_SIZE);
  };
  useLayoutEffect(() => {
    const index = focusNext.current;
    if (index === null) return;
    focusNext.current = null;
    list.current?.children[index]?.querySelector<HTMLButtonElement>("[data-tree-item]")?.focus();
  }, [limit]);

  return (
    <div className={styles.list}>
      <ul
        ref={list}
        className={styles.tree}
        role="tree"
        aria-label={label}
        onKeyDown={onKeyDown}
        onFocusCapture={(event) => {
          // 次の ↓ / Tab を押す前に続きが必要。IntersectionObserver の発火を待たない。
          if (event.currentTarget.lastElementChild?.contains(event.target)) showMore();
        }}
      >
        {rows.slice(0, limit).map((row, index) => (
          <Entry key={row.node.kind + ":" + row.node.id} row={row} index={index}>{children}</Entry>
        ))}
      </ul>
      {remaining > 0 && (
        <div ref={more}>
          <WorkspaceSearchMore remaining={remaining} onShowMore={showMore} />
        </div>
      )}
    </div>
  );
}
