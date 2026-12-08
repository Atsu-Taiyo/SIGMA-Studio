import { classifyBoundarySaveSafety } from "./boundary-save-policy";

export function syncDocumentRefWhenStateIsCurrent<T>(
  documentRef: { current: T },
  document: T,
  documentStateStamp: number,
  latestDocumentRevision: number,
): boolean {
  if (documentStateStamp !== latestDocumentRevision) {
    return false;
  }

  documentRef.current = document;
  return true;
}

export interface TimestampedDocumentChange {
  timestamp: number;
}

export interface DocumentSaveResult {
  ok: boolean;
  error?: string;
  code?: "revision-mismatch";
  skipped?: true;
  skippedReason?: string;
}

export interface SuccessfulDocumentSave<T> {
  fileId: string;
  document: T;
  revision: number;
  dirtyRevision: number;
}

/**
 * Records every successful per-file save, while updating active-document refs
 * only when that same file is still active.
 */
export function recordSuccessfulDocumentSave<T>(params: {
  savedByFileId: Map<string, SuccessfulDocumentSave<T>>;
  save: SuccessfulDocumentSave<T>;
  activeFileId: string;
  observedRevisionRef: { current: number | null };
  lastSavedDocumentRef: { current: T };
  lastSavedDirtyRevisionRef: { current: number };
  lastSyncedDocumentRef: { current: T };
}): boolean {
  params.savedByFileId.set(params.save.fileId, params.save);
  if (params.save.fileId !== params.activeFileId) {
    return false;
  }

  params.observedRevisionRef.current = params.save.revision;
  params.lastSavedDocumentRef.current = params.save.document;
  params.lastSavedDirtyRevisionRef.current = params.save.dirtyRevision;
  params.lastSyncedDocumentRef.current = params.save.document;
  return true;
}

/** A document replacement may continue only when the boundary leaves no unsaved edits or save failure. */
export async function saveBeforeDocumentReplacement(params: {
  save: () => Promise<DocumentSaveResult>;
  isDirtyAfterSave: () => boolean;
  onFailure: (result: DocumentSaveResult) => void | Promise<void>;
}): Promise<boolean> {
  const result = await params.save();
  const safety = classifyBoundarySaveSafety({
    saveOk: result.ok,
    skipped: result.skipped === true,
    dirty: params.isDirtyAfterSave(),
  });
  if (safety === "safe") {
    return true;
  }
  await params.onFailure(result);
  return false;
}

/** busy中に届いた文書通知を捨てず、timestampが最新の1件だけを保持する。 */
export function queueLatestDocumentChange<T extends TimestampedDocumentChange>(
  pendingRef: { current: T | null },
  event: T,
): void {
  if (
    pendingRef.current === null
    || event.timestamp >= pendingRef.current.timestamp
  ) {
    pendingRef.current = event;
  }
}

/** busy解除時に保留中の最新通知を一度だけ取り出す。 */
export function takeLatestDocumentChange<T>(
  pendingRef: { current: T | null },
): T | null {
  const pending = pendingRef.current;
  pendingRef.current = null;
  return pending;
}

/**
 * 外部変更通知をどう扱うか。**分類だけを純関数にした** —— 呼び出し元は 2 つの await と
 * 8 分岐と 5 種の setState を抱えていて、そのままでは「どの入力でどこへ行くか」を
 * 誰も確かめられない。
 *
 * **退避するかは「誰が書いたか」を見ない** (MISS.md R36)。読んだ版と未保存の入力をマージして、入力が競合で
 * 落ちる (マージが失敗する) ときは、AI の承認でも外部の書き込みでも、未保存の入力を退避してから読んだ版を採る
 * (`setAsideFirst`)。
 *
 * **undo できるかは「誰が書いたか」で決まる。**
 *
 * - **自分たちの自動適用 (AI 承認)** → 履歴に 1 手として積む。ユーザーから見れば自分の
 *   操作の結果なので ⌘Z で戻せなければならない。
 * - **本物の外部書き込み (別ウィンドウ・MCP・git など他者の書き込み)** → 積まない。
 *   これは「編集」ではなく「同期」で、**積むとディスク上のデータを壊す**: 記録される
 *   中身は採用前の文書なので、⌘Z でその外部変更がメモリから消え、dirty 判定になった
 *   autosave が採用済み revision でそれを書き戻して、外部の書き手の変更を消す。
 *
 * `backupAndReload` だけが `resetEditorDocument` (= `documentHistory.clear()` +
 * オーバーレイ再マウント) へ行く。**履歴を全消しする権利をこの 1 ケースに絞る**のが
 * この関数の存在理由。
 */
