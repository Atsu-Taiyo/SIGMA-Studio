"use client";

// 通常のAIチャット入力欄(AiEditPanel / AiRunCardComposer)と見た目・挙動を揃えた、
// メンション/添付/モデル選択なしの最小構成テキストフィールド。AI設定ダイアログの
// スキル編集画面「AIに下書きさせる」と、iPad の「SIGMA AI に質問」で使う。チャット側のコンポーザーは
// mentions/attachments/run-controllerと密結合な状態機械を抱えているため、それらを
// 再利用せず、共通のグローバルCSSクラス(`ai-chat-input-shell` / `ai-chat-input`)と
// 共通の IconButton (送信・停止) だけを再利用して見た目を一致させる(挙動は本コンポーネントが
// 単独で持つ制御コンポーネント)。
//
import { forwardRef } from "react";
import type { KeyboardEvent } from "react";

import { IconButton } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { useT } from "@/lib/i18n/react";
import { AiChatTextInput } from "./AiChatTextInput";

export interface ChatPromptFieldProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  /** 生成中に停止ボタンを押したときに呼ばれる。省略時、busy中は送信ボタンをdisabledのまま出す。 */
  onCancel?: () => void;
  /** 生成中かどうか。trueの間は送信ボタンが停止ボタンに切り替わる。 */
  busy?: boolean;
  /** フィールド全体(テキストエリア含む)を操作不能にする。 */
  disabled?: boolean;
  /** 送ることだけを止める。書くことはでき、書いた文は残る(AIを使えるかを確かめている間など)。 */
  sendDisabled?: boolean;
  /**
   * `touch` は指で押す画面(iPad)用。ボタンを欄の右に並べ、書く文字を16pxにする(それより小さいと、触れたときに
   * iPadOS が画面を拡大する)。ボタンの大きさは、ほかの IconButton と同じく画面の側が決める。
   */
  size?: "md" | "touch";
  placeholder?: string;
  ariaLabel?: string;
  className?: string;
}

/**
 * AIへ短い指示を送るための、入力欄と送信・停止操作だけを持つ最小コンポーザー。
 * メンション、添付、実行履歴は扱わず、それらが不要な設定内の生成導線で再利用する。
 */
export const ChatPromptField = forwardRef<HTMLTextAreaElement, ChatPromptFieldProps>(function ChatPromptField(
  { value, onChange, onSubmit, onCancel, busy = false, disabled = false, sendDisabled = false, size = "md", placeholder, ariaLabel, className },
  ref,
) {
  const t = useT("ai");
  const canSend = !disabled && !sendDisabled && !busy && value.trim().length > 0;

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      if (canSend) {
        onSubmit();
      }
    }
  };

  return (
    <div className={`ai-chat-input-shell chat-prompt-field${className ? ` ${className}` : ""}`} data-size={size}>
      <AiChatTextInput
        ref={ref}
        rows={1}
        value={value}
        disabled={disabled}
        placeholder={placeholder}
        aria-label={ariaLabel ?? t("composer.instructionAria")}
        onChange={(event) => onChange(event.currentTarget.value)}
        onKeyDown={handleKeyDown}
      />
      <div className="chat-prompt-field-actions">
        {busy ? (
          <IconButton
            tone="primary"
            className="ai-chat-send-button"
            disabled={disabled || !onCancel}
            label={t("composer.stop")}
            onClick={onCancel}
          >
            <Icon name="stop" size={14} />
          </IconButton>
        ) : (
          <IconButton
            tone="primary"
            className="ai-chat-send-button"
            disabled={!canSend}
            label={t("composer.send")}
            onClick={onSubmit}
          >
            <Icon name="send" />
          </IconButton>
        )}
      </div>
    </div>
  );
});
