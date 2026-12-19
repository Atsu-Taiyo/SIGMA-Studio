/**
 * エラーの記録 (Sentry) とローカルのログから、利用者を特定できる値と教材・AIの中身を消す。
 *
 * main (`electron/crash-reporting-options.ts`) と画面 (`components/DiagnosticsReporting.tsx`) が
 * 同じ関数を使う。Sentry の型には依存せず、送る直前の JSON の形だけを扱う。
 *
 * 消すもの:
 * - 教材の本文・AIへの指示と返事: 引用符で囲まれた長い文字列と日本語を含む文字列、
 *   AI・教材の中身を持つ breadcrumb、例外の局所変数、送信本文
 * - ファイルのパスにあるユーザー名 (ホームフォルダ・OSのユーザー名)
 * - メールアドレス、トークン類 (Bearer・APIキー・JWT・URLの秘密のクエリ・長い16進/base64)
 * - 利用者とPC名 (`user`・`server_name`・`device.name`)
 */

export interface ReportScrubContext {
  /** 見つけたら `~` に置き換えるホームフォルダ (例 `/Users/name`、`C:\Users\name`)。 */
  readonly homeDirs: readonly string[];
  /** 見つけたら `[user]` に置き換えるOSのユーザー名。 */
  readonly userNames: readonly string[];
}

export const MAX_REPORT_TEXT_LENGTH = 1000;

const REDACTED_TEXT = "[text]";
const REDACTED_EMAIL = "[email]";
const REDACTED_TOKEN = "[token]";
const REDACTED_USER = "[user]";