export type ExternalDocumentChangeOutcome<T> =
  /** 自分の保存が watcher で返ってきただけ。revision だけ採用して何もしない。 */
  | { kind: "selfWrite" }
  /** 正本と構造的に同一。revision だけ採用する。 */
  | { kind: "alreadyInSync" }
  /**
   * **自分たちの自動適用**。現在の文書を 1 手として積んでから採用する。
   *
   * - `setAsideFirst` … 未保存の入力が読んだ版と競合したので、採用の前に別教材へ退避する。
   * - `replacesWholeDocument` … 採用するのが文書まるごと (マージ結果ではない)。**呼び出し元が
   *   どのステータス文言を出すかだけを決める。**
   *
   *   全文差し替えでも UI の後始末 (overlay 再マウント・グラフパネル・pin 済み AI 参照の破棄) は
   *   **していない** —— 自分たちの適用でそこまでやるのは main 時点でも同じで、本 WI で挙動を
   *   広げないため。開いたままのパネルが AI 適用で消えたブロックを指し続ける件は follow-up。
   */
  | { kind: "adoptAsHistoryStep"; document: T; setAsideFirst: boolean; replacesWholeDocument: boolean }
  /**
   * **他者の書き込み**をマージして採用する。履歴には触らない (積みも消しもしない)。
   *
   * 打鍵中に着弾するので、選択やパネルにも触らない軽量経路。マージできたので退避するものは無い。
   */
  | { kind: "adoptMergedFromForeignWrite"; merged: T; setAsideFirst: false }
  /**
   * **他者の書き込み**を丸ごと採用する。未保存の入力が競合していれば先に退避し (`setAsideFirst`)、**履歴は消す**。
   *
   * 履歴を残せない理由: undo は文書を丸ごと差し替えるので、採用前のスナップショットが
   * スタックに残っていると ⌘Z 1 回で外部の変更がメモリから消え、dirty 判定になった
   * autosave が採用済み revision (CAS 通過) で書き戻して**ディスク上の他者の変更を消す**。
   */
  | { kind: "backupAndReload"; reason: string; setAsideFirst: boolean };

/**
 * 「画面も履歴も動かさない」結末のあと、観測 revision に何を採るか。
 *
 * **`selfWrite` と `alreadyInSync` で答えが違う。**
 *
 * `selfWrite` は自分の保存のエコーで、述語からして `loaded <= lastSave.revision`。ここで
 * 古い watcher 読み取りをそのまま代入すると ref が後退し、次の保存が CAS 失敗する
 * (「他の変更を読み込んでいます」)。だから**後退させない**。
 *
 * `alreadyInSync` は「ディスクの中身が正本と構造的に同一」なだけで、revision の出所は
 * ディスク側。台帳の再構築やバックアップからの復元で**正当に下がる**ことがあり、そこで
 * 上に張り付けると以降の `ObservedDocumentWrite` が**すべて** CAS 失敗して、
 * **再起動するまで保存できなくなる**。ディスクの言い分をそのまま採るのが正しい。
 */
export function nextObservedRevisionAfterQuietOutcome(params: {
  outcome: "selfWrite" | "alreadyInSync";
  currentObservedRevision: number | null;
  loadedRevision: number;
}): number {
  if (params.outcome === "alreadyInSync") {
    return params.loadedRevision;
  }
  return Math.max(params.currentObservedRevision ?? params.loadedRevision, params.loadedRevision);
}

/**
 * 画面も履歴も動かさない結末か (中身が今の文書と同じ / 自分の保存のエコー)。どちらも今の文書を書き換えないので、
 * 文書の差し替えの入口を通さずに決めてよい (自動保存のたびに返ってくるエコーを、変換の確定待ちで止めない)。
 */
