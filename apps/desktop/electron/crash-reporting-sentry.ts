import {
  addBreadcrumb,
  captureMessage,
  flush,
  init,
  IPCMode,
  makeElectronOfflineTransport,
  type ElectronMainOptions,
} from "@sentry/electron/main";

import type { ReportScrubContext } from "@/lib/diagnostics/report-scrub";

import {
  createBeforeBreadcrumb,
  createBeforeSend,
  CRASH_REPORTING_DATA_COLLECTION,
  gateTransport,
  selectMainIntegrations,
  sentryReleaseName,
} from "./crash-reporting-options";

/**
 * Sentry を束ねた別の bundle (dist-electron/crash-reporting-sentry.cjs)。送る設定のときだけ
 * `crash-reporting.ts` が読み込む。送らない起動 (開発版・テスト・設定で切った・DSN が無い) では
 * Sentry のコードを読まないので、起動の時間が変わらない。
 */

export interface StartSentryInput {
  dsn: string;
  version: string;
  tags: Record<string, string>;
  scrubContext: ReportScrubContext;
  isEnabled: () => boolean;
  /** 設定がオフの間に落ちた分の minidump を手元に残す。 */
  keepDump: (fileName: string, data: string | Uint8Array) => void;
}

export interface SentryHandle {
  captureMessage(message: string, level: "warning" | "error", tags?: Record<string, string>): void;
  addBreadcrumb(message: string, data?: Record<string, string | number | null>): void;
  flush(timeoutMs: number): Promise<boolean>;
}

export function startSentry(input: StartSentryInput): SentryHandle {
  const makeTransport = makeElectronOfflineTransport();
  const options: ElectronMainOptions = {
    dsn: input.dsn,
    release: sentryReleaseName(input.version),
    environment: "production",
    // 画面からは sentry-ipc:// へ送る。preload に手を入れず、本体の信頼済み IPC とも混ざらない。
    ipcMode: IPCMode.Protocol,
    dataCollection: CRASH_REPORTING_DATA_COLLECTION,
    attachScreenshot: false,
    sendClientReports: false,
    maxBreadcrumbs: 50,
    integrations: defaults => selectMainIntegrations(defaults),
    initialScope: { tags: input.tags },
    beforeSend: createBeforeSend(input.isEnabled, input.scrubContext, input.keepDump),
    beforeBreadcrumb: createBeforeBreadcrumb(input.scrubContext),
    // 送れないとき (オフライン) は userData/sentry に残し、次に送れるとき (次の起動を含む) に送る。
    // The SDK also sends queued envelopes from its retry timer. Check consent inside
    // the offline transport as well as at the entry point for new envelopes.
    transport: transportOptions => gateTransport(makeTransport({
      ...transportOptions,
      shouldSend: input.isEnabled,
      shouldStore: input.isEnabled,
    }), input.isEnabled),
  };
  init(options);
  return {
    captureMessage(message, level, tags) {
      captureMessage(message, { level, tags });
    },
    addBreadcrumb(message, data) {
      addBreadcrumb({ category: "process", message, level: "warning", data });
    },
    flush(timeoutMs) {
      return flush(timeoutMs);
    },
  };
}
