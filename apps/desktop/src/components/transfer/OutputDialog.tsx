"use client";

import { useMemo, useState, type ComponentProps } from "react";

import { FigureProblemsToast } from "@/components/print/FigureProblems";
import type { PagedRenderStateSnapshot } from "@/components/print/paged-render/PagedRenderSurface";
import { PaperPreview } from "@/components/print/PaperPreview";
import { PdfExportErrorToast } from "@/components/print/PdfExportErrorToast";
import { Checkbox } from "@/components/ui/Checkable";
import type { ChoiceGroupOption } from "@/components/ui/ChoiceGroup";
import { EmptyState } from "@/components/ui/EmptyState";
import { ICONS } from "@/components/ui/icons";
import { SwitchField } from "@/components/ui/settings";
import { Shimmer } from "@/components/ui/Shimmer";
import { ensurePageLayout, getPageMetrics, type SigmaDocument } from "@/features/document";
import {
  collectProblemDisplayParts,
  FULL_PROBLEM_DISPLAY,
  isProblemDisplayFiltered,
  PROBLEM_DISPLAY_PARTS,
  toggleProblemDisplayPart,
  type ProblemDisplayFilter,
  type ProblemDisplayPart,
} from "@/features/rendering/core";
import { useT } from "@/lib/i18n/react";
import { allInkStrokes, forTapeExport } from "@/lib/notebook-ink";

import { isPaperFormat, type OutputFormat } from "./output-formats";
import styles from "./OutputDialog.module.css";
import { TransferDialog, TransferSetting } from "./TransferDialog";

const PART_NAMES = {
  problem: "appMenu.settings.displayProblem",
  solution: "appMenu.settings.displaySolution",
  hints: "appMenu.settings.displayHints",
} as const satisfies Record<ProblemDisplayPart, string>;

interface OutputDialogProps {
  document: SigmaDocument;
  /** 保存するファイルの名前 (拡張子つき)。 */
  fileName: string;
  formats: readonly ChoiceGroupOption<OutputFormat>[];
  format: OutputFormat;
  onFormatChange(format: OutputFormat): void;
  /** 画面で絞っている表示。開いたときの「載せるもの」になり、ここで変えても画面は変わらない。 */
  problemDisplay?: ProblemDisplayFilter;
  /** テープを外して載せるか。教材は変えない。 */
  withoutTape: boolean;
  onWithoutTapeChange(withoutTape: boolean): void;
  renderState: Pick<PagedRenderStateSnapshot, "state" | "pageCount" | "problems">;
  onRenderStateChange: ComponentProps<typeof PaperPreview>["onRenderStateChange"];
  busy: boolean;
  error: string | null;
  onDismissError(): void;
  onOutput(): void;
  onClose(): void;
}

/**
 * 「出力する」。形式を選び、その形式の設定をして、1つのボタンで出す。
 *
 * 紙面を組む形式では、右の紙面がそのまま PDF・TeX・印刷になる (`docs/pdf-parity-architecture.md`)。
 * body へは移さず `.app-shell` の中に置く (`portal={false}`)。印刷 (`window.print()`) では紙面がアプリの位置に流れ、
 * 埋め込み先のページの前後の要素との並びが変わらない。ここから開くダイアログ (保存の完了など) は body に置くので上に出る。
 * `preview-drawer` は印刷の CSS と、文書のコマンドを止める面の判定 (`command-shortcut-targets`) が使う目印。
 */
export function OutputDialog({
  document, fileName, formats, format, onFormatChange, problemDisplay = FULL_PROBLEM_DISPLAY, withoutTape, onWithoutTapeChange,
  renderState, onRenderStateChange, busy, error, onDismissError, onOutput, onClose,
}: OutputDialogProps) {
  const t = useT("chrome");
  const tPrint = useT("print");
  const onPaper = isPaperFormat(format);
  // 一度組んだ紙面は、ほかの形式を見ている間も残す。戻るたびに組み直さない。
  const [paperWanted, setPaperWanted] = useState(onPaper);
  if (onPaper && !paperWanted) setPaperWanted(true);

  const [display, setDisplay] = useState(problemDisplay);
  const parts = useMemo(() => collectProblemDisplayParts(document.content), [document.content]);
  const hasTape = useMemo(() => allInkStrokes(document).some((stroke) => stroke.brush === "tape"), [document]);
  const paper = useMemo(() => forTapeExport(document, withoutTape ? "omit" : "cover"), [document, withoutTape]);
  const paperWidthMm = useMemo(() => getPageMetrics(ensurePageLayout(document).pageLayout!).page.widthMm, [document]);

  const settings = onPaper && (parts.size > 1 || hasTape) ? (
    <>
      {parts.size > 1 && (
        <TransferSetting label={t("transfer.output.parts")}>
          {PROBLEM_DISPLAY_PARTS.filter((part) => parts.has(part)).map((part) => (
            <label className={styles.part} key={part}>
              <Checkbox
                checked={display[part]}
                // 最後の1つを外すと、紙に載せる問題が無くなる。
                disabled={toggleProblemDisplayPart(display, part) === display}
                onChange={() => setDisplay((current) => toggleProblemDisplayPart(current, part))}
              />
              {t(PART_NAMES[part])}
            </label>
          ))}
        </TransferSetting>
      )}
      {hasTape && <SwitchField label={t("transfer.output.withoutTape")} checked={withoutTape} onCheckedChange={onWithoutTapeChange} />}
    </>
  ) : null;

  const pageCount = renderState.state === "ready" ? tPrint("toolbar.pageCount", { count: renderState.pageCount })
    : renderState.state === "stalled" ? tPrint("toolbar.stalled")
      : <Shimmer variant="text" className={styles.pageCountPending} />;

  return (
    <TransferDialog
      size="paper"
      portal={false}
      surfaceClassName="preview-drawer"
      title={t("transfer.output.title")}
      choicesLabel={t("transfer.output.formats")}
      choices={formats}
      value={format}
      onChange={onFormatChange}
      settings={settings}
      status={onPaper ? pageCount : undefined}
      action={{
        label: t("transfer.output.title"),
        busyLabel: t("transfer.output.busy"),
        busy,
        disabled: onPaper && renderState.state !== "ready",
        reason: onPaper && renderState.state !== "ready" ? t("transfer.output.waitForPaper") : undefined,
        onPress: onOutput,
      }}
      onClose={onClose}
    >
      {paperWanted && (
        <div className={styles.paper} data-covered={!onPaper || undefined} inert={!onPaper}>
          <PaperPreview
            document={paper}
            profile="teacher"
            paperWidthMm={paperWidthMm}
            problemDisplay={isProblemDisplayFiltered(display) ? display : undefined}
            onRenderStateChange={onRenderStateChange}
          />
        </div>
      )}
      {!onPaper && (
        <EmptyState
          className={styles.file}
          icon={format === "sigma" ? ICONS.formatSigma.picture : ICONS.copy.picture}
          message={format === "sigma" ? fileName : t("transfer.output.textNote")}
          detail={format === "sigma" ? t("transfer.output.sigmaNote") : undefined}
        />
      )}
      {error && !busy ? (
        <PdfExportErrorToast
          message={error}
          retryDisabled={onPaper && renderState.state !== "ready"}
          onRetry={onOutput}
          onClose={onDismissError}
        />
      ) : onPaper && <FigureProblemsToast problems={renderState.problems} />}
    </TransferDialog>
  );
}
