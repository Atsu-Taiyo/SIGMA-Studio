"use client";

import { CheckCircle2 } from "lucide-react";

import { ModalBody, ModalFrame, ModalHeader } from "@/components/ui/Modal";
import { Stack } from "@/components/ui/layout";
import { useT } from "@/lib/i18n/react";

import { SavedFigureProblems } from "./FigureProblems";
import styles from "./PdfExportSuccessDialog.module.css";

export interface ExportedFile {
  filePath: string;
  /** 正しく出なかった図。紙面には何も書かれないので、保存したあとにもここで知らせる。 */
  problems: readonly string[];
}

/**
 * 書き出しが終わったことと保存先を知らせるダイアログ。印刷プレビュー (全画面の ModalFrame) の上に開く。
 * 開くと右上の閉じるボタンへ焦点が移り、`Esc`・背面の押下・閉じるボタンで閉じて、開いた元へ焦点を戻す。
 * `pdf-export-success-dialog` は Electron の書き出しの計測 (`tests/electron/pdf-*`) が完了を待つ目印。
 */
export function PdfExportSuccessDialog({ format = "pdf", file: { filePath, problems }, onClose }: { format?: "pdf" | "tex"; file: ExportedFile; onClose: () => void }) {
  const t = useT("print");
  return (
    <ModalFrame open onDismiss={onClose} size="sm" surfaceClassName="pdf-export-success-dialog">
      <ModalHeader
        title={(
          <span className={styles.title}>
            <CheckCircle2 className={styles.icon} size={20} aria-hidden="true" />
            {t(format === "tex" ? "export.texSavedTitle" : "export.savedTitle")}
          </span>
        )}
        onClose={onClose}
      />
      <ModalBody>
        <Stack gap="sm">
          <p className={styles.message}>{t(format === "tex" ? "export.texSavedBody" : "export.savedBody")}</p>
          <code className={styles.path} title={filePath}>{filePath}</code>
          <SavedFigureProblems problems={problems} />
        </Stack>
      </ModalBody>
    </ModalFrame>
  );
}
