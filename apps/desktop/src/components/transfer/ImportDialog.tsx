"use client";

import { useRef, useState, type DragEvent } from "react";

import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Segmented } from "@/components/ui/Segmented";
import { TextArea } from "@/components/ui/TextField";
import { classifyPastedDocumentText, pastedDocumentFile } from "@/lib/document-text-transfer";
import { useT } from "@/lib/i18n/react";
import { recoverSigmaDocument } from "@/lib/sigma-doc-schema";
import { readLastTransfer, rememberTransfer } from "@/lib/transfer-preferences";

import type { ImportKind, ImportPlace } from "./import-kinds";
import styles from "./ImportDialog.module.css";
import { TransferDialog, TransferSetting } from "./TransferDialog";

export interface ImportRequest {
  kind: string;
  place: ImportPlace;
  files: readonly File[];
}

/** `freshOnly`: 開いている教材には入れられない中身だった。新しい教材を選び直して、もう一度押せる。 */
export type ImportOutcome = "imported" | "cancelled" | { error: string; freshOnly?: true };

interface ImportDialogProps {
  kinds: readonly ImportKind[];
  /** ショートカットが決めたもの。無いところは、前に使ったものと、その行の既定になる。 */
  wanted?: { kind?: string; place?: ImportPlace };
  /** 「新しい教材」の代わりに見せる言葉 (できるフォルダの名前を添えるときなど)。 */
  freshLabel?: string;
  /** ファイルを選ぶ OS の画面。null を返す種類では、ブラウザの選び方を使う。 */
  pickFile?(kind: string): Promise<File | null> | null;
  /** 1件を取り込む。`report` は、時間のかかる変換の様子を1行で受け取る。 */
  onImport(request: ImportRequest, report: (progress: string) => void): Promise<ImportOutcome>;
  onClose(): void;
}

/** 開いたときに選んでおく行。頼まれたもの、前に使ったものの順に見て、ここでできる最初のものにする。 */
function chooseKind(kinds: readonly ImportKind[], ...wanted: readonly (string | null | undefined)[]): ImportKind {
  const able = kinds.filter((kind) => !kind.disabled);
  return wanted.map((name) => able.find((kind) => kind.value === name)).find(Boolean) ?? able[0];
}

/**
 * 「取り込む」。取り込むものを選び、入る先を確かめて、1つのボタンで取り込む。
 *
 * ファイルは、ダイアログのどこに落としてもよい。落とすか「ファイルを選ぶ」で選んだものは名前を見せて待ち、「取り込む」で入る。
 * まだ選んでいないときの「取り込む」は、選ぶ画面を開き、選んだらそのまま取り込む。
 */
