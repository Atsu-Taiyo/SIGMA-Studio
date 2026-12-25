import { appendFileSync, mkdirSync, renameSync, statSync, unlinkSync } from "node:fs";
import path from "node:path";

// ライブラリ(教材台帳)まわりの診断ログ。ロック待ち・破損検知・救済処理などの
// 事実を追跡できるようにするためのもの。ログ自体の書き込み失敗が本処理を
// 巻き込んで壊すことがあってはならないため、この関数は絶対に throw しない。
//
// 置き場所の制約: ログ・ロックファイルは必ず data/ 直下ではなく
// data/logs, data/locks のサブディレクトリに置くこと。
// local-sigma-doc-store.ts は watch(this.dataDir, ...) を非再帰で張っており、
// data/ 直下にファイルが増えるとその !filename 分岐が発火し、MCP側の変更ごとに
// 偽の library change イベントが renderer へ飛んでしまう。

export const LOGS_DIR_NAME = "logs";
export const LOCKS_DIR_NAME = "locks";
export const LEDGER_LOG_FILE_NAME = "ledger.log";

/** ログ末尾がこのバイト数を超えたら ledger.log -> ledger.log.1 へロールする。 */
export const LEDGER_LOG_ROTATE_BYTES = 2 * 1024 * 1024;

export type LedgerEvent =
  | "workspace-auto-created"
  | "workspace-auto-restored"
  | "ledger-row-repaired"
  | "ledger-row-quarantined"
  | "ledger-array-quarantined"
  | "ledger-restored-from-backup"
  | "ledger-corrupt-preserved"
  | "ledger-schema-mismatch"
  | "ledger-backup-schema-mismatch"
  | "ledger-lock-waited"
  | "ledger-lock-broken"
  | "ledger-lock-timeout"
  | "ledger-lock-lost"
  | "document-save-revision-mismatch"
  | "document-save-failed"
  | "document-save-recovered"
  | "document-save-recovery-failed"
  | "document-save-body-unavailable"
  | "document-save-marker-unavailable"
  | "document-save-cleanup-failed"
  | "document-save-observer-failed"
  | "authoring-style-write-failed"
  | "authoring-style-read-failed"
  | "authoring-style-review-failed"
  | "authoring-style-summary-failed"
  | "authoring-style-sync-failed"
  | "shared-document-save-failed"
  | "shared-asset-save-failed"
  | "shared-asset-repair-attempted"
  | "shared-document-sync-failed"
  // 教材が次の世代に移り (過去の版への復元、形式の更新)、この端末の記録はもう送れない (MISS R44)。送れずに残った編集の数つき。
  // ended の後は、今の教材を開いた (followed。アプリが自分で開いたか、利用者が開いたか) か、利用者が選ぶまで待つ (held。
  // 送れなかった編集がある unsent、有無を確かめられなかった unsure)。待つ間は何も送らないので、サーバーの側の記録には残らない。
  | "shared-document-epoch-ended"
  | "shared-document-epoch-followed"
  | "shared-document-epoch-held"
  // 共有教材のAI提案の承認の失敗。断られた段階 (承認前の同期・承認の送信)、サーバーのコードと理由。
  | "shared-proposal-approval-failed"
  // 画像以外の理由で断られた未同期の編集 (MISS R21)。1つにまとめて送り直して通ったもの (merged)、
  // それでも断られて送り直しを止めたもの (held)、この端末の版をコピーに残してサーバーの版に戻したもの
  // (followed-server)、戻した後に古い記録あてに届いた編集をコピーに入れたもの (followed-edit-kept)。
  // edit-separated は、相手の編集と合わせて同じ参照が 2 つになった編集を、分ける印と一緒に送ったもの (R37)。
  // 最初の紙が消えた編集を、補った紙と一緒に送ったものも含む (R43)。
  // merge-settled は、サーバーへ送る前に、届いた編集・窓の編集に印や最初の紙を足したもの (R37・R43)。
  // MISS R3: 通常の同期ではどれも出ない。
  | "shared-document-merge-settled"
  | "shared-document-edit-separated"
  | "shared-document-edits-merged"
  | "shared-document-edits-held"
  | "shared-document-followed-server"
  | "shared-document-followed-edit-kept"
  // 図形の置き場が同時に作られて見えなくなった図形を戻す分 (MISS R34) を、サーバーが断ったので捨てたもの。
  // 利用者の編集はこれに依存しないので、そのまま同期する。MISS R3: 通常の同期では出ない。
  | "shared-document-repair-dropped"
  // 戻す分を当てた後に決めた余裕 (64 KiB) が残らないので、送らずに見送ったもの。図形は次の機会まで戻らない。
  // 利用者の編集は先に送り、戻す分が容量を使ったせいで断られないようにする。MISS R3: 通常の同期では出ない。
  | "shared-document-repair-deferred"
  // 共有教材の画像の補修 (#251。MISS R3: 通常の同期では出ない)。
  | "shared-asset-repair"
  // 共有中のワークスペースに作成先の指定なしで作った教材 (取り込みなど)。オフラインで端末に置いた
  // (deferred) ものと、カタログを通らず端末だけにあったのを共有先へ上げ直した (adopted) もの。
  // MISS R3: 通常の作成ではどちらも出ない。
  | "shared-default-create-deferred"
  // 公開リンクから開いた教材の置き場所 (`createFileFromLink`) のワークスペースを作った (初めてのリンク、前のものが消えた)。
  | "linked-material-workspace-created"
  // 安全側に倒した経路 (R3。正常な経路では出ない): 今のカタログを読めずに台帳の印だけで決めた (catalog-unread)、
  // 印のあるワークスペースをカタログが共有中と示したので、印を外して作り直した (unmarked。共有は断るので起きないはず)。
  | "linked-material-catalog-unread"
  | "linked-material-workspace-unmarked"
  | "document-version-capture-failed"
  | "document-version-cleanup-failed"
  | "document-version-index-tail-recovered"
  | "local-store-watch-failed"
  | "local-store-watch-restarted"
  | "local-store-watch-permanently-failed"
  | "orphan-documents-adopted"
  // 起動時に開ける教材が1つも無かったので、空の教材を作って開いた (最後の教材の削除・何も書かない
  // 新規教材の片付けのあと)。MISS R3: 教材が残っている起動では出ない。
  | "startup-document-created"
  | "orphan-adoption-skipped"
  | "file-rehomed"
  | "file-body-missing"
  | "file-body-unreadable-by-reconcile"
  | "file-soft-deleted-by-reconcile"
  // AI編集提案の三者マージ (MISS R3: mainとMCPの退避もここで数える)。
  | "proposal-merge-auto-apply-deferred"
  | "proposal-merge-fallback";

