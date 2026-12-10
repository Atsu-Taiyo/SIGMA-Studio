"use client";

import { DropdownMenu as MenuPrimitive } from "radix-ui";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type KeyboardEvent,
  type MutableRefObject,
  type ReactNode,
  type SyntheticEvent,
} from "react";
import { createPortal } from "react-dom";

import { MenuPortalHostProvider, MenuSubTrigger } from "./Menu";
import styles from "./Menu.module.css";
import { returnModalFocusTo } from "./Modal";
import { POPOVER_LAYER_PROPS, stopEscapePropagation } from "./popover-layer";

export {
  MenuGroup as ContextMenuGroup,
  MenuLabel as ContextMenuLabel,
  MenuRadioGroup as ContextMenuRadioGroup,
  MenuRadioItem as ContextMenuRadioItem,
  MenuSeparator as ContextMenuSeparator,
  MenuSub as ContextMenuSub,
  MenuSubContent as ContextMenuSubContent,
} from "./Menu";

function join(...names: Array<string | false | null | undefined>): string {
  return names.filter(Boolean).join(" ");
}

/** 画面 (viewport) の座標。メニューの左上がここに来る。 */
export interface ContextMenuPoint {
  x: number;
  y: number;
}

/** 開く前に焦点があった所 (閉じたら戻す) と、メニューを描く所 (開いた所を含むダイアログ、無ければ body)。 */
function findOpeningContext(point: ContextMenuPoint): { returnFocus: HTMLElement | null; portalHost: HTMLElement | null } {
  if (typeof document === "undefined") {
    return { returnFocus: null, portalHost: null };
  }
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  // jsdom には elementFromPoint が無い。座標が数でないとき (座標を持たない合成イベント) は焦点のある要素で決める。
  const pointed = typeof document.elementFromPoint === "function" && Number.isFinite(point.x) && Number.isFinite(point.y)
    ? document.elementFromPoint(point.x, point.y)
    : null;
  const origin = pointed ?? active;
  return { returnFocus: active, portalHost: origin?.closest<HTMLElement>("[data-modal-backdrop]") ?? null };
}

type ContentProps = Omit<
  ComponentPropsWithoutRef<typeof MenuPrimitive.Content>,
  "side" | "align" | "sideOffset" | "alignOffset" | "onCloseAutoFocus" | "children"
>;

function stopReactPropagation(event: SyntheticEvent) {
  event.stopPropagation();
}

/** メニューの中に置いた、項目ではない入力欄 (図形のメニューの不透明度のスライダーなど)。 */
const MENU_CONTROL_SELECTOR = 'input:not([type="hidden"]), select, textarea, button:not([role^="menuitem"])';

/**
 * Radix はメニューの中の Tab を止める (項目は矢印キーで巡る)。そのままでは、項目ではない入力欄にキーボードで
 * 届かない。入力欄があるときだけ、Tab で入力欄へ入り、Tab・Shift+Tab で入力欄の間を移り、端から出ると入る前の
 * 項目へ戻す (入る前がメニュー自体なら、キー操作中の Radix は最初の項目へ焦点を移す)。焦点はメニューの外へ
 * 出さない (出ると、焦点が外へ出たとしてメニューが閉じる)。
 */
function moveTabFocusAmongControls(event: KeyboardEvent<HTMLDivElement>, itemBeforeControlsRef: MutableRefObject<HTMLElement | null>) {
  const content = event.currentTarget;
  const controls = Array.from(content.querySelectorAll<HTMLElement>(MENU_CONTROL_SELECTOR)).filter(
    (control) => !control.matches(":disabled") && control.closest("[data-radix-menu-content]") === content,
  );
  if (controls.length === 0) {
    return;
  }
  event.preventDefault();
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const index = active ? controls.indexOf(active) : -1;
  if (index === -1) {
    itemBeforeControlsRef.current = active && content.contains(active) ? active : null;
    controls[event.shiftKey ? controls.length - 1 : 0].focus();
    return;
  }
  const next = controls[index + (event.shiftKey ? -1 : 1)];
  if (next) {
    next.focus();
    return;
  }
  const item = itemBeforeControlsRef.current;
  const back = item?.isConnected ? item : content.querySelector<HTMLElement>('[role^="menuitem"]:not([data-disabled])') ?? content;
  back.focus();
}