export function createReportScrubContext(input: { homeDir?: string | null; userName?: string | null }): ReportScrubContext {
  const homeDirs = new Set<string>();
  const home = input.homeDir?.trim();
  if (home && home.length > 3) {
    homeDirs.add(home.replace(/[\\/]+$/u, ""));
  }
  const userNames = new Set<string>();
  const user = input.userName?.trim();
  // 1文字の名前は誤検出が多すぎる。パスの中の名前は下のパターンが消す。
  if (user && user.length >= 2) userNames.add(user);
  return { homeDirs: [...homeDirs], userNames: [...userNames] };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

const homePathPatterns: Array<[RegExp, string]> = [
  // macOS / Linux。file:// の URL と、URL エンコードされた区切りも含む。
  [/(\/(?:Users|home))\/[^/\s"'<>`:;,)\]]+/gu, "$1/~"],
  [/(%2F(?:Users|home))%2F[^%\s"'<>`]+/giu, "$1%2F~"],
  // Windows。`C:\Users\name`、`C:/Users/name`、JSON でエスケープされた `C:\\Users\\name`。
  [/([A-Za-z]:(?:\\\\|\\|\/)(?:Users|Documents and Settings)(?:\\\\|\\|\/))[^\\/\s"'<>`:;,)\]]+/giu, "$1~"],
];

// ユーザー名を消す前に置き換える (名前がメールアドレスの一部のことがある)。
const EMAIL_PATTERN = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/gu;

const secretPatterns: Array<[RegExp, string]> = [
  // Authorization ヘッダー
  [/\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{8,}/giu, `$1 ${REDACTED_TOKEN}`],
  // JWT
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]+)?/gu, REDACTED_TOKEN],
  // 既知のキーの形 (OpenAI / Anthropic / GitHub / Slack / AWS / Google / Stripe など)
  [/\b(?:sk|pk|rk)-(?:ant-|proj-|live_|test_)?[A-Za-z0-9_-]{16,}/gu, REDACTED_TOKEN],
  [/\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{16,}/gu, REDACTED_TOKEN],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/gu, REDACTED_TOKEN],
  [/\bAKIA[0-9A-Z]{16}\b/gu, REDACTED_TOKEN],
  [/\bAIza[0-9A-Za-z_-]{30,}/gu, REDACTED_TOKEN],
  [/\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}/gu, REDACTED_TOKEN],
  [/\bsbp_[A-Za-z0-9]{20,}/gu, REDACTED_TOKEN],
  // key=value の形の秘密 (URL のクエリ、環境変数、JSON)
  [/\b((?:access_?token|refresh_?token|id_?token|token|api_?key|apikey|secret|client_?secret|password|passwd|pwd|authorization|cookie|signature)["']?\s*[=:]\s*["']?)(?!(?:Bearer|Basic|Token)\s|\[)[^\s&"',;}]{4,}/giu, `$1${REDACTED_TOKEN}`],
  // URL のクエリに載る一時的な秘密 (OAuth の code・state、署名など)
  [/([?&](?:code|state|key|sig|session|auth)=)[^&#\s"']+/giu, `$1${REDACTED_TOKEN}`],
  // 長い16進とbase64url (ハッシュ・鍵・署名)
  [/\b[0-9a-f]{32,}\b/giu, REDACTED_TOKEN],
  [/(?<![A-Za-z0-9_/.-])[A-Za-z0-9_-]{40,}={0,2}(?![A-Za-z0-9_/.-])/gu, REDACTED_TOKEN],
];

// 日本語 (ひらがな・カタカナ・漢字) を含むか。教材とAIの会話はほとんど日本語なので、
// 引用された日本語は中身として扱う。
const CJK = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]/u;

/** 引用された中身 (教材の本文・AIの指示と返事・ファイル名) を `[text]` にする。 */
function redactQuoted(text: string): string {
  return text
    .replace(/"((?:[^"\\\n]|\\.){1,2000})"/gu, (whole, inner: string) => (isContentLike(inner) ? `"${REDACTED_TEXT}"` : whole))
    .replace(/'((?:[^'\\\n]|\\.){1,2000})'/gu, (whole, inner: string) => (isContentLike(inner) ? `'${REDACTED_TEXT}'` : whole))
    .replace(/`([^`\n]{1,2000})`/gu, (whole, inner: string) => (isContentLike(inner) ? `\`${REDACTED_TEXT}\`` : whole))
    .replace(/「[^」]{1,2000}」/gu, `「${REDACTED_TEXT}」`)
    .replace(/『[^』]{1,2000}』/gu, `『${REDACTED_TEXT}』`)
    .replace(/“[^”]{1,2000}”/gu, `“${REDACTED_TEXT}”`);
}

const PATH_LIKE = /^(?:\/|~[\\/]|[A-Za-z]:[\\/]|file:|app:|https?:)/u;

function isContentLike(inner: string): boolean {
  if (inner === REDACTED_TEXT) return false;
  if (PATH_LIKE.test(inner)) return false;
  return CJK.test(inner) || inner.length >= 24 || /\s\S+\s/u.test(inner);
}

