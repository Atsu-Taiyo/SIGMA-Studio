/**
 * 開いている教材の文書を差し替える処理の、ただ 1 つの入口 (MISS.md R36)。
 *
 * 教材を開く・外部の変更を読み込む・削除された教材から離れる・AI の編集を反映する/元に戻す処理は、
 * どれも main の答え (保存・退避・読み込み・承認) を待ってから文書を編集面へ入れる。その待ちの間に打った
 * 文字は、差し替えた文書に上書きされて黙って消えていた。入口は次の順をそろえる。
 *
 * 1. IME の変換中なら確定を待つ (確定した文字が文書に入ってから先へ進む)。
 * 2. 遅れて文書に入る編集 (図形の 250ms) を流し込む。
 * 3. 入力を断る (`lockReason` が立つ)。断った入力は数え、編集面の案内に加えて、終わったときに上の状態
 *    表示へもう一度出す (差し替えで編集面を作り直すと、編集面の案内は消える)。
 * 4. 呼び手が未保存の編集を取り込む (`save` で今の教材へ保存するか、`setAside` で別の教材へ退避する)。
 *    断っている間は文書が変わらないので、取り込んだ後に打った文字が差し替えで消えることはない。
 * 5. 新しい文書を入れたら (`replace`、または `landed`) すぐ入力を受け付ける。後片付けの間は断らない (R35)。
 */

export type DocumentReplacementReason = "aiEdit" | "open" | "outsideChange" | "deletedMaterial";

/** 入口が呼び手に渡す手順。差し替える文書は `replace` でしか編集面へ入れない。 */
export interface DocumentReplacementSteps<TDocument> {
  /** 今の教材を保存する。保存できなければ false (案内は出してある)。差し替えはやめる。 */
  save(): Promise<boolean>;
  /** 未保存の編集を新しい教材へ退避する。編集が無ければ null。 */
  setAside(): Promise<{ fileId: string } | null>;
  /** 新しい文書を編集面へ入れ、入力を受け付ける。 */
  replace(document: TDocument, selectedId?: string | null, revision?: number | null): void;
  /** `replace` を使わずに文書を入れた (履歴の 1 手として積んだ・マージした)。入力を受け付ける。 */
  landed(): void;
}

/** EditorShell が呼び手に渡す入口。未保存の編集の取り込みと差し替えは `work` が受け取る手順で行う。 */
export type RunDocumentReplacement<TDocument> = <T>(
  reason: DocumentReplacementReason,
  work: (steps: DocumentReplacementSteps<TDocument>) => Promise<T>,
) => Promise<T>;

/** 入口を通った 1 回の差し替え。`landed` で入力を受け付け、`finish` で後片付けを終える。 */
export interface DocumentReplacementHold {
  readonly reason: DocumentReplacementReason;
  landed(): void;
  finish(): void;
}

export interface DocumentReplacementGatePorts {
  /** 本文で IME の変換が続いているか。 */
  isComposing(): boolean;
  /** 遅れて文書に入る編集 (図形の 250ms の待ち) を、いま文書へ入れる。 */
  flushPendingEdits(): void;
  /** 入力を断る理由が変わった。null なら受け付けている。 */
  onLockChange(reason: DocumentReplacementReason | null): void;
  /** 差し替えの間に入力を断った。差し替えの後も見える所に、断ったことを出す。 */
  announceRefusedInput(reason: DocumentReplacementReason): void;
  delay?(milliseconds: number): Promise<void>;
}

export interface DocumentReplacementCapture<TDocument> {
  save(): Promise<boolean>;
  setAside(): Promise<{ fileId: string } | null>;
  replace(document: TDocument, selectedId?: string | null, revision?: number | null): void;
}