/**
 * 右クリックメニュー (`role="menu"`)。何を右クリックしたか (当たり判定) と、いつ開いていつ閉じるかは
 * 呼び出し側が持ち、開いている間だけこの部品を描く。項目は `ContextMenuItem` と、`Menu` と同じ
 * サブメニュー・ラジオ・区切りを使う。
 *
 * Radix の ContextMenu ではなく、`Menu` と同じ DropdownMenu を `point` に置いた見えない基準点から開く。
 * 紙面・図形・表・教材一覧のメニューは、右クリックのほかにブロックのつまみ・「…」ボタン・外からの要求
 * からも開き、ボタンの近くに出す位置は呼び出し側が決める。ContextMenu.Trigger は右クリックした
 * ポインタの位置にしか開けず、既存の当たり判定が `preventDefault` すると開かない。
 *
 * - 位置: 左上を `point` に置き、右に入らなければポインタの左へ折り返し、下に入らなければ画面の内側へ
 *   押し上げる (Radix の ContextMenu と同じ `side="right"`・`align="start"`)。
 * - キー操作・サブメニュー・外側の操作で閉じることは `Menu` と同じく Radix が持つ。最初の `Esc` では
 *   メニューだけを閉じる。
 * - 焦点: 開くとメニューへ移り、閉じたとき焦点がメニューと一緒に消えていれば、開く前の場所 (本文・
 *   キャンバス・一覧の行) へ戻す。項目の操作が焦点を別の所 (名前の入力欄など) へ移したときは動かさない。
 *   項目がダイアログを開いたときは、ダイアログを閉じたら開く前の場所へ戻る (`returnModalFocusTo`)。
 *   開いたまま別の所で開き直したときは、その操作で焦点が移った所 (別の行・別の「…」) を開く前の場所とする。
 *   呼び出し側が開いたボタンを `returnFocusTo` で渡したときは、そのボタンへ戻す。
 * - 開き直し: 開いたまま基準点か `targetKey` (何に対して開いたか) が変わったら、新しいメニューとして開き直す。
 *   ボタンの下に出す位置を画面の端で押し戻すメニューは、別の対象でも同じ座標になるので、対象を `targetKey` で渡す。
 * - 置き場所: `Menu` と同じく、ダイアログの中で開いたらそのダイアログの背面 (フォーカスの範囲)、それ以外は
 *   body。トリガーが無いので、`point` にある要素 (無ければ焦点のある要素) から決める。
 * - メニューの中の操作は React の親 (キャンバスなど) へ伝えない。メニューは呼び出し側の React の木の中に
 *   描かれるので、伝えると、キャンバスがクリックを図形の選択やドラッグの始まりと、キーを図形の移動・削除と、
 *   右クリックを次のメニューを開く操作と読む。ボタンを離す操作 (pointerup) も、紙面が本文へ焦点を移す
 *   きっかけにするので止める (止めないと、焦点が外へ出たとしてメニューが閉じ、項目のクリックが届かない)。
 * - 項目を実行するのは、メニューの中で押し始めた主ボタン (マウスの左ボタン・タッチ・ペン先) の操作とキー操作だけ。
 *   メニューを開いた操作から続く解放 (右ボタンを押して開き、そのまま項目の上で離す) と、開いているメニューの中で
 *   右ボタンや Control+クリック (macOS) を押し直して別の項目の上で離す操作では、どの項目も実行しない。
 * - メニューの中に項目ではない入力欄 (スライダーなど) があれば、Tab で入り、Tab・Shift+Tab で項目へ戻る。
 */