export function ImportDialog({ kinds, wanted, freshLabel, pickFile, onImport, onClose }: ImportDialogProps) {
  const t = useT("chrome");
  const tEditor = useT("editor");
  const [kindId, setKindId] = useState(() => chooseKind(kinds, wanted?.kind, readLastTransfer("import")).value);
  // 拡張機能の行は、ログインなどで開いている間にも増減する。
  const kind = kinds.find((candidate) => candidate.value === kindId && !candidate.disabled) ?? chooseKind(kinds);
  const [wantedPlace, setWantedPlace] = useState(wanted?.place);
  const placeOf = ({ places }: ImportKind) => wantedPlace && places.includes(wantedPlace) ? wantedPlace : places[0];
  const [files, setFiles] = useState<readonly File[]>([]);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const importOnPick = useRef(false);
  const busy = progress !== null;

  const choose = (value: string) => {
    setKindId(value);
    setFiles([]);
    setError(null);
  };

  /** 選んだファイルを持つ。種類が違えば、そのファイルの行へ移る。 */
  const hold = (picked: readonly File[]): { kind: ImportKind; files: readonly File[] } | null => {
    const [first] = picked;
    if (!first) return null;
    const able = kinds.filter((candidate) => !candidate.disabled && candidate.file?.takes(first));
    const found = able.find((candidate) => candidate.value === kind.value) ?? able[0];
    if (!found?.file) {
      setFiles([]);
      setError(t("transfer.import.unknownFile", { name: first.name }));
      return null;
    }
    const held = found.file.multiple ? picked.filter(found.file.takes) : [first];
    setKindId(found.value);
    setFiles(held);
    setError(null);
    return { kind: found, files: held };
  };

  const run = async (chosen: ImportKind, chosenFiles: readonly File[]) => {
    if (chosen.run) {
      rememberTransfer("import", chosen.value);
      onClose();
      chosen.run();
      return;
    }
    setError(null);
    setProgress("");
    const outcome = await onImport({ kind: chosen.value, place: placeOf(chosen), files: chosenFiles }, setProgress);
    setProgress(null);
    if (outcome === "imported") {
      rememberTransfer("import", chosen.value);
      onClose();
    } else if (outcome !== "cancelled") {
      setError(outcome.error);
      if (outcome.freshOnly) setWantedPlace("fresh");
    }
  };

  const pick = async (importAtOnce: boolean) => {
    const picking = pickFile?.(kind.value);
    if (!picking) {
      importOnPick.current = importAtOnce;
      inputRef.current?.click();
      return;
    }
    try {
      const file = await picking;
      const held = file && hold([file]);
      if (held && importAtOnce) await run(held.kind, held.files);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : tEditor("status.fileReadFailed"));
    }
  };

  const importText = () => {
    const pasted = classifyPastedDocumentText(text);
    if (pasted.kind === "empty") return;
    if (pasted.kind === "invalidJson") {
      setError(tEditor("textTransfer.invalidJsonError"));
      return;
    }
    const recovered = pasted.kind === "sigmadoc" ? recoverSigmaDocument(pasted.value) : null;
    if (recovered && !recovered.ok) {
      setError(recovered.error);
      return;
    }
    void run(kind, [pastedDocumentFile(pasted, tEditor("textTransfer.pastedTitle"))]);
  };

  const pastes = !kind.file && !kind.run;
  const press = () => {
    if (pastes) importText();
    else if (kind.run || files.length > 0) void run(kind, files);
    else void pick(true);
  };

  const drop = (event: DragEvent) => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    setOver(false);
    if (!busy) hold(Array.from(event.dataTransfer.files));
  };

  const placeLabel = (place: ImportPlace) => place === "here" ? t("transfer.import.here") : freshLabel ?? t("transfer.import.fresh");
  return (
    <TransferDialog
      size="lg"
      title={t("transfer.import.title")}
      choicesLabel={t("transfer.import.kinds")}
      choices={kinds}
      value={kind.value}
      onChange={choose}
      settings={(
        <TransferSetting label={t("transfer.import.place")}>
          {kind.places.length > 1 ? (
            <Segmented fill className={styles.places}>
              {kind.places.map((place) => (
                <button key={place} type="button" aria-pressed={place === placeOf(kind)} disabled={busy} onClick={() => { setWantedPlace(place); setError(null); }}>
                  {placeLabel(place)}
                </button>
              ))}
            </Segmented>
          ) : <span className={styles.place}>{placeLabel(kind.places[0])}</span>}
        </TransferSetting>
      )}
      status={error ? <span className={styles.error} role="alert">{error}</span> : progress || undefined}
      action={{
        label: t("transfer.import.title"),
        busyLabel: t("transfer.import.busy"),
        busy,
        disabled: pastes && text.trim() === "",
        onPress: press,
      }}
      onClose={onClose}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        setOver(!busy);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={drop}
    >
      <div className={styles.pane} data-over={over || undefined}>
        {pastes ? (
          <TextArea
            className={styles.text}
            aria-label={tEditor("textTransfer.importTextAria")}
            placeholder={tEditor("textTransfer.importPlaceholder")}
            spellCheck={false}
            disabled={busy}
            value={text}
            onChange={(event) => { setText(event.target.value); setError(null); }}
          />
        ) : (
          <EmptyState
            className={styles.file}
            icon={kind.icon}
            message={files.length > 0 ? files.map((file) => file.name).join("、") : kind.about?.[0] ?? t("transfer.import.drop")}
            detail={kind.about?.slice(1).join(" ") || undefined}
            action={kind.run ? undefined : (
              <Button disabled={busy} onClick={() => void pick(false)}>
                {t(files.length > 0 ? "transfer.import.chooseOther" : "transfer.import.choose")}
              </Button>
            )}
          />
        )}
      </div>
      <input
        ref={inputRef}
        type="file"
        hidden
        accept={kind.file?.accept}
        multiple={kind.file?.multiple}
        onChange={(event) => {
          const held = hold(Array.from(event.currentTarget.files ?? []));
          event.currentTarget.value = "";
          if (held && importOnPick.current) void run(held.kind, held.files);
        }}
      />
    </TransferDialog>
  );
}
