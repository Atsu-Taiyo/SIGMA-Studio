/**
 * 開いている教材の文書を差し替える処理の、ただ 1 つの入口 (MISS.md R36)。
 *
 * 教材を開く・外部の変更を読み込む・削除された教材から離れる・AI の編集を反映する/元に戻す処理は、
 * どれも main の答え (保存・退避・読み込み・承認) を待ってから文書を編集面へ入れる。その待ちの間に打った
 * 文字は、差し替えた文書に上書きされて黙って消えていた。入口は次の順をそろえる。
 *
 * 1. 遅れて文書に入る編集 (図形の 250ms) を流し込み、入力を断る (`lockReason` が立つ)。
 * 2. 断った直後に、IME の変換中でないかをここで 1 回だけ確かめる。変換中なら断るのを解き、変換が終わって
 *    確定した文字が文書に入るのを待ってから 1 に戻る。待つ間に次の変換が始まっても、ここで捕まる。断った後に
 *    確かめるので、確かめてから断るまでの間に始まる変換は無い。待ちが上限を超えたら差し替えをやめ、そのことを
 *    入口が知らせる (`work` は走らない。どの経路でも同じ)。
 * 3. 呼び手が未保存の編集を取り込む (`save` で今の教材へ保存するか、`setAside` で別の教材へ退避する)。
 *    断っている間は文書が変わらないので、取り込んだ後に打った文字が差し替えで消えることはない。断っている間に
 *    始まった変換も、編集面が断る。
 * 4. 断った入力は数え、編集面の案内に加えて、終わったときに上の状態表示へもう一度出す (差し替えで編集面を
 *    作り直すと、編集面の案内は消える)。手書きの線だけは断らずに預かり、受け付けるようになったら入れる
 *    (`keepUntilAccepting`)。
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

/**
 * EditorShell が呼び手に渡す入口。未保存の編集の取り込みと差し替えは `work` が受け取る手順で行う。変換が上限を
 * 超えて続いて入口が差し替えをやめたら、`work` は走らずに undefined (案内は入口が出してある)。
 */
export type RunDocumentReplacement<TDocument> = <T>(
  reason: DocumentReplacementReason,
  work: (steps: DocumentReplacementSteps<TDocument>) => Promise<T>,
) => Promise<T | undefined>;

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
  /** 変換が上限を超えて続いたので、差し替えをやめた。呼び手は何もしないので、やめたことを出す。 */
  announceAbandoned(reason: DocumentReplacementReason): void;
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
  /**
   * 断る代わりに預かる。どの差し替えも入力を断らなくなったときに、預かった順に呼ぶ。手書きの 1 本だけが使う:
   * 打った文字と違って 1 本ずつ独立しているので、差し替えた後の同じ教材へそのまま入れられる (MISS.md R41)。
   */
  keepUntilAccepting(write: () => void): void;
  /**
   * 入力を断り、変換中でないと確かめてから返す (変換中なら断るのを解いて確定を待ち、断り直す)。変換が上限を
   * 超えて続いたら、やめたことを知らせて null。
   */
  enter(reason: DocumentReplacementReason): Promise<DocumentReplacementHold | null>;
  /**
   * 教材の側がもう入力を止めている短い間 (共有教材の記録の切り替え、R44) を、差し替えとして引き受ける。遅れた編集の
   * 流し込みと変換の確定は待てない。`enter` と同じく、断った入力は知らせ、手書きの線は預かる。
   */
  hold(reason: DocumentReplacementReason): DocumentReplacementHold;
  /** `enter` してから `work` を走らせ、終わったら (失敗でも) 後片付けをする。`enter` が null なら走らせずに undefined。 */
  run<T>(
    reason: DocumentReplacementReason,
    capture: DocumentReplacementCapture<TDocument>,
    work: (steps: DocumentReplacementSteps<TDocument>) => Promise<T>,
  ): Promise<T | undefined>;
}

/** 変換が続いているかを見る間隔。 */
export const COMPOSITION_POLL_MS = 50;
/**
 * 変換が終わってから、確定した文字が文書に入るまで待つ時間。ProseMirror は `compositionend` の後、自分の
 * 20ms のタイマーで確定した文字を取り込む (`scheduleComposeEnd`)。
 */
export const COMPOSITION_SETTLE_MS = 60;
/**
 * 変換の確定を待つ上限 (待ち直した分も足した合計)。これを過ぎても変換中なら、差し替えをやめて知らせる。変換中の
 * まま差し替えると確定前の文字が黙って消え、いつまでも待つと差し替えが終わらないため。
 */
export const COMPOSITION_WAIT_LIMIT_MS = 30_000;

const defaultDelay = (milliseconds: number) => new Promise<void>((resolve) => { setTimeout(resolve, milliseconds); });

export function createDocumentReplacementGate<TDocument>(ports: DocumentReplacementGatePorts): DocumentReplacementGate<TDocument> {
  const delay = ports.delay ?? defaultDelay;
  // 重なった差し替え (タブを閉じて隣を開く、開く途中に外部の変更が来る) は、それぞれが自分の間だけ断る。
  const active = new Set<{ reason: DocumentReplacementReason; locked: boolean; refused: number }>();
  const kept: (() => void)[] = [];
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
    if (next === null) for (const write of kept.splice(0)) write();
  };

  const createHold = (reason: DocumentReplacementReason) => {
    const hold = { reason, locked: false, refused: 0 };
    const refuse = (locked: boolean) => {
      hold.locked = locked;
      if (locked) active.add(hold);
      else active.delete(hold);
      publish();
    };
    const landed = () => {
      if (!hold.locked) return;
      hold.locked = false;
      publish();
    };
    const finish = () => {
      if (!active.delete(hold)) return;
      hold.locked = false;
      publish();
      if (hold.refused > 0) ports.announceRefusedInput(reason);
    };
    return { refuse, entered: { reason, landed, finish } satisfies DocumentReplacementHold };
  };

  const enter = async (reason: DocumentReplacementReason): Promise<DocumentReplacementHold | null> => {
    const { refuse, entered } = createHold(reason);
    for (let waited = 0; ;) {
      ports.flushPendingEdits();
      refuse(true);
      // 「変換中でない」を確かめるのはここだけ。断った後なので、確かめてから断るまでの間に変換は始まらない。
      if (!ports.isComposing()) break;
      // 断ったままでは確定した文字も断られる。断るのを解いて確定を待ち、確定した文字が文書に入ってから断り直す。
      refuse(false);
      while (ports.isComposing() && waited < COMPOSITION_WAIT_LIMIT_MS) {
        await delay(COMPOSITION_POLL_MS);
        waited += COMPOSITION_POLL_MS;
      }
      if (ports.isComposing()) {
        ports.announceAbandoned(reason);
        return null;
      }
      await delay(COMPOSITION_SETTLE_MS);
      waited += COMPOSITION_SETTLE_MS;
    }
    return entered;
  };

  return {
    lockReason,
    // 文書を入れた直後 (`landed` の後) でも、編集面が前の描画の lockAll で断った入力は、この差し替えが
    // 断ったもの。作り直した編集面には案内が残らないので、後片付けが終わるまでは数える。
    noteRefusedInput: () => {
      for (const hold of active) hold.refused += 1;
    },
    keepUntilAccepting: (write) => { kept.push(write); },
    enter,
    hold(reason) {
      const { refuse, entered } = createHold(reason);
      refuse(true);
      return entered;
    },
    async run(reason, capture, work) {
      const hold = await enter(reason);
      if (!hold) return undefined;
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