export function ContextMenu({
  point,
  targetKey,
  returnFocusTo,
  onClose,
  children,
  className,
  collisionPadding = 8,
  onEscapeKeyDown,
  onKeyDown,
  ...contentProps
}: ContentProps & {
  point: ContextMenuPoint;
  /** 何に対して開いたか (素材の ID など)。変わったら、座標が同じでも新しいメニューとして開き直す。 */
  targetKey?: string;
  /** 閉じたら焦点を戻す所 (メニューを開いたボタン)。渡さなければ、開く前に焦点のあった所。 */
  returnFocusTo?: HTMLElement | null;
  onClose: () => void;
  children: ReactNode;
}) {
  // いま開いているメニューの見分け。対象か基準点が変わったら、開いたまま別の所で開き直した。
  const menuKey = `${targetKey ?? ""}@${point.x}:${point.y}`;
  // 開く前に焦点があった所と、メニューの置き場所。どちらも最初に描くとき (メニューがまだ無いとき) に決める。
  const [opening, setOpening] = useState(() => ({ menuKey, ...findOpeningContext(point) }));
  // 開いたまま別の所で開き直したとき (別の行の右クリック・別の素材の「…」) は、戻す所をその操作で焦点が移った所に
  // 決め直す。最初の所のままだと、開き直したメニューの項目が開いたダイアログを閉じたとき、最初の対象へ戻る。
  // 焦点がメニューの中か body に残っていれば (開き直した操作が焦点を動かさなかった)、前の所のままにする。
  if (opening.menuKey !== menuKey) {
    const active = typeof document === "undefined" ? null : document.activeElement;
    const movedToTarget = active instanceof HTMLElement && active !== document.body && !active.closest("[data-radix-menu-content]");
    setOpening({ ...opening, menuKey, returnFocus: movedToTarget ? active : opening.returnFocus });
  }
  const { portalHost } = opening;
  const returnFocus = returnFocusTo ?? opening.returnFocus;
  const contentRef = useRef<HTMLDivElement | null>(null);
  // いま開いている面の見分け。開き直して消えた古い面の後始末を、メニューを閉じたときと見分ける。
  const openMenuKeyRef = useRef(menuKey);
  useLayoutEffect(() => {
    openMenuKeyRef.current = menuKey;
  }, [menuKey]);
  // いまのボタンの押し下げが、メニューの中で始まった主ボタンの押し下げか。どこで押しても window で一度消し
  // (React より先に届く)、メニューの中の主ボタンなら下の包みで立てる。開いた操作の押し下げはメニューができる前
  // なので、立っていない。
  const primaryPressStartedInMenuRef = useRef(false);
  useEffect(() => {
    const forgetPress = () => {
      primaryPressStartedInMenuRef.current = false;
    };
    window.addEventListener("pointerdown", forgetPress, true);
    return () => window.removeEventListener("pointerdown", forgetPress, true);
  }, []);
  // Tab で入力欄へ入る前に焦点のあった項目。入力欄から出るとここへ戻す。
  const itemBeforeControlsRef = useRef<HTMLElement | null>(null);

  if (typeof document === "undefined") {
    return null;
  }
  return (
    // 対象か基準点が変わったら (開いたまま別の所を右クリックした・別の「…」を押した) 新しいメニューとして開き直す。
    // Radix は基準点の大きさの変化しか見ないので、同じ面のまま動かすと元の位置に残る。
    <MenuPortalHostProvider value={portalHost}>
      <MenuPrimitive.Root key={menuKey} open modal={false} onOpenChange={(open) => { if (!open) onClose(); }}>
        {createPortal(
          <MenuPrimitive.Trigger asChild>
            <span
              aria-hidden="true"
              data-context-menu-anchor=""
              style={{ position: "fixed", left: point.x, top: point.y, width: 0, height: 0, pointerEvents: "none" }}
            />
          </MenuPrimitive.Trigger>,
          document.body,
        )}
        <MenuPrimitive.Portal container={portalHost ?? undefined}>
          {/* Radix は面を位置合わせ用の包み (popper wrapper) に入れる。右クリックを離した所が包みの角
              (面の角丸の外) に当たることがあるので、包みごと囲んで止める。 */}
          <div
            style={{ display: "contents" }}
            onPointerDownCapture={(event) => {
              // タッチとペン先の接触も button 0 で届く。右ボタン・中ボタン・ペンの横のボタンは立てない。
              primaryPressStartedInMenuRef.current = event.button === 0;
            }}
            onPointerUpCapture={(event) => {
              // Radix の項目は、その上で押し始めていない pointerup を click に変えて実行する (左ボタンを押したまま
              // 項目へ動かして離すと選ぶ)。その変換は、メニューの中で押し始めた主ボタンの解放にだけ許す。
              if (event.button !== 0 || !primaryPressStartedInMenuRef.current) event.preventDefault();
            }}
            onPointerDown={stopReactPropagation}
            onPointerMove={stopReactPropagation}
            onPointerUp={stopReactPropagation}
            onMouseDown={stopReactPropagation}
            onMouseUp={stopReactPropagation}
            onClick={stopReactPropagation}
            onDoubleClick={stopReactPropagation}
            onKeyDown={stopReactPropagation}
            onKeyUp={stopReactPropagation}
            onContextMenu={(event) => {
              // macOS の Control+クリックは button 0 の押し下げで始まり、解放より先に contextmenu が届く。
              // 右クリックとして扱い、続く解放では項目を実行しない。
              primaryPressStartedInMenuRef.current = false;
              event.preventDefault();
              event.stopPropagation();
            }}
          >
            <MenuPrimitive.Content
              // 見えない基準点は名前を持たないので、名前は `aria-label` で付ける (無ければ名前なし)。
              aria-labelledby={undefined}
              {...contentProps}
              {...POPOVER_LAYER_PROPS}
              ref={contentRef}
              side="right"
              align="start"
              sideOffset={0}
              collisionPadding={collisionPadding}
              className={join("ui-menu", styles.content, className)}
              onEscapeKeyDown={stopEscapePropagation(onEscapeKeyDown)}
              onKeyDown={(event) => {
                onKeyDown?.(event);
                if (!event.defaultPrevented && event.key === "Tab") moveTabFocusAmongControls(event, itemBeforeControlsRef);
              }}
              onCloseAutoFocus={(event) => {
                event.preventDefault();
                // 開き直して古い面が消えただけなら焦点を動かさない。ここで戻すと、焦点が新しい面の外へ出たとして
                // 新しいメニューまで閉じる。
                if (openMenuKeyRef.current !== menuKey) return;
                const active = document.activeElement;
                const focusLeftWithMenu = !active || active === document.body || Boolean(contentRef.current?.contains(active));
                const target = returnFocus;
                if (focusLeftWithMenu && target?.isConnected) target.focus({ preventScroll: true });
                // 項目がダイアログを開いたときは、閉じたら開く前の場所へ戻るように、その場所をダイアログに渡す。
                else if (!focusLeftWithMenu && active && target?.isConnected) returnModalFocusTo(active, target);
              }}
            >
              {children}
            </MenuPrimitive.Content>
          </div>
        </MenuPrimitive.Portal>
      </MenuPrimitive.Root>
    </MenuPortalHostProvider>
  );
}

