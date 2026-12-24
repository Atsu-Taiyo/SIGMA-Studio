"use client";

import { Check } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { Stack } from "@/components/ui/layout";
import { ModalBody, ModalFrame, ModalHeader } from "@/components/ui/Modal";
import { TextArea } from "@/components/ui/TextField";
import { writeTextToClipboard } from "@/lib/clipboard-text";
import { useT } from "@/lib/i18n/react";

import styles from "./DocumentTextTransferDialog.module.css";

interface DocumentTextCopyDialogProps {
  /** 書き出したテキスト。 */
  text: string;
  onClose: () => void;
}

/**
 * クリップボードへ書けなかったときに、手で選んでコピーするための面。
 * テキストの出力は押した瞬間にクリップボードへ入るので、断られたときだけ開く。
 */
export function DocumentTextCopyDialog({ text, onClose }: DocumentTextCopyDialogProps) {
  const t = useT("editor");
  const [copied, setCopied] = useState(false);
  const textAreaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    // 開いた時点で全選択しておけば、ボタンを押せなくても ⌘C だけで持ち出せる。
    textAreaRef.current?.select();
  }, []);

  useEffect(() => {
    if (!copied) {
      return;
    }
    const timeoutId = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timeoutId);
  }, [copied]);

  const copy = async () => {
    if (await writeTextToClipboard(text)) {
      setCopied(true);
      return;
    }
    textAreaRef.current?.select();
  };

  return (
    <ModalFrame open onDismiss={onClose} size="lg" ariaLabel={t("textTransfer.copyTitle")}>
      <ModalHeader
        title={t("textTransfer.copyTitle")}
        description={t("textTransfer.copyDescription")}
        onClose={onClose}
      />
      <ModalBody padding="xl">
        <Stack gap="md">
          <TextArea
            ref={textAreaRef}
            className={styles.textArea}
            data-modal-initial-focus
            readOnly
            spellCheck={false}
            value={text}
            aria-label={t("textTransfer.copyTextAria")}
          />
          <div className={styles.actions}>
            <span className={styles.status} role="status" aria-live="polite">
              {copied ? t("textTransfer.copied") : ""}
            </span>
            <Button tone="primary" onClick={() => void copy()}>
              {copied ? <Check size={14} aria-hidden="true" /> : <Icon name="copy" size={14} />}
              {t("textTransfer.copyButton")}
            </Button>
          </div>
        </Stack>
      </ModalBody>
    </ModalFrame>
  );
}
