import type { Breadcrumb, ElectronMainOptions, ErrorEvent, EventHint } from "@sentry/electron/main";

import { scrubReportBreadcrumb, scrubReportEvent, type ReportScrubContext } from "@/lib/diagnostics/report-scrub";

/**
 * エラーの記録 (Sentry) を送るかどうかと、送るときの設定。Sentry 本体を読まない純粋な部分で、
 * main.cjs の起動時に読む `crash-reporting.ts` と、Sentry を束ねた `crash-reporting-sentry.ts`
 * の両方が使う。テストはここを直接確かめる。
 */

export type CrashReportingInactiveReason = "no-dsn" | "development" | "test" | "opted-out";

export type CrashReportingDecision =
  | { active: true }
  | { active: false; reason: CrashReportingInactiveReason };

/** Sentry の DSN の形 (`https://<公開鍵>@<ホスト>/<プロジェクトID>`) か。 */
export function isSentryDsn(value: string | undefined | null): value is string {
  if (!value) return false;
  try {
    const url = new URL(value.trim());
    return (url.protocol === "https:" || url.protocol === "http:") && Boolean(url.username) && /^\/\d+$/u.test(url.pathname);
  } catch {
    return false;
  }
}

/**
 * 使う DSN。配布版はビルド時に埋め込んだものだけを使う。開発版を動作確認のために
 * `SIGMA_STUDIO_CRASH_REPORTING=force` で動かすときだけ、手元の受け口 (仮の DSN) を `SIGMA_SENTRY_DSN` で渡せる。
 */
export function resolveSentryDsn(input: { built: string; isPackaged: boolean; env: Readonly<Record<string, string | undefined>> }): string {
  if (input.built.trim()) return input.built.trim();
  if (!input.isPackaged && input.env.SIGMA_STUDIO_CRASH_REPORTING === "force") return (input.env.SIGMA_SENTRY_DSN ?? "").trim();
  return "";
}

/**
 * 送るかどうかを決める。DSN はビルド時に埋め込んだものだけを使い、無ければ送らない。
 * 開発版 (パッケージしていない起動、electron:dev・electron:preview・Playwright) とテストでは送らない。
 * 動作確認のためだけに `SIGMA_STUDIO_CRASH_REPORTING=force` で開発版でも有効にできる。
 */
export function decideCrashReporting(input: {
  dsn: string | undefined;
  isPackaged: boolean;
  env: Readonly<Record<string, string | undefined>>;
  enabledSetting: boolean;
}): CrashReportingDecision {
  if (!isSentryDsn(input.dsn)) return { active: false, reason: "no-dsn" };
  if (input.env.VITEST || input.env.NODE_ENV === "test") return { active: false, reason: "test" };
  if (!input.isPackaged && input.env.SIGMA_STUDIO_CRASH_REPORTING !== "force") return { active: false, reason: "development" };
  if (!input.enabledSetting) return { active: false, reason: "opted-out" };
  return { active: true };
}

/** 版の名前。Sentry のリリース名と、ソースマップのアップロード (scripts/sentry-release-artifacts.mjs) で同じものを使う。 */
export function sentryReleaseName(version: string): string {
  return `sigma-studio@${version}`;
}

// 既定の連携のうち使わないもの。
// - Console: console の出力は教材やAIの応答をそのまま出す箇所がある (ローカルのログには残す)
// - LocalVariables / LocalVariablesAsync: 例外の局所変数は教材やAIの会話そのものを持つ
// - Screenshots: 画面に教材が写る
// - PreloadInjection: 画面とのやりとりは protocol (sentry-ipc://) にし、preload を差し込まない
// - RendererEventLoopBlock: 画面の固まりの検出は IPC が要る。今は送らない
const DROPPED_MAIN_INTEGRATIONS = new Set(["Console", "LocalVariables", "LocalVariablesAsync", "Screenshots", "PreloadInjection", "RendererEventLoopBlock"]);

export function selectMainIntegrations<T extends { name: string }>(defaults: T[]): T[] {
  return defaults.filter((integration) => !DROPPED_MAIN_INTEGRATIONS.has(integration.name));
}

/**
 * 送信の手前に置く関門。設定で切ったら、エラー・ネイティブのクラッシュ・セッションを含めて何も送らない。
 * (beforeSend はエラーにしか効かないので、送信路そのものを止める。)
 */
export function gateTransport<T extends { send(envelope: never): PromiseLike<object>; flush(timeout?: number): PromiseLike<boolean> }>(
  transport: T,
  isEnabled: () => boolean,
): T {
  return {
    ...transport,
    send(envelope: never) {
      if (!isEnabled()) return Promise.resolve({});
      return transport.send(envelope);
    },
    flush(timeout?: number) {
      return transport.flush(timeout);
    },
  };
}

export interface CrashReportingTagsInput {
  version: string;
  platform: NodeJS.Platform;
  arch: string;
  /** 配布の経路 (GitHub の配布物か Microsoft Store か)。 */
  channel: "direct" | "store";
}

/** すべての記録に付ける印。OS・版は Sentry が contexts と release に入れる。 */
export function crashReportingTags(input: CrashReportingTagsInput): Record<string, string> {
  return {
    "app.version": input.version,
    "os.platform": input.platform,
    arch: input.arch,
    channel: input.channel,
  };
}

/** 送らないときは、Sentry がこの後に消す minidump を `keepDump` で手元に残す。 */
export function createBeforeSend(
  isEnabled: () => boolean,
  context: ReportScrubContext,
  keepDump?: (fileName: string, data: string | Uint8Array) => void,
) {
  return (event: ErrorEvent, hint?: EventHint): ErrorEvent | null => {
    if (!isEnabled()) {
      for (const attachment of hint?.attachments ?? []) {
        if (attachment.attachmentType === "event.minidump") keepDump?.(attachment.filename, attachment.data);
      }
      return null;
    }
    return scrubReportEvent(event, context);
  };
}

export function createBeforeBreadcrumb(context: ReportScrubContext) {
  return (breadcrumb: Breadcrumb): Breadcrumb | null => scrubReportBreadcrumb(breadcrumb, context);
}

/**
 * 収集する項目の指定。SDK 11 で `sendDefaultPii` はこの `dataCollection` に置き換わった。
 * IP アドレス (userInfo) を含め、利用者に結びつく値は集めない。
 */
export const CRASH_REPORTING_DATA_COLLECTION: NonNullable<ElectronMainOptions["dataCollection"]> = {
  userInfo: false,
  cookies: false,
  httpHeaders: false,
  httpBodies: [],
  urlQueryParams: false,
  graphQL: { document: false, variables: false },
  genAI: { inputs: false, outputs: false },
  mcp: { inputs: false, outputs: false },
  databaseQueryData: false,
  queues: false,
  stackFrameVariables: false,
};
