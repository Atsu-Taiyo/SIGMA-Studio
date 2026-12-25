"use client";

import { useEffect, useRef, useState, type CSSProperties, type DragEvent } from "react";

import { paperPictureStyle } from "@/components/editor/notebook/PaperPicture";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Segmented } from "@/components/ui/Segmented";
import { TextArea } from "@/components/ui/TextField";
import { classifyPastedDocumentText, pastedDocumentFile } from "@/lib/document-text-transfer";
import { PDF_ROOM_SIZES, PDF_ROOMS, type PdfRoom } from "@/lib/goodnotes/pdf-room";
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
  /** 書き込む余白。付けられる種類だけにある。 */
  room?: PdfRoom;
}

/** `freshOnly`: 開いている教材には入れられない中身だった。新しい教材を選び直して、もう一度押せる。 */
export type ImportOutcome = "imported" | "cancelled" | { error: string; freshOnly?: true };

interface ImportDialogProps {
  kinds: readonly ImportKind[];
  /** ショートカットが決めたもの。無いところは、前に使ったものと、その行の既定になる。 */
  wanted?: { kind?: string; place?: ImportPlace };
  /** 取り込み先の呼び方。省いた方は「この教材」「新しい教材」。 */
  placeLabels?: Partial<Record<ImportPlace, string>>;
  /** ファイルを選ぶ OS の画面。null を返す種類では、ブラウザの選び方を使う。 */
  pickFile?(kind: string): Promise<File | null> | null;
  /**
   * 1件を取り込む。`report` は、時間のかかる変換の様子を1行で受け取る。
   * `signal` は、終わる前にダイアログを閉じたことを伝える。教材を作る前に見て、やめる。
   */
  onImport(request: ImportRequest, report: (progress: string) => void, signal: AbortSignal): Promise<ImportOutcome>;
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
 * ファイルは「ファイルを選ぶ」で選ぶか、ダイアログのどこかに落とす。選んだだけでは取り込まず、名前と中身の絵を見せて待つ。
 * 「取り込む」を押せるのは、取り込むものが決まってから。拡張機能の行は、押した後に拡張機能の側がファイルを選ばせる。
 */
export function ImportDialog({ kinds, wanted, placeLabels, pickFile, onImport, onClose }: ImportDialogProps) {
  const t = useT("chrome");
  const tEditor = useT("editor");
  const [kindId, setKindId] = useState(() => chooseKind(kinds, wanted?.kind, readLastTransfer("import")).value);
  // 拡張機能の行は、ログインなどで開いている間にも増減する。
  const kind = kinds.find((candidate) => candidate.value === kindId && !candidate.disabled) ?? chooseKind(kinds);
  const [wantedPlace, setWantedPlace] = useState(wanted?.place);
  const place = wantedPlace && kind.places.includes(wantedPlace) ? wantedPlace : kind.places[0];
  const [wantedRoom, setWantedRoom] = useState<PdfRoom>();
  const room = kind.room && (wantedRoom ?? kind.room);
  const [files, setFiles] = useState<readonly File[]>([]);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const pressRef = useRef<HTMLButtonElement | null>(null);
  const paneRef = useRef<HTMLDivElement | null>(null);
  const runningRef = useRef<AbortController | null>(null);
  useEffect(() => () => runningRef.current?.abort(), []);
  const busy = progress !== null;
  const pastes = !kind.file && !kind.run;
  const ready = kind.run ? true : pastes ? text.trim() !== "" : files.length > 0;
  const pictured = files.length > 0 && kind.file?.picture !== undefined;

  // ファイルが決まったら、次に押すのは「取り込む」。そのまま Enter で進める。縦に積む狭い窓では、選んだものを見える所へ送る。
  useEffect(() => {
    if (files.length === 0) return;
    pressRef.current?.focus({ preventScroll: true });
    paneRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [files]);

  const choose = (value: string) => {
    setKindId(value);
    setFiles([]);
    setError(null);
  };

  /** 選んだファイルを持つ。種類が違えば、そのファイルの行へ移る。 */
  const hold = (picked: readonly File[]) => {
    const [first] = picked;
    if (!first) return;
    const able = kinds.filter((candidate) => !candidate.disabled && candidate.file?.takes(first));
    const found = able.find((candidate) => candidate.value === kind.value) ?? able[0];
    if (!found?.file) {
      setFiles([]);
      setError(t("transfer.import.unknownFile", { name: first.name }));
      return;
    }
    setKindId(found.value);
    setFiles(found.file.multiple ? picked.filter(found.file.takes) : [first]);
    setError(null);
  };

  const pick = async () => {
    if (!kind.file) return;
    const picking = pickFile?.(kind.value);
    if (!picking) {
      inputRef.current?.click();
      return;
    }
    try {
      const file = await picking;
      if (file) hold([file]);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : tEditor("status.fileReadFailed"));
    }
  };

  const run = async (chosen: readonly File[]) => {
    setError(null);
    setProgress("");
    const { signal } = runningRef.current = new AbortController();
    const outcome = await onImport({ kind: kind.value, place, files: chosen, room }, setProgress, signal);
    if (signal.aborted) return;
    setProgress(null);
    if (outcome === "imported") {
      rememberTransfer("import", kind.value);
      onClose();
    } else if (outcome !== "cancelled") {
      setError(outcome.error);
      if (outcome.freshOnly) setWantedPlace("fresh");
    }
  };

  /** 貼った文字を、ファイルと同じ入口へ渡せる形にする。読めない中身なら、ここで理由を出す。 */
  const readText = (): File | null => {
    const pasted = classifyPastedDocumentText(text);
    if (pasted.kind === "empty") return null;
    if (pasted.kind === "invalidJson") {
      setError(tEditor("textTransfer.invalidJsonError"));
      return null;
    }
    const recovered = pasted.kind === "sigmadoc" ? recoverSigmaDocument(pasted.value) : null;
    if (recovered && !recovered.ok) {
      setError(recovered.error);
      return null;
    }
    return pastedDocumentFile(pasted, tEditor("textTransfer.pastedTitle"));
  };

  const press = () => {
    if (kind.run) {
      rememberTransfer("import", kind.value);
      onClose();
      kind.run();
      return;
    }
    const pasted = pastes ? readText() : null;
    if (pasted) void run([pasted]);
    else if (files.length > 0) void run(files);
  };

  const drop = (event: DragEvent) => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    setOver(false);
    if (!busy) hold(Array.from(event.dataTransfer.files));
  };

