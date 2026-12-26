"use client";

import { useEffect, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";

import type { OutlineNavigationItem } from "@/lib/outline-navigation";

import styles from "./OutlineDock.module.css";

/** 本文の表示域の上からこの割合までに頭が入った最後の項目を「いま読んでいる所」とする。 */
const READING_LINE_RATIO = 0.3;

function findScrollParent(element: HTMLElement | null): HTMLElement | null {
  let current = element?.parentElement ?? null;
  while (current) {
    const overflowY = window.getComputedStyle(current).overflowY;
    if ((overflowY === "auto" || overflowY === "scroll") && current.scrollHeight > current.clientHeight) {
      return current;
    }
    current = current.parentElement;
  }
  return null;
}

/** 画面のどの高さから始まるか。まだ描かれていなければ無し。 */
type TopOf = (item: OutlineNavigationItem) => number | undefined;
export const blockTop: TopOf = ({ id }) => window.document.getElementById(id)?.getBoundingClientRect().top;

/**
 * 本文のスクロール位置から、いま読んでいる項目の id を返す (Notion の目次と同じ考え方)。
 * 表示域の上 3 割の線より上に頭がある最後の項目。どれも線より下なら先頭。`inside` は本文と同じスクロールの中の要素。
 * `topOf` は本文のブロックでない項目もあるときに渡す。
 */
export function useReadingItemId(items: readonly OutlineNavigationItem[], inside: RefObject<HTMLElement | null> | HTMLElement, topOf = blockTop) {
  const [readingId, setReadingId] = useState<string | null>(items[0]?.id ?? null);

  useEffect(() => {
    let frame = 0;
    const measure = () => {
      frame = 0;
      const scroller = findScrollParent("current" in inside ? inside.current : inside);
      const viewTop = scroller ? scroller.getBoundingClientRect().top : 0;
      const viewHeight = scroller ? scroller.clientHeight : window.innerHeight;
      const line = viewTop + viewHeight * READING_LINE_RATIO;
      let next: string | null = items[0]?.id ?? null;
      for (const item of items) {
        const top = topOf(item);
        if (top === undefined) {
          continue;
        }
        if (top <= line) {
          next = item.id;
        } else {
          break;
        }
      }
      setReadingId((current) => (current === next ? current : next));
    };
    const schedule = () => {
      if (!frame) {
        frame = window.requestAnimationFrame(measure);
      }
    };
    measure();
    // 本文のスクロール要素は描画のたびに替わり得るので、capture で全スクロールを拾う。
    window.document.addEventListener("scroll", schedule, { capture: true, passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      window.document.removeEventListener("scroll", schedule, { capture: true });
      window.removeEventListener("resize", schedule);
      if (frame) {
        window.cancelAnimationFrame(frame);
      }
    };
  }, [inside, items, topOf]);

  return readingId;
}

function moveFocus(event: ReactKeyboardEvent<HTMLElement>) {
  const keys = ["ArrowDown", "ArrowUp", "Home", "End"];
  if (!keys.includes(event.key)) {
    return;
  }
  const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button"));
  if (buttons.length === 0) {
    return;
  }
  const index = buttons.indexOf(window.document.activeElement as HTMLButtonElement);
  const next = event.key === "Home"
    ? 0
    : event.key === "End"
      ? buttons.length - 1
      : Math.min(buttons.length - 1, Math.max(0, index + (event.key === "ArrowDown" ? 1 : -1)));
  event.preventDefault();
  buttons[next]?.focus();
}

/** 見出し・節・問題の行。`OutlineDock` のカードと、iPad のページ一覧の中 (`NotebookOutline`) が同じものを出す。 */
export function OutlineList({ items, selectedId, readingId, onSelectItem, label, ref }: {
  items: readonly OutlineNavigationItem[];
  selectedId: string | null;
  readingId: string | null;
  onSelectItem: (blockId: string) => void;
  label: string;
  ref?: RefObject<HTMLElement | null>;
}) {
  return (
    <nav className={styles.list} ref={ref} aria-label={label} onKeyDown={moveFocus}>
      {items.map((item) => {
        const selected = selectedId === item.id;
        return (
          <button
            key={item.id}
            type="button"
            className={`${styles.item}${selected ? ` ${styles.itemSelected}` : ""}`}
            data-kind={item.kind}
            data-depth={item.depth}
            data-reading={item.id === readingId ? "" : undefined}
            style={{ "--outline-depth": item.depth } as CSSProperties}
            aria-current={selected ? "location" : undefined}
            title={item.number ? `${item.number} ${item.title}` : item.title}
            onClick={() => onSelectItem(item.id)}
          >
            {item.number ? <span className={styles.number}>{item.number}</span> : null}
            <span className={styles.label}>{item.title}</span>
          </button>
        );
      })}
    </nav>
  );
}
