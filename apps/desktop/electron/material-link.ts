import {
  checkMaterialUrl,
  MATERIAL_LINK_MAX_BYTES,
  materialFileName,
  parseMaterialOpenLink,
  type MaterialLinkFailure,
  type MaterialUrlRefusal,
} from "@/lib/material-link";
import { recoverSigmaDocument } from "@/lib/sigma-doc-schema";
import type { DesktopExternalDocument } from "../src/types/desktop";

export type MaterialDownload =
  | { ok: true; data: string; url: string; fileName: string }
  | { ok: false; reason: MaterialLinkFailure; host?: string };

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
/** 同じリンクがこの間に続けて届いたら、2つ目以降は捨てる (二度押し、ページが自分でリンクへ移り続ける不具合)。 */
const REPEAT_WINDOW_MS = 2_000;
const MAX_REDIRECTS = 3;
const TIMEOUT_MS = 30_000;

async function readLimited(body: ReadableStream<Uint8Array>, maxBytes: number): Promise<Uint8Array | null> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) return null;
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}

/** 中身が SigmaDoc として読めるか。Content-Type は配信元の設定で変わるので見ない (docs 参照)。 */
function readMaterial(bytes: Uint8Array): string | null {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return recoverSigmaDocument(JSON.parse(text)).ok ? text : null;
  } catch {
    return null;
  }
}

/**
 * 信頼する配り元から教材を1つ取る。リダイレクトは自分で追い、行き先ごとに同じ判定
 * (https・信頼する配り元・`.sigma`) を当てる。Cookie や認証情報は送らない。
 */
export async function downloadMaterial(start: URL, options: {
  trustedOrigins: readonly string[];
  fetchImpl?: typeof fetch;
  maxBytes?: number;
  timeoutMs?: number;
  userAgent?: string;
}): Promise<MaterialDownload> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const maxBytes = options.maxBytes ?? MATERIAL_LINK_MAX_BYTES;
  const signal = AbortSignal.timeout(options.timeoutMs ?? TIMEOUT_MS);
  let url = start;
  for (let hop = 0; ; hop += 1) {
    let response: Response;
    try {
      response = await fetchImpl(url.href, {
        redirect: "manual",
        credentials: "omit",
        signal,
        headers: {
          Accept: "application/x-sigma-studio, application/json;q=0.9, */*;q=0.1",
          ...(options.userAgent ? { "User-Agent": options.userAgent } : {}),
        },
      });
    } catch {
      return { ok: false, reason: "network", host: url.host };
    }
    if (REDIRECT_STATUSES.has(response.status)) {
      await response.body?.cancel().catch(() => {});
      const location = response.headers.get("location");
      let next: URL | null = null;
      try { next = location ? new URL(location, url) : null; } catch { next = null; }
      const check = next ? checkMaterialUrl(next.href, options.trustedOrigins) : null;
      if (!check?.ok || hop >= MAX_REDIRECTS) return { ok: false, reason: "redirect", host: url.host };
      url = check.url;
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      return { ok: false, reason: response.status === 404 || response.status === 410 ? "notFound" : "http", host: url.host };
    }
    const declared = Number(response.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body?.cancel().catch(() => {});
      return { ok: false, reason: "tooLarge", host: url.host };
    }
    let bytes: Uint8Array | null;
    try {
      bytes = response.body ? await readLimited(response.body, maxBytes) : new Uint8Array();
    } catch {
      return { ok: false, reason: "network", host: url.host };
    }
    if (!bytes) return { ok: false, reason: "tooLarge", host: url.host };
    const data = readMaterial(bytes);
    if (data === null) return { ok: false, reason: "format", host: url.host };
    return { ok: true, data, url: url.href, fileName: materialFileName(url) };
  }
}

type ReceivedMaterial = Omit<DesktopExternalDocument, "id">;

function refusalHost(value: string, reason: MaterialUrlRefusal): string {
  if (reason === "invalid") return "";
  try { return new URL(value).host; } catch { return ""; }
}

/**
 * `sigma-studio://open?url=…` を受け取り、取り終えた教材 (または断った理由) を渡す。
 * 同じリンクを取っている間と、受け取ってから少しの間に届いた同じリンクは捨てる。開くたびに写しが1つ増えるので、
 * 二度押しや、アプリ内ブラウザのページがリンクへ移り続けることで写しが積み上がらないようにする。
 */
export class MaterialLinkReceiver {
  private readonly inFlight = new Set<string>();
  private readonly received = new Map<string, number>();

  constructor(private readonly options: {
    trustedOrigins: readonly string[];
    deliver(material: ReceivedMaterial): void;
    download?: (url: URL) => Promise<MaterialDownload>;
    now?: () => number;
  }) {}

  /** 教材を開くリンクなら true (断ったときも)。ほかのリンクは false で、呼び出し側が扱う。 */
  receive(value: string): boolean {
    const requested = parseMaterialOpenLink(value);
    if (requested === null) return false;
    const check = checkMaterialUrl(requested, this.options.trustedOrigins);
    if (!check.ok) {
      this.options.deliver({
        filePath: "material.sigma",
        error: check.reason,
        source: { url: requested.slice(0, 2048), host: refusalHost(requested, check.reason) },
      });
      return true;
    }
    const key = check.url.href;
    const now = (this.options.now ?? Date.now)();
    for (const [url, at] of this.received) if (now - at >= REPEAT_WINDOW_MS) this.received.delete(url);
    if (this.inFlight.has(key) || this.received.has(key)) return true;
    this.inFlight.add(key);
    this.received.set(key, now);
    const download = this.options.download
      ?? ((url: URL) => downloadMaterial(url, { trustedOrigins: this.options.trustedOrigins }));
    void download(check.url).catch((): MaterialDownload => ({ ok: false, reason: "network" })).then((result) => {
      const source = { url: key, host: check.url.host };
      this.options.deliver(result.ok
        ? { filePath: result.fileName, data: result.data, source: { ...source, url: result.url } }
        : { filePath: materialFileName(check.url), error: result.reason, source: { ...source, host: result.host || source.host } });
    }).finally(() => this.inFlight.delete(key));
    return true;
  }
}
