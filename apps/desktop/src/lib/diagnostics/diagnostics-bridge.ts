/** 落ちたときとエラーの記録の、画面と main の間の約束 (electron/ipc/diagnostics.ts)。 */

export interface DesktopDiagnosticsState {
  /** この起動でエラーの記録 (Sentry) が動いている。 */
  active: boolean;
  /** 送らない理由 (DSN が無い・開発版・テスト・設定で切った)。動いているときは null。 */
  inactiveReason: "no-dsn" | "development" | "test" | "opted-out" | null;
  /** 設定「エラーの記録を送る」。 */
  enabled: boolean;
  /** 最初の起動の知らせをまだ出していない。 */
  noticePending: boolean;
}

export type DesktopDiagnosticsExportResult =
  | { ok: true; canceled: true }
  | { ok: true; canceled: false; filePath: string }
  | { ok: false; error: string };

export interface DesktopDiagnosticsAPI {
  getState(): Promise<DesktopDiagnosticsState>;
  setEnabled(enabled: boolean): Promise<DesktopDiagnosticsState>;
  acknowledgeNotice(): Promise<DesktopDiagnosticsState>;
  exportLogs(): Promise<DesktopDiagnosticsExportResult>;
  onExportFailed(handler: (message: string) => void): () => void;
}
