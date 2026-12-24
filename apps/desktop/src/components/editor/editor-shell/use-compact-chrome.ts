import { useEffect } from "react";
import type { RefObject } from "react";

/**
 * タイトル行が文字付きのまま重ならずに収まる最小の幅。メニュー・共有・過去の版・問題を報告・
 * ワークスペースを並べたときの実測 (約 800px) に余裕を足した値。これより狭い列は文字を省く。
 */
export const COMPACT_CHROME_MAX_WIDTH = 820;

/**
 * 右上の知らせ (`UnsharedTitleStatus`・`SetAsideStatus`) の文言まで、文字付きのまま収まる最小の幅。英語の実測
 * (約 1200px) に余裕を足した値。これより狭い列では、知らせが出ている間だけ文字を省く。
 */
export const NOTICE_CHROME_MAX_WIDTH = 1220;

/**
 * 右のサイドバーを開くと、タイトル・メニュー・本文の列はその分だけ狭くなる。クロームの配置は
 * ウィンドウの幅ではなくこの列の幅で決まるので、狭くなったら `.app-shell` に印を付ける
 * (`data-chrome-compact`、知らせが出ている間の `data-chrome-notice-compact`)。印があるときの見た目は
 * controls.css が決める。
 *
 * あわせてメニュー (ファイル・挿入…) の幅を `--app-menu-width` として `.app-shell` に渡し、印
 * `data-app-menu-measured` を付ける。印があるあいだ、メニューは行の幅いっぱいの範囲に置き、教材タブは
 * その幅だけ右から始める。メニューの幅がタイトルの列の下限にならなくなるので、狭いときに縮むのは
 * タイトルだけになり、共有・過去の版などのボタンは押しつぶされない。
 */
export function useCompactChrome(shellRef: RefObject<HTMLElement | null>, layoutKey: string) {
  useEffect(() => {
    const shell = shellRef.current;
    const header = shell?.querySelector<HTMLElement>(":scope > .editor-menubar");
    if (!shell || !header || typeof ResizeObserver === "undefined") return;
    const findMenu = () => header.querySelector<HTMLElement>(":scope > .menubar-row .app-menu-list");
    const apply = () => {
      const narrowerThan = (width: number) => header.clientWidth > 0 && header.clientWidth < width;
      if (narrowerThan(COMPACT_CHROME_MAX_WIDTH)) shell.dataset.chromeCompact = "true";
      else delete shell.dataset.chromeCompact;
      if (narrowerThan(NOTICE_CHROME_MAX_WIDTH)) shell.dataset.chromeNoticeCompact = "true";
      else delete shell.dataset.chromeNoticeCompact;
      // 隠れていて幅が測れないときは印を外し、メニューの幅で列を決める従来の並びに戻す。
      const menuWidth = findMenu()?.offsetWidth ?? 0;
      if (menuWidth > 0) {
        shell.style.setProperty("--app-menu-width", `${menuWidth}px`);
        shell.dataset.appMenuMeasured = "true";
      } else {
        shell.style.removeProperty("--app-menu-width");
        delete shell.dataset.appMenuMeasured;
      }
    };
    apply();
    const observer = new ResizeObserver(apply);
    observer.observe(header);
    // 表示言語の切り替えなどでメニューの幅だけが変わることもある。
    const menu = findMenu();
    if (menu) observer.observe(menu);
    return () => {
      observer.disconnect();
      shell.style.removeProperty("--app-menu-width");
      delete shell.dataset.appMenuMeasured;
      delete shell.dataset.chromeCompact;
      delete shell.dataset.chromeNoticeCompact;
    };
  }, [shellRef, layoutKey]);
}