  const placeLabel = (candidate: ImportPlace) => placeLabels?.[candidate] ?? t(`transfer.import.${candidate}`);
  /** 横に並べて1つを選ぶ設定。取り込んでいる間は変えられない。 */
  const choice = <T extends string>(values: readonly T[], current: T | undefined, name: (value: T) => string, change: (value: T) => void) => (
    <Segmented fill>
      {values.map((value) => (
        <button key={value} type="button" aria-pressed={value === current} disabled={busy} onClick={() => change(value)}>{name(value)}</button>
      ))}
    </Segmented>
  );
  const chooseFile = kind.file ? (
    <Button disabled={busy} onClick={() => void pick()}>
      {t(files.length > 0 ? "transfer.import.chooseOther" : "transfer.import.choose")}
    </Button>
  ) : undefined;
  return (
    <TransferDialog
      size="lg"
      surfaceClassName={pictured ? styles.pictured : undefined}
      title={t("transfer.import.title")}
      choicesLabel={t("transfer.import.kinds")}
      choices={kinds}
      value={kind.value}
      onChange={choose}
      settings={(
        <>
          {room && (
            <TransferSetting label={t("transfer.import.room")}>
              {choice(PDF_ROOMS, room, (candidate) => t(`transfer.import.rooms.${candidate}`), setWantedRoom)}
            </TransferSetting>
          )}
          <TransferSetting label={t("transfer.import.place")}>
            {kind.places.length > 1
              ? choice(kind.places, place, placeLabel, (candidate) => { setWantedPlace(candidate); setError(null); })
              : <span className={styles.place}>{placeLabel(place)}</span>}
          </TransferSetting>
        </>
      )}
      status={progress || undefined}
      error={error}
      action={{
        label: t("transfer.import.title"),
        busyLabel: t("transfer.import.busy"),
        busy,
        disabled: !ready,
        onPress: press,
      }}
      pressRef={pressRef}
      // まだ決まっていなければ、Enter は選ぶ画面を開く。
      onEnter={() => ready ? press() : void pick()}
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
      <div ref={paneRef} className={styles.pane} data-over={over || undefined}>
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
        ) : pictured ? (
          <div className={styles.chosen}>
            <div className={styles.files} data-many={files.length > 1 || undefined}>
              {files.map((file, index) => <ChosenFile key={index} file={file} kind={kind} room={room} />)}
            </div>
            {chooseFile}
          </div>
        ) : (
          <EmptyState
            className={styles.empty}
            icon={kind.icon}
            message={files[0]?.name ?? kind.about?.[0] ?? t("transfer.import.drop")}
            detail={kind.about?.slice(1).join(" ") || undefined}
            action={chooseFile}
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
          hold(Array.from(event.currentTarget.files ?? []));
          event.currentTarget.value = "";
        }}
      />
    </TransferDialog>
  );
}

/** 書き込む余白の罫線。紙を選ぶ所の見本と同じく、間を広げて描く。 */
const RULED = paperPictureStyle("lines", 200);

/**
 * 選んだファイルの中身の絵 (画像と、PDF の1ページ目) と名前。描けるまでと描けないときは、種類の絵を出す。
 * 書き込む余白を付けるときは、取り込んだ後の紙と同じだけ広げて見せる。
 */
function ChosenFile({ file, kind, room = "none" }: { file: File; kind: ImportKind; room?: PdfRoom }) {
  const Icon = kind.icon;
  const picture = kind.file?.picture;
  const { right, below } = PDF_ROOM_SIZES[room];
  const [shown, setShown] = useState<{ file: File; url: string } | null>(null);
  const [size, setSize] = useState({ w: 1, h: 1 });
  useEffect(() => {
    let left = false;
    let url: string | null = null;
    void picture?.(file).then((blob) => {
      if (left || !blob) return;
      url = URL.createObjectURL(blob);
      setShown({ file, url });
    }, () => undefined);
    return () => {
      left = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [file, picture]);
  return (
    <figure className={styles.chosenFile}>
      <span className={styles.picture}>
        {shown?.file === file ? (
          <span
            className={styles.paper}
            style={{ ...(room !== "none" && RULED), "--w": size.w, "--h": size.h, "--wide": 1 + right, "--tall": 1 + below } as CSSProperties}
          >
            {/* eslint-disable-next-line @next/next/no-img-element -- object URL of the chosen file; Next Image cannot load it. */}
            <img
              src={shown.url}
              alt=""
              onLoad={({ currentTarget: { naturalWidth: w, naturalHeight: h } }) => setSize(w && h ? { w, h } : { w: 300, h: 300 })}
              onError={() => setShown(null)}
            />
          </span>
        ) : <Icon size={24} aria-hidden="true" />}
      </span>
      <figcaption>{file.name}</figcaption>
    </figure>
  );
}
