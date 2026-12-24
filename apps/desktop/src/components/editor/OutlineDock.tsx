"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { useT } from "@/lib/i18n/react";
import type { OutlineNavigationItem } from "@/lib/outline-navigation";

import styles from "./OutlineDock.module.css";
import { OutlineList, useReadingItemId } from "./OutlineList";
import { Icon } from "@/components/ui/Icon";

/** ポインタが外れてから畳むまでの猶予。ボタンとカードの隙間を渡る間に閉じないため。 */
const CLOSE_DELAY_MS = 100;

/** 開く要求のあと、カードの行が描かれるのを待つ最大のフレーム数。 */
const FOCUS_RETRY_FRAMES = 30;

interface OutlineDockProps {
  items: readonly OutlineNavigationItem[];
  /** いま選ばれているブロック。見出しならその行を強調する。 */
  selectedId: string | null;
  onSelectItem: (blockId: string) => void;
  /**
   * 値が増えるたびに開いて、強調中 (無ければ先頭) の行へフォーカスを移す。コマンドパレットの
   * 「アウトラインを表示」のように、ポインタを使わずに開きたい入口が使う。
   */
  openRequest?: number;
}

/**
 * 見出し・節・問題の一覧。キャンバス左上の AI タスクの入口 (`AiTaskDock`) の真下に置く。
 * 畳んでいる間は Notion の目次と同じく、項目ごとの短い線を縦に並べたレールだけを出す
 * (線の長さが段の深さ、青い線がいま読んでいる所)。ホバー / フォーカスでその場にカードが開き、
 * 外へ出る・Esc・外側のクリックで閉じる。ダイアログではないので背景は暗くせず、開いたまま
 * 本文をスクロールできる。
 */
