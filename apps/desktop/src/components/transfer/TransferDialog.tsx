"use client";

import { Loader2 } from "lucide-react";
import type { ComponentProps, KeyboardEvent, ReactNode } from "react";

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
  action: {
    label: string;
    busyLabel: string;
    busy: boolean;
    disabled?: boolean;
    /** 押せない理由。 */
    reason?: string;
    onPress(): void;
  };
  onClose(): void;
  /** 右側に見せる、これから出る物・入る物。 */
  children: ReactNode;
}

/**
 * 「出力する」と「取り込む」の共通の形。左の列を上から、形式を選ぶ、設定する、押す、の順に進み、右にその物を見せる。
 * PC・Web・iPad で同じ部品を使い、違うのは並ぶ形式だけ (指で押す画面では1行が高くなる)。
 */
export function TransferDialog<T extends string>({
  title, choicesLabel, choices, value, onChange, settings, status, action, onClose, children, ...frame
}: TransferDialogProps<T>) {
  const stopped = action.disabled || action.busy;
  // 開くと、選んである形式に焦点がある。そのまま Enter で出力・取り込みまで進める。
  const pressWithEnter = (event: KeyboardEvent) => {
    if (event.key === "Enter" && !event.repeat && !stopped) action.onPress();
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
              {status ? <div className={styles.status} aria-live="polite">{status}</div> : null}
              <Button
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