/**
 * 右クリックメニューの項目。アイコン・文言・ショートカットを並べ、`danger` で削除などの取り消しにくい
 * 操作を赤で示す。読み上げの名前は文言だけ (アイコンとショートカットは読ませない)。
 */
export function ContextMenuItem({
  icon,
  shortcut,
  danger = false,
  className,
  children,
  ...props
}: Omit<ComponentPropsWithoutRef<typeof MenuPrimitive.Item>, "children"> & {
  icon?: ReactNode;
  shortcut?: string;
  danger?: boolean;
  children: ReactNode;
}) {
  return (
    <MenuPrimitive.Item {...props} className={join(styles.item, danger && styles.danger, className)}>
      {icon && <span className={styles.icon} aria-hidden="true">{icon}</span>}
      <span className={styles.text}>{children}</span>
      {shortcut && <kbd className={styles.shortcut} aria-hidden="true">{shortcut}</kbd>}
    </MenuPrimitive.Item>
  );
}

/** サブメニューを開く項目。`ContextMenuItem` と同じくアイコンを前に置ける。 */
export function ContextMenuSubTrigger({
  icon,
  children,
  ...props
}: Omit<ComponentPropsWithoutRef<typeof MenuSubTrigger>, "children"> & {
  icon?: ReactNode;
  children: ReactNode;
}) {
  return (
    <MenuSubTrigger {...props}>
      {icon && <span className={styles.icon} aria-hidden="true">{icon}</span>}
      <span className={styles.text}>{children}</span>
    </MenuSubTrigger>
  );
}