export function OutlineDock({ items, selectedId, onSelectItem, openRequest = 0 }: OutlineDockProps) {
  const t = useT("editor");
  const tCommon = useT("common");
  const [expanded, setExpanded] = useState(false);
  const [panelMounted, setPanelMounted] = useState(false);
  const anchorRef = useRef<HTMLDivElement>(null);
  const railRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLElement>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handledOpenRequestRef = useRef(openRequest);
  const readingId = useReadingItemId(items, anchorRef);

  useLayoutEffect(() => {
    const rail = railRef.current;
    if (!rail) return;

    // Move only the clipped rail. Scrolling an ancestor would change the reading position.
    const revealReadingRow = () => {
      if (rail.scrollHeight <= rail.clientHeight) return;
      const row = rail.querySelector<HTMLElement>("[data-reading]");
      if (!row) return;
      const visible = rail.getBoundingClientRect();
      const active = row.getBoundingClientRect();
      if (active.top < visible.top) {
        rail.scrollTop += active.top - visible.top;
      } else if (active.bottom > visible.bottom) {
        rail.scrollTop += active.bottom - visible.bottom;
      }
    };
    revealReadingRow();
    window.addEventListener("resize", revealReadingRow);
    return () => window.removeEventListener("resize", revealReadingRow);
  }, [items, readingId]);

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearCloseTimer, [clearCloseTimer]);

  const openPanel = useCallback(() => {
    clearCloseTimer();
    setPanelMounted(true);
    setExpanded(true);
  }, [clearCloseTimer]);

  const closePanel = useCallback(() => {
    clearCloseTimer();
    setExpanded(false);
  }, [clearCloseTimer]);

  const scheduleClosePanel = useCallback(() => {
    clearCloseTimer();
    closeTimerRef.current = setTimeout(() => {
      closeTimerRef.current = null;
      // キーボードで中を操作している最中は、ポインタが外れただけでは閉じない。
      if (anchorRef.current?.contains(window.document.activeElement)) {
        return;
      }
      setExpanded(false);
    }, CLOSE_DELAY_MS);
  }, [clearCloseTimer]);

  // 開いている間だけ Esc と外側のクリックを見る。
  useEffect(() => {
    if (!expanded) {
      return;
    }
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") {
        return;
      }
      setExpanded(false);
      // 畳んだアイコンへフォーカスが残っていると、その focus で開き直してしまう。
      const active = window.document.activeElement;
      if (active instanceof HTMLElement && anchorRef.current?.contains(active)) {
        active.blur();
      }
    };
    const closeOnOutsideClick = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (target && !anchorRef.current?.contains(target)) {
        setExpanded(false);
      }
    };
    window.addEventListener("keydown", closeOnEscape);
    window.addEventListener("mousedown", closeOnOutsideClick);
    return () => {
      window.removeEventListener("keydown", closeOnEscape);
      window.removeEventListener("mousedown", closeOnOutsideClick);
    };
  }, [expanded]);

  // 開く要求: 開いて、カードが描かれてから強調中 (無ければ先頭) の行へフォーカスを移す。
  // カードは state の更新の次の描画で現れるので、行が見つかるまで数フレーム待つ。
  useEffect(() => {
    if (openRequest === handledOpenRequestRef.current) {
      return;
    }
    handledOpenRequestRef.current = openRequest;
    openPanel();
    let frame = 0;
    let attempts = 0;
    const focusRow = () => {
      const list = listRef.current;
      const target = list?.querySelector<HTMLElement>("[aria-current='location']")
        ?? list?.querySelector<HTMLElement>("button");
      if (target) {
        target.focus({ preventScroll: true });
        return;
      }
      if (attempts < FOCUS_RETRY_FRAMES) {
        attempts += 1;
        frame = window.requestAnimationFrame(focusRow);
      }
    };
    frame = window.requestAnimationFrame(focusRow);
    return () => window.cancelAnimationFrame(frame);
  }, [openPanel, openRequest]);

  // 開いたとき、強調中の行がカードの外にあれば見える位置へ送る。
  useLayoutEffect(() => {
    if (panelMounted) {
      listRef.current?.querySelector<HTMLElement>("[aria-current='location']")?.scrollIntoView({ block: "nearest" });
    }
  }, [panelMounted]);

  const toggleLabel = t("outline.titleWithCount", { replace: { items: items.length } });

  return (
    <div
      className={styles.root}
      ref={anchorRef}
      data-outline-dock=""
      // 入口はキャンバスの中にあるので、そのままだと項目を押した click がキャンバスの
      // 「空きをクリックして選択を解除」へ届き、選んだ見出しの選択がすぐ消える。
      onClick={(event) => event.stopPropagation()}
      onMouseEnter={openPanel}
      onMouseLeave={scheduleClosePanel}
      onFocus={openPanel}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          closePanel();
        }
      }}
    >
      <span className={styles.hoverBridge} aria-hidden="true" />
      <button
        type="button"
        className={`${styles.toggle}${expanded ? ` ${styles.toggleOpen}` : ""}`}
        aria-label={toggleLabel}
        aria-expanded={expanded}
        title={toggleLabel}
        ref={railRef}
        data-outline-rail=""
      >
        {items.map((item) => (
          <span
            key={item.id}
            className={styles.dashRow}
            data-kind={item.kind}
            data-depth={item.depth}
            data-reading={item.id === readingId ? "" : undefined}
            aria-hidden="true"
          >
            <span className={styles.dash} />
          </span>
        ))}
      </button>
      {panelMounted && (
        <div
          className={`${styles.motion} ${expanded ? styles.motionExpanded : styles.motionCollapsing}`}
          onAnimationEnd={() => {
            if (!expanded) {
              setPanelMounted(false);
            }
          }}
        >
          <div className={styles.panel} role="region" aria-label={t("outline.title")}>
            <header className={styles.header}>
              <span className={styles.title}>{t("outline.title")}</span>
              <span className={styles.count}>{items.length}</span>
              <button
                type="button"
                className={styles.close}
                onClick={closePanel}
                title={tCommon("actions.close")}
                aria-label={tCommon("actions.close")}
              >
                <Icon name="close" size={14} />
              </button>
            </header>
            <OutlineList
              items={items}
              selectedId={selectedId}
              readingId={readingId}
              onSelectItem={(blockId) => {
                onSelectItem(blockId);
                closePanel();
              }}
              label={t("outline.title")}
              ref={listRef}
            />
          </div>
        </div>
      )}
    </div>
  );
}
