"use client";

import { DropdownMenu as MenuPrimitive } from "radix-ui";
import { useLayoutEffect, useRef, useState, type ComponentPropsWithoutRef, type ReactNode, type SyntheticEvent } from "react";
import { createPortal } from "react-dom";

import { MenuPortalHostProvider, MenuSubTrigger } from "./Menu";
import styles from "./Menu.module.css";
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
 * - 置き場所: `Menu` と同じく、ダイアログの中で開いたらそのダイアログの背面 (フォーカスの範囲)、それ以外は
 *   body。トリガーが無いので、`point` にある要素 (無ければ焦点のある要素) から決める。
 * - メニューの中の操作は React の親 (キャンバスなど) へ伝えない。メニューは呼び出し側の React の木の中に
 *   描かれるので、伝えると、キャンバスがクリックを図形の選択やドラッグの始まりと、キーを図形の移動・削除と、
 *   右クリックを次のメニューを開く操作と読む。ボタンを離す操作 (pointerup) も、紙面が本文へ焦点を移す
 *   きっかけにするので止める (止めないと、焦点が外へ出たとしてメニューが閉じ、項目のクリックが届かない)。
 */
export function ContextMenu({
  point,
  onClose,
  children,
  className,
  collisionPadding = 8,
  onEscapeKeyDown,
  ...contentProps
}: ContentProps & {
  point: ContextMenuPoint;
  onClose: () => void;
  children: ReactNode;
}) {
  // 開く前に焦点があった所と、メニューの置き場所。どちらも最初に描くとき (メニューがまだ無いとき) に1回だけ決める。
  const [{ returnFocus, portalHost }] = useState(() => findOpeningContext(point));
  const contentRef = useRef<HTMLDivElement | null>(null);
  const menuKey = `${point.x}:${point.y}`;
  // いま開いている面の基準点。開き直して消えた古い面の後始末を、メニューを閉じたときと見分ける。
  const openMenuKeyRef = useRef(menuKey);
  useLayoutEffect(() => {
    openMenuKeyRef.current = menuKey;
  }, [menuKey]);

  if (typeof document === "undefined") {
    return null;
  }
  return (
    // 基準点が変わったら (開いたまま別の所を右クリックした) 新しいメニューとして開き直す。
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
              onCloseAutoFocus={(event) => {
                event.preventDefault();
                // 開き直して古い面が消えただけなら焦点を動かさない。ここで戻すと、焦点が新しい面の外へ出たとして
                // 新しいメニューまで閉じる。
                if (openMenuKeyRef.current !== menuKey) return;
                const active = document.activeElement;
                const focusLeftWithMenu = !active || active === document.body || Boolean(contentRef.current?.contains(active));
                const target = returnFocus;
                if (focusLeftWithMenu && target?.isConnected) target.focus({ preventScroll: true });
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