export function decideQuietExternalDocumentChange<T>(params: {
  fileId: string;
  loadedDocument: T;
  loadedRevision: number;
  currentDocument: T;
  lastSuccessfulSave: SuccessfulDocumentSave<T> | undefined;
  areEquivalent: (a: T, b: T) => boolean;
}): "selfWrite" | "alreadyInSync" | null {
  if (params.areEquivalent(params.loadedDocument, params.currentDocument)) {
    return "alreadyInSync";
  }

  // 自分の保存が返ってきただけか。**内容の等価判定では見分けられない** —— 通知を受けてから
  // 文書を読み直すまでに 2 つの await があり、その間の打鍵で `currentDocument` が動く。
  //
  // 判定は revision だけで足りる。保存は CAS (`ObservedDocumentWrite`) で守られていて
  // revision はファイル単位で単調増加するので、外部 writer が我々のあとに書けば必ず
  // `> lastSave.revision` になる。
  //
  // **内容の一致を AND で足してはいけない。** 比べる相手は「正規化後のディスク内容」と
  // 「正規化前の自分が書いた文書」で、読み込み時の正規化ドリフトでちょうど失敗する。
  // とりわけ最上位 id が重複した文書では `repairDuplicateTopLevelIds` がリロードのたびに
  // 新しい id を振り直すので**常に不一致**になり、判定を弱めるだけになる。
  //
  // **前提**: `lastSuccessfulSave.revision` は storage 層の戻り値 (`result.revision ??
  // observedRevision + 1`) で、フォールバックは推測を含む。**過大に外すと本物の他者書き込みが
  // selfWrite として黙って握り潰され** (採用されないまま次の保存が上書きする)、過小に外すと
  // 自分の保存が外部扱いになって余計なマージが走る。storage 層が revision を単調増加で
  // 返し続けることがこの判定の前提。
  const lastSave = params.lastSuccessfulSave;
  if (
    lastSave !== undefined
    && lastSave.fileId === params.fileId
    && params.loadedRevision <= lastSave.revision
  ) {
    return "selfWrite";
  }

  return null;
}

/**
 * このアプリの AI の自動承認が書いた版。提案 ID を、その承認が書いた教材の中身の指紋
 * (`sigmaDocumentContentFingerprint`) と組で持つ。main が書いた直後に通知へ載せる。
 */
export interface AutoAppliedWrite {
  proposalIds: string[];
  contentFingerprint: string;
}

export interface OwnAutomationClaim {
  /**
   * 読んだ版が、自動承認の書いた版そのものか。取り込みを undo の 1 手として積むかと、状態表示の文言だけが
   * これで決まる。**退避するかには使わない** (`decideExternalDocumentChange`)。
   */
  isOwnAutomation: boolean;
  /** 自分たちの操作なら、その版までに書いた承認の提案 ID。違えば空。 */
  proposalIds: string[];
}

/**
 * 読んだ版が自分たちの AI の自動承認で書かれた版かを決める。**決めるのはこの関数だけ** (MISS.md R36)。
 *
 * 読み込みを始めたときに溜まっていた承認 (`writtenBeforeRead`) のどれかが書いた版の指紋と、読んだ中身の指紋が
 * 一致したときだけ自分たちの操作とし、その承認とそれより前の承認の提案 ID を 1 手にまとめる。ここでは承認を
 * 消さない。使い切るのは、読んだ版を採用したとき (`automationWritesLeftAfterAdoption`)。
 *
 * 取り違えても、未保存の入力は消えない。退避するかは作者を見ずに決める (`decideExternalDocumentChange`)。
 *
 * `loadedContentFingerprint` は、読み込みの前に承認が溜まっていたときだけ呼ぶ (教材全体を文字列にするため)。
 */
export function claimOwnAutomationWrite(params: {
  /** 読み込みを始めたときに溜まっていた承認。 */
  writtenBeforeRead: readonly AutoAppliedWrite[];
  loadedContentFingerprint: () => string;
}): OwnAutomationClaim {
  const { writtenBeforeRead } = params;
  if (writtenBeforeRead.length === 0) {
    return { isOwnAutomation: false, proposalIds: [] };
  }
  const fingerprint = params.loadedContentFingerprint();
  let matched = -1;
  for (let index = writtenBeforeRead.length - 1; index >= 0; index -= 1) {
    if (writtenBeforeRead[index].contentFingerprint === fingerprint) {
      matched = index;
      break;
    }
  }
  if (matched < 0) {
    return { isOwnAutomation: false, proposalIds: [] };
  }
  return {
    isOwnAutomation: true,
    proposalIds: [...new Set(writtenBeforeRead.slice(0, matched + 1).flatMap((write) => write.proposalIds))],
  };
}

