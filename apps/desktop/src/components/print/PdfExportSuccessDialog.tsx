"use client";


import { ModalBody, ModalFrame, ModalHeader } from "@/components/ui/Modal";
import { Stack } from "@/components/ui/layout";
import { useT } from "@/lib/i18n/react";

import { SavedFigureProblems } from "./FigureProblems";
import styles from "./PdfExportSuccessDialog.module.css";

export interface ExportedFile {
  filePath: string;
  /** 正しく出なかった図。紙面には何も書かれないので、保存したあとにもここで知らせる。 */
  problems: readonly string[];
  /** 無ければ PDF。 */
  format?: "pdf" | "tex";
}

/**
 * 出力が終わったことと保存先を知らせるダイアログ。「出力する」を閉じた所に開く。
 * 開くと右上の閉じるボタンへ焦点が移り、`Esc`・背面の押下・閉じるボタンで閉じて、開いた元へ焦点を戻す。
 * `pdf-export-success-dialog` は Electron の出力の計測 (`tests/electron/pdf-*`) が完了を待つ目印。
 */
export function PdfExportSuccessDialog({ file: { filePath, problems, format = "pdf" }, onClose }: { file: ExportedFile; onClose: () => void }) {
  const t = useT("print");
  return (
    <ModalFrame open onDismiss={onClose} size="sm" surfaceClassName="pdf-export-success-dialog">
      <ModalHeader
        title={t(format === "tex" ? "export.texSavedTitle" : "export.savedTitle")}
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