/** パスの中で、日本語の名前 (教材やフォルダの名前) の部分だけを `[name]` にする。 */
function redactPathNames(text: string): string {
  return text.replace(/(^|[\\/])([^\\/\n"'`]*[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff][^\\/\n"'`]*)(?=[\\/]|$|["'`])/gu, "$1[name]");
}

/** 1つの文字列から、ユーザー名・パス・メール・トークン・引用された中身を消し、長さを抑える。 */
export function scrubReportText(text: string, context: ReportScrubContext, maxLength = MAX_REPORT_TEXT_LENGTH): string {
  let next = text.replace(EMAIL_PATTERN, REDACTED_EMAIL);
  for (const home of context.homeDirs) {
    // 最後の部分 (ユーザー名) だけを ~ にする。`/Users/name` → `/Users/~`、`C:\Users\Taro Yamada` → `C:\Users\~`。
    const masked = home.replace(/[^\\/]+$/u, "~");
    const variants: Array<[string, string]> = [
      [home, masked],
      [home.replace(/\\/gu, "/"), masked.replace(/\\/gu, "/")],
      [home.replace(/\\/gu, "\\\\"), masked.replace(/\\/gu, "\\\\")],
      [encodeURIComponent(home), encodeURIComponent(masked).replace("%7E", "~")],
    ];
    for (const [variant, replacement] of variants) {
      next = next.replace(new RegExp(escapeRegExp(variant), "giu"), () => replacement);
    }
  }
  for (const [pattern, replacement] of homePathPatterns) next = next.replace(pattern, replacement);
  for (const user of context.userNames) {
    next = next.replace(new RegExp(`(?<![A-Za-z0-9_])${escapeRegExp(user)}(?![A-Za-z0-9_])`, "giu"), REDACTED_USER);
  }
  for (const [pattern, replacement] of secretPatterns) next = next.replace(pattern, replacement);
  next = redactQuoted(next);
  next = next.replace(/(?:\/(?:Users|home)\/~|[A-Za-z]:(?:\\\\|\\|\/)Users(?:\\\\|\\|\/)~)[^\s"'`<>]*/giu, match => redactPathNames(match));
  if (next.length > maxLength) next = `${next.slice(0, maxLength)}…`;
  return next;
}

/** URL からクエリと #以降を落とし、パスのユーザー名を消す。 */
export function scrubReportUrl(url: string, context: ReportScrubContext): string {
  const cut = url.search(/[?#]/u);
  return scrubReportText(cut >= 0 ? url.slice(0, cut) : url, context, 300);
}

function scrubDeep(value: unknown, context: ReportScrubContext, depth = 0): unknown {
  if (typeof value === "string") return scrubReportText(value, context);
  if (depth > 6 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.slice(0, 50).map((item) => scrubDeep(item, context, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) out[key] = scrubDeep(item, context, depth + 1);
  return out;
}

// breadcrumb の data に残してよい鍵。ほかは中身 (教材・AIの会話・引数) を持ちうるので捨てる。
const BREADCRUMB_DATA_KEYS = new Set([
  "method", "status_code", "reason", "exitCode", "exit_code", "signal", "type", "name", "serviceName",
  "from", "to", "level", "id", "process", "category",
]);
const BREADCRUMB_URL_KEYS = new Set(["url", "from", "to"]);
// 中身を持つ breadcrumb の種類。console は教材やAIの応答をそのまま出す箇所があるので送らない。
const DROPPED_BREADCRUMB_CATEGORIES = new Set(["console", "ui.input", "xhr.body", "fetch.body"]);

export interface ReportBreadcrumb {
  category?: string;
  message?: string;
  data?: { [key: string]: unknown };
}

/** 送ってよい形に直した breadcrumb を返す。捨てるべきものは null。 */
export function scrubReportBreadcrumb<T extends ReportBreadcrumb>(breadcrumb: T, context: ReportScrubContext): T | null {
  if (breadcrumb.category && DROPPED_BREADCRUMB_CATEGORIES.has(breadcrumb.category)) return null;
  const next: ReportBreadcrumb = { ...breadcrumb };
  if (typeof next.message === "string") {
    let message = next.message;
    // クリックした要素のセレクタに付く属性 (title・aria-label・alt などは教材名や本文を持ちうる)。
    if (next.category?.startsWith("ui.")) message = message.replace(/\[[^\]]*\]/gu, "");
    next.message = scrubReportText(message, context, 300);
  }
  if (next.data && typeof next.data === "object") {
    const data: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(next.data)) {
      if (!BREADCRUMB_DATA_KEYS.has(key) && !BREADCRUMB_URL_KEYS.has(key)) continue;
      if (typeof value === "string") {
        data[key] = BREADCRUMB_URL_KEYS.has(key) ? scrubReportUrl(value, context) : scrubReportText(value, context, 200);
      } else if (typeof value === "number" || typeof value === "boolean" || value === null) {
        data[key] = value;
      }
    }
    next.data = data;
  }
  return next as T;
}

interface ReportFrame {
  filename?: string;
  abs_path?: string;
  module?: string;
  function?: string;
  vars?: unknown;
  context_line?: string;
  pre_context?: string[];
  post_context?: string[];
  [key: string]: unknown;
}

function scrubFrames(frames: unknown, context: ReportScrubContext): void {
  if (!Array.isArray(frames)) return;
  for (const frame of frames as ReportFrame[]) {
    if (!frame || typeof frame !== "object") continue;
    // 局所変数は教材やAIの会話そのものを持つ。
    delete frame.vars;
    for (const key of ["filename", "abs_path", "module"] as const) {
      if (typeof frame[key] === "string") frame[key] = scrubReportText(frame[key], context, 500);
    }
  }
}

function scrubStacktraceHolder(holder: unknown, context: ReportScrubContext): void {
  if (!holder || typeof holder !== "object") return;
  const stacktrace = (holder as { stacktrace?: { frames?: unknown } }).stacktrace;
  if (stacktrace) scrubFrames(stacktrace.frames, context);
}

/** 送る直前の Sentry のイベントを、上の方針で書き換える (同じオブジェクトを書き換えて返す)。 */
export function scrubReportEvent<T extends object>(event: T, context: ReportScrubContext): T {
  const target = event as Record<string, unknown> & {
    message?: unknown;
    logentry?: { message?: unknown; formatted?: unknown; params?: unknown };
    exception?: { values?: Array<{ value?: unknown; stacktrace?: unknown }> };
    threads?: { values?: Array<{ stacktrace?: unknown }> };
    breadcrumbs?: ReportBreadcrumb[];
    request?: Record<string, unknown>;
    contexts?: Record<string, unknown>;
    tags?: Record<string, unknown>;
    extra?: Record<string, unknown>;
  };
  delete target.user;
  delete target.server_name;
  if (typeof target.message === "string") target.message = scrubReportText(target.message, context);
  if (target.logentry) {
    for (const key of ["message", "formatted"] as const) {
      if (typeof target.logentry[key] === "string") target.logentry[key] = scrubReportText(target.logentry[key] as string, context);
    }
    delete target.logentry.params;
  }
  for (const value of target.exception?.values ?? []) {
    if (typeof value.value === "string") value.value = scrubReportText(value.value, context);
    scrubStacktraceHolder(value, context);
  }
  for (const thread of target.threads?.values ?? []) scrubStacktraceHolder(thread, context);
  if (Array.isArray(target.breadcrumbs)) {
    target.breadcrumbs = target.breadcrumbs
      .map((breadcrumb) => scrubReportBreadcrumb(breadcrumb, context))
      .filter((breadcrumb): breadcrumb is ReportBreadcrumb => breadcrumb !== null);
  }
  if (target.request) {
    const url = target.request.url;
    target.request = typeof url === "string" ? { url: scrubReportUrl(url, context) } : {};
  }
  if (target.contexts) {
    const { trace, ...rest } = target.contexts;
    const scrubbed = scrubDeep(rest, context) as Record<string, unknown>;
    const device = scrubbed.device;
    if (device && typeof device === "object") delete (device as Record<string, unknown>).name;
    target.contexts = trace === undefined ? scrubbed : { ...scrubbed, trace };
  }
  if (target.tags) target.tags = scrubDeep(target.tags, context) as Record<string, unknown>;
  if (target.extra) target.extra = scrubDeep(target.extra, context) as Record<string, unknown>;
  const images = (target.debug_meta as { images?: Array<Record<string, unknown>> } | undefined)?.images;
  // 記号の対応に要る debug_id・code_id は残し、ファイルの場所だけユーザー名を消す。
  for (const image of Array.isArray(images) ? images : []) {
    for (const key of ["code_file", "debug_file"]) {
      if (typeof image[key] === "string") image[key] = scrubReportText(image[key] as string, context, 500);
    }
  }
  if (typeof target.transaction === "string") target.transaction = scrubReportText(target.transaction, context, 300);
  return event;
}