export interface DocumentReplacementGate<TDocument> {
  /** いま入力を断っている理由。null なら受け付けている。変更口はこれを同期で読む。 */
  lockReason(): DocumentReplacementReason | null;
  /** 入力を断った。差し替えの途中の入口がそれぞれ数え、終わったときに知らせる。 */
  noteRefusedInput(): void;
  /** 変換の確定と遅れた編集の流し込みを待つ。入力は断らない (差し替えるかを決める前に使う)。 */
  settle(): Promise<void>;
  /** 変換の確定と流し込みを待ってから、入力を断り始める。 */
  enter(reason: DocumentReplacementReason): Promise<DocumentReplacementHold>;
  /** `enter` してから `work` を走らせ、終わったら (失敗でも) 後片付けをする。 */
  run<T>(
    reason: DocumentReplacementReason,
    capture: DocumentReplacementCapture<TDocument>,
    work: (steps: DocumentReplacementSteps<TDocument>) => Promise<T>,
  ): Promise<T>;
}

/** 変換が続いているかを見る間隔。 */
export const COMPOSITION_POLL_MS = 50;
/**
 * 変換が終わってから、確定した文字が文書に入るまで待つ時間。ProseMirror は `compositionend` の後、自分の
 * 20ms のタイマーで確定した文字を取り込む (`scheduleComposeEnd`)。
 */
export const COMPOSITION_SETTLE_MS = 60;
/**
 * 変換の確定を待つ上限。これを過ぎたら入力を断り始める (変換中の文字は断られ、案内が出る)。差し替えを
 * いつまでも止めないため。
 */
export const COMPOSITION_WAIT_LIMIT_MS = 30_000;

const defaultDelay = (milliseconds: number) => new Promise<void>((resolve) => { setTimeout(resolve, milliseconds); });

export function createDocumentReplacementGate<TDocument>(ports: DocumentReplacementGatePorts): DocumentReplacementGate<TDocument> {
  const delay = ports.delay ?? defaultDelay;
  // 重なった差し替え (タブを閉じて隣を開く、開く途中に外部の変更が来る) は、それぞれが自分の間だけ断る。
  const active = new Set<{ reason: DocumentReplacementReason; locked: boolean; refused: number }>();
  let published: DocumentReplacementReason | null = null;

  const lockReason = (): DocumentReplacementReason | null => {
    let reason: DocumentReplacementReason | null = null;
    for (const hold of active) {
      if (hold.locked) reason = hold.reason;
    }
    return reason;
  };
  const publish = () => {
    const next = lockReason();
    if (next === published) return;
    published = next;
    ports.onLockChange(next);
  };

  const settle = async () => {
    if (!ports.isComposing()) {
      ports.flushPendingEdits();
      return;
    }
    for (let waited = 0; ports.isComposing() && waited < COMPOSITION_WAIT_LIMIT_MS; waited += COMPOSITION_POLL_MS) {
      await delay(COMPOSITION_POLL_MS);
    }
    await delay(COMPOSITION_SETTLE_MS);
    ports.flushPendingEdits();
  };

  const enter = async (reason: DocumentReplacementReason): Promise<DocumentReplacementHold> => {
    await settle();
    const hold = { reason, locked: true, refused: 0 };
    active.add(hold);
    publish();
    const landed = () => {
      if (!hold.locked) return;
      hold.locked = false;
      publish();
    };
    return {
      reason,
      landed,
      finish: () => {
        if (!active.delete(hold)) return;
        hold.locked = false;
        publish();
        if (hold.refused > 0) ports.announceRefusedInput(reason);
      },
    };
  };

  return {
    lockReason,
    // 文書を入れた直後 (`landed` の後) でも、編集面が前の描画の lockAll で断った入力は、この差し替えが
    // 断ったもの。作り直した編集面には案内が残らないので、後片付けが終わるまでは数える。
    noteRefusedInput: () => {
      for (const hold of active) hold.refused += 1;
    },
    settle,
    enter,
    async run(reason, capture, work) {
      const hold = await enter(reason);
      try {
        return await work({
          save: capture.save,
          setAside: capture.setAside,
          replace: (document, selectedId, revision) => {
            capture.replace(document, selectedId, revision);
            hold.landed();
          },
          landed: hold.landed,
        });
      } finally {
        hold.finish();
      }
    },
  };
}
