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
  const focused = useRef<{ button: HTMLButtonElement; index: number } | null>(null);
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

  // 外部の改題や移動で注目行が未表示の範囲まで移ったら、全件を一気に描かずに
  // 同じ位置の行からキー操作を続けられるようにする。別の操作に移った場合は奪わない。
  useLayoutEffect(() => {
    const previous = focused.current;
    const tree = list.current;
    if (!previous || previous.button.isConnected || !tree) return;
    focused.current = null;
    if (document.activeElement !== document.body || tree.closest('[hidden], [inert], [aria-hidden="true"]')) return;
    const index = Math.min(previous.index, tree.children.length - 1);
    tree.children[index]?.querySelector<HTMLButtonElement>("[data-tree-item]")?.focus();
  }, [rows]);

  return (
    <div className={styles.list}>
      <ul
        ref={list}
        className={styles.tree}
        role="tree"
        aria-label={label}
        onKeyDown={onKeyDown}
        onBlurCapture={() => {
          const previous = focused.current;
          // DOM の差し替えで blur が先に届く場合は、上の layout effect を待つ。
          queueMicrotask(() => {
            if (focused.current === previous) focused.current = null;
          });
        }}
        onFocusCapture={(event) => {
          const button = event.target.closest<HTMLButtonElement>("[data-tree-item]");
          if (button) focused.current = { button, index: Array.prototype.indexOf.call(event.currentTarget.children, button.parentElement) };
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
