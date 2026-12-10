/**
 * 公開サイトの「SIGMA Studio で開く」リンク: `sigma-studio://open?url=<https の .sigma の URL>`。
 *
 * リンクは教材の置き場所 (URL) だけを運ぶ。取りに行くかどうかはここで決め、信頼する配り元の
 * https の `.sigma` だけを通す。取得・大きさ・形の検査は Electron main (`electron/material-link.ts`) が持つ。
 * 説明とサイトの側に要ることは `docs/open-in-sigma-studio.md`。
 */

export const MATERIAL_LINK_SCHEME = "sigma-studio";
export const MATERIAL_LINK_HOST = "open";

/**
 * そのまま開いてよい配り元。https のオリジンで書き、ほかの配り元は断る (理由は docs)。
 * 公開サイト (SIGMA — The Open Math Archive) の置き場所だけ。chocoschools.com の本体やほかのサブドメインは含めない。
 */
export const TRUSTED_MATERIAL_ORIGINS: readonly string[] = ["https://sigma.chocoschools.com"];

/** 共有教材の上限 (`MAX_DOCUMENT_BYTES`) と同じ。これより大きい教材は共有もできない。 */
export const MATERIAL_LINK_MAX_BYTES = 16 * 1024 * 1024;

const MAX_LINK_LENGTH = 4096;
const MAX_MATERIAL_URL_LENGTH = 2048;
const MATERIAL_PATH = /\.sigma$/i;

export type MaterialUrlRefusal =
  /** URL として読めない、利用者名・パスワードが付いている。 */
  | "invalid"
  /** https ではない (file:・http:・javascript: など)。 */
  | "scheme"
  /** 信頼する配り元ではない。 */
  | "origin"
  /** `.sigma` のファイルを指していない。 */
  | "path";

/**
 * リンクで開けなかった理由。画面は `materialLink.failure.<理由>` で説明する。
 * `MaterialUrlRefusal` のほかに、redirect (リダイレクト先が判定を通らない・多すぎる)、network (つながらない・
 * 途中で切れた・時間切れ)、notFound (404 / 410)、http (そのほかの HTTP の失敗)、tooLarge (`MATERIAL_LINK_MAX_BYTES` を超える)、
 * format (UTF-8 の SigmaDoc として読めない)。
 */
export const MATERIAL_LINK_FAILURES = [
  "invalid", "scheme", "origin", "path", "redirect", "network", "notFound", "http", "tooLarge", "format",
] as const;
export type MaterialLinkFailure = typeof MATERIAL_LINK_FAILURES[number];

export function isMaterialLinkFailure(value: string): value is MaterialLinkFailure {
  return (MATERIAL_LINK_FAILURES as readonly string[]).includes(value);
}

export type MaterialUrlCheck =
  | { ok: true; url: URL }
  | { ok: false; reason: MaterialUrlRefusal; origin?: string };

export function createMaterialOpenLink(materialUrl: string): string {
  const link = new URL(`${MATERIAL_LINK_SCHEME}://${MATERIAL_LINK_HOST}`);
  link.searchParams.set("url", materialUrl);
  return link.href;
}

/**
 * 教材を開くリンクを読んだ結果。`ok: false` は `sigma-studio://open` の形なのに中身が正しくないもの
 * (`url` が無い・空・2つある、ポートやパスが付いている、長すぎる)。理由を見せて断る。
 */
export type MaterialOpenLink = { ok: true; url: string } | { ok: false; reason: "invalid" };

/** `sigma-studio://open` で始まるか。URL として読めない・長すぎるリンクも、この形なら教材のリンクとして断る。 */
const OPEN_LINK_PREFIX = new RegExp(`^\\s*${MATERIAL_LINK_SCHEME}://(?:[^/?#@]*@)?${MATERIAL_LINK_HOST}(?:[:/?#]|\\s*$)`, "i");

/**
 * 教材を開くリンク (`sigma-studio://open`) か。違うリンクは null で、呼び出し側が扱う (共有リンクなど)。
 * この形なら、中の `url` をそのまま返すか (まだ信頼の判定はしない)、形の誤りとして `ok: false` を返す。
 * 知らないパラメータは無視する (後から足しても古いアプリが断らないように)。`url` が2つあれば断る。
 */
export function parseMaterialOpenLink(value: string): MaterialOpenLink | null {
  if (typeof value !== "string") return null;
  const invalid = { ok: false, reason: "invalid" } as const;
  if (value.length > MAX_LINK_LENGTH) return OPEN_LINK_PREFIX.test(value.slice(0, 256)) ? invalid : null;
  let link: URL;
  try { link = new URL(value.trim()); } catch { return OPEN_LINK_PREFIX.test(value) ? invalid : null; }
  if (link.protocol !== `${MATERIAL_LINK_SCHEME}:` || link.hostname !== MATERIAL_LINK_HOST) return null;
  if (link.username || link.password || link.port || link.hash || !["", "/"].includes(link.pathname)) return invalid;
  const urls = link.searchParams.getAll("url");
  return urls.length === 1 && urls[0] ? { ok: true, url: urls[0] } : invalid;
}

function isLoopbackHttp(url: URL): boolean {
  return url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
}

/**
 * 教材の URL を取りに行ってよいか。リダイレクト先にも同じ判定を当てる。
 * http は、テスト用に信頼する配り元へ明示した自分の端末 (loopback) だけを通す。本番の一覧は https だけ。
 */
export function checkMaterialUrl(value: string, trustedOrigins: readonly string[]): MaterialUrlCheck {
  if (value.length > MAX_MATERIAL_URL_LENGTH) return { ok: false, reason: "invalid" };
  let url: URL;
  try { url = new URL(value); } catch { return { ok: false, reason: "invalid" }; }
  if (url.protocol !== "https:" && !(isLoopbackHttp(url) && trustedOrigins.includes(url.origin))) {
    return { ok: false, reason: "scheme" };
  }
  if (url.username || url.password) return { ok: false, reason: "invalid" };
  if (!trustedOrigins.includes(url.origin)) return { ok: false, reason: "origin", origin: url.origin };
  if (!MATERIAL_PATH.test(url.pathname)) return { ok: false, reason: "path", origin: url.origin };
  url.hash = "";
  return { ok: true, url };
}

/** URL の最後の部分 (`.sigma` 付き)。読めなければ `material.sigma`。 */
export function materialFileName(url: URL): string {
  const segment = url.pathname.split("/").pop() ?? "";
  let name: string;
  try { name = decodeURIComponent(segment); } catch { name = segment; }
  name = name.replace(/[\u0000-\u001f\u007f/\\]/g, "").trim();
  return MATERIAL_PATH.test(name) && name.length > ".sigma".length ? name : "material.sigma";
}

/**
 * 開発用のビルドとテストだけが足せる配り元。`,` で区切ったオリジン (https か loopback の http)。
 * 配布版 (`packaged`) では読まない。
 */
export function materialLinkOrigins(options: { packaged: boolean; extra?: string | undefined }): string[] {
  const origins = [...TRUSTED_MATERIAL_ORIGINS];
  if (options.packaged || !options.extra) return origins;
  for (const entry of options.extra.split(",")) {
    try {
      const url = new URL(entry.trim());
      if ((url.protocol === "https:" || isLoopbackHttp(url)) && url.origin === entry.trim().replace(/\/$/, "")
        && !origins.includes(url.origin)) origins.push(url.origin);
    } catch { /* 読めない項目は足さない。 */ }
  }
  return origins;
}
