import type { RefObject } from "react";

import { ensurePageLayout, repairDuplicateTopLevelIds, type DocumentBlockClock, type DocumentBlockIdFactory, type SigmaDocument } from "@/features/document";
import type { EditorSaveState, EditorStateUpdate } from "@/features/editor-state/types";
import { mergeExternalDocumentChange } from "@/lib/document-block-merge";
import { areWholeDocumentsEquivalent, wholeDocumentFingerprint } from "@/lib/whole-document-equivalence";
import { findBlock } from "@/lib/document-tree";
import type { Translate } from "@/lib/i18n";
import { getAppRuntime } from "@/lib/runtime/app-runtime";

import { getDefaultDocumentSelectionId } from "./document-helpers";
import type { RunDocumentReplacement } from "./document-replacement-gate";
import type { DocumentStorageChangeEvent } from "./document-lifecycle-types";
import {
  automationWritesLeftAfterAdoption,
  claimOwnAutomationWrite,
  decideExternalDocumentChange,
  decideQuietExternalDocumentChange,
  nextObservedRevisionAfterQuietOutcome,
  type AutoAppliedWrite,
  type SuccessfulDocumentSave,
} from "./document-state-sync";
import { isDesktopStorageChangeEvent, uniqueStringIds, updateDegradedWatcherScopes, type DegradedWatcherScope } from "./workspace-request";

export interface DocumentStorageSynchronizationOptions {
  activeFileIdRef: RefObject<string>;
  documentRef: RefObject<SigmaDocument>;
  lastSyncedDocumentRef: RefObject<SigmaDocument>;
  documentObservedRevisionRef: RefObject<number | null>;
  selectedIdRef: RefObject<string | null>;
  openFileIdsRef: RefObject<string[]>;
  workspaceReadyRef: RefObject<boolean>;
  externalChangeFileIdsRef: RefObject<Set<string>>;
  /**
   * 自動承認が書いた版 (提案 ID と中身の指紋)。読んだ版が自分たちの操作かは `claimOwnAutomationWrite` だけが決め、
   * 書いた後に最初に採用した版で使い切る (やめた読み込みでは消さない)。
   */
  pendingAutoAppliedWritesByFileRef: RefObject<Map<string, AutoAppliedWrite[]>>;
  inFlightSavePromiseRef: RefObject<Promise<unknown> | null>;
  successfulDocumentSavesRef: RefObject<Map<string, SuccessfulDocumentSave<SigmaDocument>>>;
  documentStorageChangeProcessorRef: RefObject<((event: DocumentStorageChangeEvent) => void) | null>;
  blockOperationPorts: DocumentBlockClock & DocumentBlockIdFactory;
  refreshDocumentMetadatas(): Promise<void>;
  refreshMcpEditProposals(): Promise<void>;
  switchAwayFromDeletedFile(fileId: string): Promise<void>;
  loadWorkspaceDocument(fileId: string): Promise<{ document: SigmaDocument; observedRevision: number } | null>;
  isCurrentDocumentDirty(): boolean;
  /**
   * 文書の差し替えの入口 (MISS.md R36)。入力を断って変換中でないと確かめてから、採り方を決めて文書が入るまで
   * 断る。変換が終わらずにやめたら走らせない (案内は入口が出す)。
   */
  runDocumentReplacement: RunDocumentReplacement<SigmaDocument>;
  applyAutoApprovedExternalDocument(params: {
    nextDocument: SigmaDocument;
    syncedDocument: SigmaDocument;
    syncedRevision: number;
    proposalIds: string[];
  }): void;
  applyMergedExternalDocument(document: SigmaDocument, syncedDocument: SigmaDocument, syncedRevision: number): void;
  setOpenFileIds(fileIds: string[]): void;
  setActiveFileId(fileId: string): void;
  /** タブの並びにも入れる、編集画面の保存 (`EditorShell`)。保存先へ直接書くと、退避した教材がタブに出ない。 */
  saveWorkspaceState(state: { openFileIds: string[]; activeFileId: string }): Promise<unknown>;
  setSaveState(update: EditorStateUpdate<EditorSaveState>): void;
  setStatusMessage(update: EditorStateUpdate<string>): void;
  addUnopenedBackup(fileId: string): void;
  setDegradedWatcherScopes(update: EditorStateUpdate<DegradedWatcherScope[]>): void;
  dispatchDocumentStorageChange(event: DocumentStorageChangeEvent): void;
  tEditor: Translate<"editor">;
}

