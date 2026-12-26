"use client";

import { Loader2 } from "lucide-react";
import type { ComponentProps, KeyboardEvent, ReactNode, Ref } from "react";

import { Button } from "@/components/ui/Button";
import { ChoiceGroup, type ChoiceGroupOption } from "@/components/ui/ChoiceGroup";
import { ModalBody, ModalFrame, ModalHeader } from "@/components/ui/Modal";

import styles from "./TransferDialog.module.css";

interface TransferDialogProps<T extends string> extends Pick<ComponentProps<typeof ModalFrame>, "size" | "portal" | "surfaceClassName" | "onDragOver" | "onDragLeave" | "onDrop"> {
  title: string;
  /** 一覧の名前。 */
  choicesLabel: string;
  choices: readonly ChoiceGroupOption<T>[];
  value: T;
  onChange(value: T): void;
  /** 選んだ形式の設定。無い形式では出さない。 */
  settings?: ReactNode;
  /** ボタンのすぐ上に出す、いまの様子 (ページ数、変換の進み)。 */
  status?: ReactNode;
  /** できなかった理由。様子の代わりに出す。もう一度試すボタンは、すぐ下の「出力する」「取り込む」。 */
  error?: string | null;
  action: {
    label: string;
    busyLabel: string;
    busy: boolean;
    disabled?: boolean;
    /** 押せない理由。 */
    reason?: string;
    onPress(): void;
  };
  /** ボタンへ焦点を移すとき (取り込むものが決まったとき) のための入口。 */
  pressRef?: Ref<HTMLButtonElement>;
  /** 一覧で Enter を押したとき。省くと、ボタンを押したのと同じ。 */
  onEnter?(): void;
  onClose(): void;
  /** 右側に見せる、これから出る物・入る物。 */
  children: ReactNode;
}

/**
 * 「出力する」と「取り込む」の共通の形。左の列を上から、形式を選ぶ、設定する、押す、の順に進み、右にその物を見せる。
 * PC・Web・iPad で同じ部品を使い、違うのは並ぶ形式だけ (指で押す画面では1行が高くなる)。
 */
export function TransferDialog<T extends string>({
  title, choicesLabel, choices, value, onChange, settings, status, error, action, pressRef, onEnter, onClose, children, ...frame
}: TransferDialogProps<T>) {
  const stopped = action.disabled || action.busy;
  // 開くと、選んである形式に焦点がある。そのまま Enter で次へ進める。
  const pressWithEnter = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || event.repeat || action.busy) return;
    if (onEnter) onEnter();
    else if (!stopped) action.onPress();
  };
  return (
    <ModalFrame open onDismiss={onClose} {...frame}>
      <ModalHeader title={title} onClose={onClose} />
      <ModalBody className={styles.body} padding="none" scroll="hidden">
        <div className={styles.frame}>
          <div className={styles.side}>
            <div className={styles.choices} onKeyDown={pressWithEnter}>
              <ChoiceGroup layout="rows" modalInitialFocus aria-label={choicesLabel} options={choices} value={value} onChange={onChange} />
            </div>
            {settings ? <div className={styles.settings}>{settings}</div> : null}
            <div className={styles.action}>
              {error ? <div className={styles.error} role="alert">{error}</div>
                : status ? <div className={styles.status} aria-live="polite">{status}</div> : null}
              <Button
                ref={pressRef}
                className={styles.press}
                tone="primary"
                size="lg"
                aria-busy={action.busy || undefined}
                disabled={stopped}
                title={action.reason}
                onClick={action.onPress}
              >
                {action.busy ? <Loader2 className="save-state-spinner" size={16} aria-hidden="true" /> : null}
                {action.busy ? action.busyLabel : action.label}
              </Button>
            </div>
          </div>
          <div className={styles.pane}>{children}</div>
        </div>
      </ModalBody>
    </ModalFrame>
  );
}

/** 選んだ形式の設定の1まとまり。小さい見出しと、選ぶもの。 */
export function TransferSetting({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className={styles.setting} role="group" aria-label={label}>
      <span className={styles.settingLabel} aria-hidden="true">{label}</span>
      {children}
    </div>
  );
}