export function getLogsDir(dataDir: string): string {
  return path.join(dataDir, LOGS_DIR_NAME);
}

export function getLocksDir(dataDir: string): string {
  return path.join(dataDir, LOCKS_DIR_NAME);
}

export function getLedgerLogPath(dataDir: string): string {
  return path.join(getLogsDir(dataDir), LEDGER_LOG_FILE_NAME);
}

function currentRole(): "mcp" | "main" {
  return process.env.SIGMA_STUDIO_MCP_PROVIDER ? "mcp" : "main";
}

function rotateIfNeeded(logPath: string): void {
  try {
    const stats = statSync(logPath);
    if (stats.size <= LEDGER_LOG_ROTATE_BYTES) {
      return;
    }
  } catch {
    // ファイルがまだ無ければローテーション不要。
    return;
  }

  const rotatedPath = `${logPath}.1`;
  try {
    unlinkSync(rotatedPath);
  } catch {
    // 既存の .1 が無ければ無視。
  }
  try {
    renameSync(logPath, rotatedPath);
  } catch {
    // rename に失敗しても致命的ではない(次回書き込みで再試行される)。
  }
}

function appendLine(dataDir: string, line: string): void {
  const logsDir = getLogsDir(dataDir);
  mkdirSync(logsDir, { recursive: true });
  const logPath = getLedgerLogPath(dataDir);
  rotateIfNeeded(logPath);
  appendFileSync(logPath, line + "\n", "utf8");
}

/**
 * 台帳まわりのイベントを記録する。console.warn への出力と
 * <dataDir>/logs/ledger.log への追記(ベストエフォート)の両方を行う。
 * いかなる失敗も外へ throw しない。
 */
export function logLedgerEvent(dataDir: string, event: LedgerEvent, fields?: Record<string, unknown>): void {
  let line: string;
  try {
    const record = {
      ts: new Date().toISOString(),
      pid: process.pid,
      role: currentRole(),
      event,
      ...fields,
    };
    line = JSON.stringify(record);
  } catch {
    // fields に循環参照などがあり stringify できない場合は諦める。
    return;
  }

  try {
    console.warn(`[sigma:ledger] ${line}`);
  } catch {
    // 出力先が閉じている等は無視。
  }

  try {
    appendLine(dataDir, line);
  } catch {
    // ログの永続化に失敗しても本処理には影響させない。
  }
}