/** 文書通知の購読から再読込・採用までを所有する。採用・履歴・保存の境界はhostへ返す。 */
export function registerDocumentStorageSynchronization({
  activeFileIdRef,
  documentRef,
  lastSyncedDocumentRef,
  documentObservedRevisionRef,
  selectedIdRef,
  openFileIdsRef,
  workspaceReadyRef,
  externalChangeFileIdsRef,
  pendingAutoAppliedWritesByFileRef,
  inFlightSavePromiseRef,
  successfulDocumentSavesRef,
  documentStorageChangeProcessorRef,
  blockOperationPorts: DOCUMENT_BLOCK_OPERATION_PORTS,
  refreshDocumentMetadatas,
  refreshMcpEditProposals,
  switchAwayFromDeletedFile,
  loadWorkspaceDocument,
  isCurrentDocumentDirty,
  runDocumentReplacement,
  applyAutoApprovedExternalDocument,
  applyMergedExternalDocument,
  setOpenFileIds,
  setActiveFileId,
  saveWorkspaceState,
  setSaveState,
  setStatusMessage,
  addUnopenedBackup,
  setDegradedWatcherScopes,
  dispatchDocumentStorageChange,
  tEditor,
}: DocumentStorageSynchronizationOptions): () => void {
  let cancelled = false;
  let reloadRevision = 0;
  // 退避を待つ間に同じ教材の通知がもう一度届くと、読み込みを始め直す。その間に教材が変わっていなければ、追い越された
  // 読み込みの退避をそのまま使う (同じ中身の退避の教材を 2 つ作らない)。失敗した退避と、一度使った退避は使わない。
  let setAsideCopy: { of: SigmaDocument; backup: Promise<{ fileId: string } | null> } | null = null;
  const setAsideOnce = (saveCopy: () => Promise<{ fileId: string } | null>) => {
    if (setAsideCopy?.of !== documentRef.current) {
      const copy = setAsideCopy = { of: documentRef.current, backup: saveCopy() };
      copy.backup.catch(() => { if (setAsideCopy === copy) setAsideCopy = null; });
    }
    return setAsideCopy.backup;
  };
  const processDocumentChange = (event: DocumentStorageChangeEvent) => {
    const eventFileId = event.fileId;
    // 読み込みを始め直す・やめるのは、表示中の教材への通知だけ。別の教材の通知は、表示中の教材の読み込みをやめさせない。
    // どの通知でも数え直していた頃は、未保存の入力を退避する間に別の教材の自動承認の通知が届くと、表示中の教材の
    // 取り込みまでやめていた (#597 の 4 回目のレビュー)。
    const forDisplayedMaterial = eventFileId === activeFileIdRef.current;
    const revision = forDisplayedMaterial ? ++reloadRevision : reloadRevision;
    if (forDisplayedMaterial) {
      externalChangeFileIdsRef.current.add(eventFileId);
    }

    void (async () => {
      try {
        await refreshDocumentMetadatas();

        if (cancelled || revision !== reloadRevision || eventFileId !== activeFileIdRef.current) {
          return;
        }

        if (event.change === "deleted") {
          // 教材ごと消えたので、溜めた承認を持ち越す先が無い。
          pendingAutoAppliedWritesByFileRef.current.delete(eventFileId);
          await switchAwayFromDeletedFile(eventFileId);
          return;
        }

        // 進行中の保存が記録されるまで分類しない。self-write 判定は
        // `successfulDocumentSavesRef` を読むが、そこへ書くのは保存完了後なので、
        // **エコーが先に来ると 1 つ前の保存を見て「外部変更」と誤判定する** —— そのまま
        // 古い lastSynced に対してマージし、衝突すれば履歴を全消しする。autosave 側
        // (`inFlightSavePromiseRef` の drain) と同じ待ち方をここでも通す。
        while (inFlightSavePromiseRef.current) {
          await inFlightSavePromiseRef.current.catch(() => undefined);
          if (cancelled || revision !== reloadRevision || eventFileId !== activeFileIdRef.current) {
            return;
          }
        }

        // この読み込みが読める承認は、読み込みを始めるまでに届いたものだけ。読んだ版を採用したときに使い切るのも
        // それだけにする。
        const writtenBeforeRead = pendingAutoAppliedWritesByFileRef.current.get(eventFileId) ?? [];
        const loaded = await loadWorkspaceDocument(eventFileId);
        if (cancelled || revision !== reloadRevision || eventFileId !== activeFileIdRef.current) {
          return;
        }

        if (!loaded) {
          // 読めなかった以上この通知で採用は起きない。溜めた承認は捨てる。
          pendingAutoAppliedWritesByFileRef.current.delete(eventFileId);
          setSaveState("error");
          setStatusMessage(tEditor("status.externalLoadFailed"));
          return;
        }

        const migrated = repairDuplicateTopLevelIds(
          ensurePageLayout(loaded.document),
          DOCUMENT_BLOCK_OPERATION_PORTS,
        );

        const isStale = () => cancelled || revision !== reloadRevision || eventFileId !== activeFileIdRef.current;
        // 読み込みの前に届いていた承認は、読んだ版を**採用した**ときに、指紋が一致してもしなくても使い切る。
        // 読み込みを始めた後に届いた承認は、まだ読めていないので次の読み込みへ残す。
        //
        // やめた読み込み (通知が新しい読み込みに追い越された / タブが変わった / 入口が差し替えをやめた。退避の
        // 書き込みを待つ間にやめたときも) では使わない —— 後の読み込みが同じ版を読めば、承認の 1 手になる。
        const consumeApprovalsWrittenBeforeRead = () => {
          const remaining = automationWritesLeftAfterAdoption({
            writtenBeforeRead,
            pending: pendingAutoAppliedWritesByFileRef.current.get(eventFileId) ?? [],
          });
          if (remaining.length > 0) {
            pendingAutoAppliedWritesByFileRef.current.set(eventFileId, remaining);
          } else {
            pendingAutoAppliedWritesByFileRef.current.delete(eventFileId);
          }
        };
        // 自分の保存が返ってきただけ / Payloadが正本と構造的に同一。どちらも新しい
        // revisionを採用するだけで、画面も履歴も動かさない。
        //
        // **観測 revision の採り方は結末ごとに違う** (`selfWrite` は後退させない /
        // `alreadyInSync` はディスクの言い分をそのまま採る)。理由は関数側に書いてある。
        const adoptQuietly = (outcome: "selfWrite" | "alreadyInSync") => {
          // 読んだ版を採用するので、読み込みの前に届いていた承認はここで使い切る (読んだ版が承認の書いた版なら、
          // 画面はもうその中身になっている)。
          consumeApprovalsWrittenBeforeRead();
          documentObservedRevisionRef.current = nextObservedRevisionAfterQuietOutcome({
            outcome,
            currentObservedRevision: documentObservedRevisionRef.current,
            loadedRevision: loaded.observedRevision,
          });
          lastSyncedDocumentRef.current = migrated;
        };

        // 今の文書を書き換えない結末は、入口を通さずにその場で採る。自動保存のたびに返ってくるエコーを、
        // 変換の確定待ちで止めない (変換が長く続いても、読み込みをやめた案内を出さない)。
        const quiet = decideQuietExternalDocumentChange<SigmaDocument>({
          fileId: eventFileId,
          loadedDocument: migrated,
          loadedRevision: loaded.observedRevision,
          currentDocument: documentRef.current,
          lastSuccessfulSave: successfulDocumentSavesRef.current.get(eventFileId),
          areEquivalent: areWholeDocumentsEquivalent,
        });
        if (quiet) {
          adoptQuietly(quiet);
          return;
        }

        // 採り方を決めるところから、文書が入るまでを入口の中で行う。入口は図形の編集を流し込んで入力を断り、
        // 変換中でないと確かめてから (変換中なら断るのを解いて確定を待ち、断り直してから) ここへ来る。断って
        // いる間は文書が変わらないので、決めた採り方が古くならず、確定した文字はマージにも退避にも入る。
        // 変換中に決めると、確定した文字は採り方にも退避にも入らず、読み直した段落の途中に挿し込まれて
        // いた (MISS.md R36)。
        await runDocumentReplacement("outsideChange", async ({ setAside: saveCopy, replace, landed }) => {
          if (isStale()) {
            return;
          }
          const setAside = () => setAsideOnce(saveCopy);
          // 読んだ版が自分たちの AI の自動承認で書かれた版かを決める。決めるのは `claimOwnAutomationWrite` だけで、
          // 決まるのは取り込みを undo の 1 手にするかと状態表示の文言だけ。退避するかは見ない
          // (`decideExternalDocumentChange`)。ここから分類までは await を挟まない。承認はここでは消さない。
          const own = claimOwnAutomationWrite({
            writtenBeforeRead,
            loadedContentFingerprint: () => wholeDocumentFingerprint(migrated),
          });

          // 分類だけは純関数へ出してある (`decideExternalDocumentChange`)。この関数は 2 つの
          // await と 5 種の setState を抱えていて、そのままでは「どの入力でどこへ行くか」を
          // 誰も確かめられなかった。
          const outcome = decideExternalDocumentChange<SigmaDocument>({
            fileId: eventFileId,
            loadedDocument: migrated,
            loadedRevision: loaded.observedRevision,
            currentDocument: documentRef.current,
            lastSyncedDocument: lastSyncedDocumentRef.current,
            lastSuccessfulSave: successfulDocumentSavesRef.current.get(eventFileId),
            isDirty: isCurrentDocumentDirty(),
            // undo できるかは作者で決まる。AI 承認は自分たちの適用なので 1 手として積み、
            // 他者の書き込みは積まない (積むと ⌘Z + autosave でディスク上の変更を消す)。
            // 退避するかは作者で変えない (下の `merge` は誰が書いても同じ)。
            //
            // 承認の書いた版の指紋で「自分たちのものか」を判定できるのは、**次の 2 つの前提が
            // 成り立っている間だけ**:
            //
            // 1. `autoAppliedWrite` を付ける箇所が `electron/proposal-approval.ts` の
            //    `...(options.autoApplied ? { autoAppliedWrite: { proposalIds, contentFingerprint } } : {})`
            //    ただ 1 つで、発行元はこのアプリ自身の自動承認経路だけ。MCP 由来の書き込みも
            //    「アプリ自身の自動化が提案を適用した」ものなので own で正しい。
            // 2. `app.requestSingleInstanceLock()` と単一の `mainWindow` により、**エディタの
            //    レンダラは常に 1 つ**。だから「別ウィンドウの自動適用を自分のものと誤認する」
            //    経路が存在しない。
            //
            // **マルチウィンドウを入れるならここを見直すこと。** 他ウィンドウの自動適用が own と
            // 誤判定されると、その変更が 1 手として積まれ、⌘Z でメモリから消えたあと dirty 判定の
            // autosave が採用済み revision で書き戻して、相手の変更をディスク上から消す。
            isOwnAutomation: own.isOwnAutomation,
            areEquivalent: areWholeDocumentsEquivalent,
            // 誰が書いても同じマージ。未保存の入力が競合で落ちるなら失敗し、退避してから読んだ版を採る。
            merge: (base, mine, theirs) => mergeExternalDocumentChange(base, mine, theirs),
          });

          if (outcome.kind === "selfWrite" || outcome.kind === "alreadyInSync") {
            // 確定を待つ間に、今の文書がディスクと同じになった。
            adoptQuietly(outcome.kind);
            return;
          }

          // 未保存の入力が読んだ版と競合したら、誰が書いた版でも、ここで同じように退避してから採る。退避の書き込みを
          // 待つ間の入力は入口で断る (退避にも読み直した文書にも入らず、黙って消えていた。MISS.md R36)。
          const backup = outcome.setAsideFirst ? await setAside() : null;
          if (outcome.setAsideFirst && isStale()) {
            // 退避を待つ間に、表示中の教材の新しい通知に追い越された (またはタブが変わった)。承認は使っていないので、
            // 後の読み込みが同じ版を読めば承認の 1 手になる。
            return;
          }
          setAsideCopy = null;

          // ここから先は、どの採り方でも読んだ版を採用する。読み込みの前に届いていた承認を使い切る。
          consumeApprovalsWrittenBeforeRead();
          if (backup) addUnopenedBackup(backup.fileId);

          if (outcome.kind === "adoptAsHistoryStep") {
            // 自分たちの自動適用 (AI 承認)。ユーザーから見れば自分の操作なので、現在の文書を
            // 1 手として積んでから採用する。**どの並びでも履歴は消さない。**
            applyAutoApprovedExternalDocument({
              nextDocument: outcome.document,
              syncedDocument: migrated,
              syncedRevision: loaded.observedRevision,
              proposalIds: own.proposalIds,
            });
            landed();
            if (backup) {
              // 退避先を開いておかないと、逃がした未保存の編集にユーザーが辿り着けない。
              const nextOpenFileIds = uniqueStringIds([
                ...openFileIdsRef.current,
                backup.fileId,
                eventFileId,
              ]);
              setOpenFileIds(nextOpenFileIds);
              setActiveFileId(eventFileId);
              await saveWorkspaceState({ openFileIds: nextOpenFileIds, activeFileId: eventFileId });
            }
            await refreshDocumentMetadatas();
            setSaveState("saved");
            setStatusMessage(backup
              ? tEditor("status.externalLoadedSetAside")
              : outcome.replacesWholeDocument
                ? tEditor("status.externalLoaded")
                : tEditor("status.aiMerged"));
            return;
          }

          if (outcome.kind === "adoptMergedFromForeignWrite") {
            // 他者の書き込みをマージして採用。**履歴には積みも消しもしない** (これは編集では
            // なく同期)。打鍵中に着弾するので選択やパネルにも触らない軽量経路。
            applyMergedExternalDocument(outcome.merged, migrated, loaded.observedRevision);
            landed();
            await refreshDocumentMetadatas();
            setSaveState("saved");
            setStatusMessage(tEditor("status.aiMerged"));
            return;
          }

          // ここから下だけが履歴を失う経路 (他者の書き込みを丸ごと採る)。競合した未保存の編集は上で退避してある。
          const currentSelectedId = selectedIdRef.current;
          const nextSelectedId = currentSelectedId && findBlock(migrated, currentSelectedId)
            ? currentSelectedId
            : getDefaultDocumentSelectionId(migrated);
          const nextOpenFileIds = uniqueStringIds([
            ...openFileIdsRef.current,
            ...(backup ? [backup.fileId] : []),
            eventFileId,
          ]);

          replace(migrated, nextSelectedId, loaded.observedRevision);
          setOpenFileIds(nextOpenFileIds);
          setActiveFileId(eventFileId);
          await saveWorkspaceState({ openFileIds: nextOpenFileIds, activeFileId: eventFileId });
          await refreshDocumentMetadatas();
          setSaveState("saved");
          setStatusMessage(backup
            ? tEditor("status.externalLoadedSetAside")
            : tEditor("status.externalLoaded"));
        });
      } finally {
        externalChangeFileIdsRef.current.delete(eventFileId);
      }
    })().catch((error) => {
      if (cancelled) {
        return;
      }
      setSaveState("error");
      setStatusMessage(error instanceof Error ? error.message : tEditor("status.externalLoadFailed"));
    });
  };
  documentStorageChangeProcessorRef.current = processDocumentChange;

  // desktop は fs.watch、web は他タブからの BroadcastChannel。どちらも同じ形の
  // 変更イベントで届くので、購読側は保存先を意識しない。
  const unsubscribe = getAppRuntime().library.onChange((event) => {
    if (!isDesktopStorageChangeEvent(event) || !workspaceReadyRef.current) {
      return;
    }

    if (event.type === "workspace" || event.type === "library") {
      void refreshDocumentMetadatas();
      return;
    }

    if (event.type === "mcpProposal") {
      void refreshMcpEditProposals();
      return;
    }

    if (event.type === "watcher") {
      setDegradedWatcherScopes((current) => updateDegradedWatcherScopes(current, event));
      return;
    }

    if (event.type === "documentVersion") {
      return;
    }

    // approve/revertだけでなく、正本文書を返さないreject/rebase中にも通知は届き得る。
    // active fileの最新1件を保留し、busy解除後に通常のload/merge経路へ必ず流す。
    // approve/revert自身の通知は、返却済み正本と構造的に同一なら下の比較で自然にno-opになる。
    dispatchDocumentStorageChange(event);
  });

  return () => {
    cancelled = true;
    if (documentStorageChangeProcessorRef.current === processDocumentChange) {
      documentStorageChangeProcessorRef.current = null;
    }
    unsubscribe();
  };
}