/**
 * 読んだ版を採用した後に残す承認 (MISS.md R36)。承認は、書いた後に最初に**採用した**版で使い切る。その読み込みを
 * 始めたときに溜まっていた承認 (`writtenBeforeRead`) は、指紋が一致してもしなくても消す。
 *
 * - やめた読み込みでは呼ばない (入口が差し替えをやめた / 通知が新しい読み込みに追い越された / タブが変わった)。
 *   承認が残るので、やめた後に同じ版を読み直せば承認の 1 手になる。読み込みを始めたときや、採り方を決めたときに
 *   消していた頃は、未保存の入力を退避する間にやめた読み込みが承認を持ち去り、同じ版の次の読み込みが外部の
 *   書き込みとして取り消しの履歴を消した (#597 の 4 回目のレビュー)。
 * - 間に別の版を採用したら、承認はもう使わない。残すと、後から外部が承認と同じ中身へ戻した版まで指紋が一致して、
 *   自分たちの操作と取り違えた (#597 の 3 回目のレビュー)。
 * - 読み込みを始めた後に届いた承認 (AI の操作中に溜めた通知、退避を待つ間に届いた通知) は、まだ読めていないので残す。
 */
export function automationWritesLeftAfterAdoption(params: {
  /** 採用した版の読み込みを始めたときに溜まっていた承認。 */
  writtenBeforeRead: readonly AutoAppliedWrite[];
  /** 今溜まっている承認 (読み込みを始めた後に届いたものを含む)。 */
  pending: readonly AutoAppliedWrite[];
}): AutoAppliedWrite[] {
  return params.pending.filter((write) => !params.writtenBeforeRead.includes(write));
}

export function decideExternalDocumentChange<T>(params: {
  fileId: string;
  loadedDocument: T;
  loadedRevision: number;
  currentDocument: T;
  lastSyncedDocument: T;
  lastSuccessfulSave: SuccessfulDocumentSave<T> | undefined;
  isDirty: boolean;
  /**
   * この変更が自分たちの自動適用 (AI 承認) 由来か。undo の 1 手として積むかだけがこれで決まる。
   * `claimOwnAutomationWrite` の答えだけを渡す。
   */
  isOwnAutomation: boolean;
  areEquivalent: (a: T, b: T) => boolean;
  /** 書いたのがだれでも同じマージ。未保存の入力が競合で落ちるなら失敗する。 */
  merge: (base: T, mine: T, theirs: T) =>
    | { ok: true; merged: T }
    | { ok: false; reason: string };
}): ExternalDocumentChangeOutcome<T> {
  const quiet = decideQuietExternalDocumentChange(params);
  if (quiet) {
    return { kind: quiet };
  }

  // 1. 何を採り、先に退避するか。**誰が書いたかは見ない。** 未保存の入力が無ければ読んだ版をそのまま、あれば
  //    マージする。マージできなければ (入力が競合で落ちる・置き換わる)、未保存の入力を退避してから読んだ版を採る。
  //    AI の承認だけ競合を承認の側 (`prefer-theirs`) で解いていた頃は、入口が変換の確定を待つ間に同じ段落へ確定
  //    した文字が、退避されずに AI の文で置き換わった (#597 の 3 回目のレビュー)。
  const mergeResult = params.isDirty
    ? params.merge(params.lastSyncedDocument, params.currentDocument, params.loadedDocument)
    : null;
  const setAsideFirst = mergeResult?.ok === false;

  // 2. 誰が書いたかで決めるのは、履歴の扱いだけ。
  if (params.isOwnAutomation) {
    // 自分たちの適用はユーザーから見れば自分の操作。**どの並びでも履歴を消さない。**
    return mergeResult?.ok
      ? { kind: "adoptAsHistoryStep", document: mergeResult.merged, setAsideFirst: false, replacesWholeDocument: false }
      : { kind: "adoptAsHistoryStep", document: params.loadedDocument, setAsideFirst, replacesWholeDocument: true };
  }
  if (mergeResult?.ok) {
    // ブロック単位で安全にマージできた (同じ対象を両方が触っていない)。人間の未保存編集は
    // マージ結果にそのまま残るので、その後の自動保存で自然に永続化される。
    return { kind: "adoptMergedFromForeignWrite", merged: mergeResult.merged, setAsideFirst: false };
  }
  // 他者による全文置換。履歴は消す (上記の理由)。
  return {
    kind: "backupAndReload",
    reason: mergeResult?.ok === false ? mergeResult.reason : "foreign whole-document replacement",
    setAsideFirst,
  };
}
