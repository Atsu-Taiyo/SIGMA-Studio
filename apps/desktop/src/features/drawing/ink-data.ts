/**
 * 筆跡のデータ (docs/sigma-doc-schema.md「筆跡のデータ (第 1 版)」)。
 *
 * 点と筆圧・傾き・方位・時刻を 1 つの文字列にまとめる。合流でも部分的に書き換わらず、欠けや改変は CRC で分かる。
 * React にもエディタにも依存しない (iPad・サーバーと同じバイト列を作る)。
 */

export interface InkPoint {
  x: number;
  y: number;
  /** 0〜1。 */
  pressure?: number;
  /** 紙面からの角度 (ラジアン、0〜π/2)。 */
  altitude?: number;
  /** x 軸の正から y 軸の正 (下) へ回る角度 (ラジアン)。 */
  azimuth?: number;
  /** ミリ秒。保存では最初の点からの経過になる。 */
  time?: number;
  /**
   * 軸まわりの回転 (Apple Pencil Pro の `UITouch.rollAngle`、ラジアン)。範囲と向きは Apple の資料に無いので、
   * 受け取った値をそのまま 1 周で丸めて持つ (方位と同じ)。回転を測れないペンでは無い。
   */
  roll?: number;
}

export type InkDataResult =
  | { ok: true; points: InkPoint[]; samples: boolean; roll: boolean }
  | { ok: false; reason: string };

const FORMAT = 1;
const FLAG_SAMPLES = 1;
/** 回転あり。サンプルあり (bit 0) のときだけ立てられる。 */
const FLAG_ROLL = 2;
const MAX_POINTS = 65_535;
const HALF_PI = Math.PI / 2;
const TWO_PI = Math.PI * 2;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** CRC-32 (zlib / ISO-HDLC)。 */
export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

const quantize = (value: number) => Math.floor(value * 10 + 0.5);
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
const byte = (value: number) => clamp(Math.floor(value + 0.5), 0, 255);

class Writer {
  private bytes: number[] = [];
  push(value: number) { this.bytes.push(value & 0xff); }
  varint(value: number) {
    if (!Number.isSafeInteger(value) || value < 0 || value > 0xffffffff) throw new RangeError("ink value out of range");
    let rest = value;
    while (rest >= 0x80) {
      this.bytes.push((rest % 0x80) | 0x80);
      rest = Math.floor(rest / 0x80);
    }
    this.bytes.push(rest);
  }
  signed(value: number) {
    if (!Number.isSafeInteger(value) || value < -0x80000000 || value > 0x7fffffff) throw new RangeError("ink coordinate out of range");
    this.varint(value >= 0 ? value * 2 : -value * 2 - 1);
  }
  finish(): Uint8Array {
    const body = Uint8Array.from(this.bytes);
    const out = new Uint8Array(body.length + 4);
    out.set(body);
    new DataView(out.buffer).setUint32(body.length, crc32(body), true);
    return out;
  }
}

class Reader {
  offset = 0;
  constructor(private readonly bytes: Uint8Array) {}
  get done() { return this.offset >= this.bytes.length; }
  byte(): number {
    if (this.offset >= this.bytes.length) throw new Error("ink data ended early");
    return this.bytes[this.offset++];
  }
  varint(): number {
    let value = 0, scale = 1;
    for (let i = 0; i < 5; i++) {
      const next = this.byte();
      value += (next & 0x7f) * scale;
      if (!(next & 0x80)) {
        if (value > 0xffffffff) throw new Error("ink varint too large");
        return value;
      }
      scale *= 0x80;
    }
    throw new Error("ink varint too long");
  }
  signed(): number {
    const value = this.varint();
    return value % 2 === 0 ? value / 2 : -(value + 1) / 2;
  }
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const value of bytes) binary += String.fromCharCode(value);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(text: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) return null;
  const binary = atob(text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (text.length % 4)) % 4));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function hasRoll(points: readonly InkPoint[]): boolean {
  return points.some((p) => p.roll !== undefined);
}

function hasSamples(points: readonly InkPoint[]): boolean {
  return hasRoll(points) || points.some((p) => p.pressure !== undefined || p.altitude !== undefined || p.azimuth !== undefined || p.time !== undefined);
}

/** 1 周を 1 バイトに丸める (方位と回転)。 */
function turnByte(angle: number | undefined): number {
  const turn = angle !== undefined && Number.isFinite(angle) ? ((angle % TWO_PI) + TWO_PI) % TWO_PI : 0;
  return Math.floor(turn / TWO_PI * 256 + 0.5) % 256;
}

/**
 * 点の並びを筆跡のデータにする。サンプルが 1 つでもあれば、すべての点にサンプルを書く。
 * 回転が 1 つでもあれば、すべての点に回転も書く (無い点は 0)。回転の無い線のバイト列は回転を足す前と同じ。
 */
export function encodeInkData(points: readonly InkPoint[]): string {
  if (points.length === 0 || points.length > MAX_POINTS) throw new RangeError("ink needs 1 to 65535 points");
  if (!points.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))) throw new RangeError("ink point is not finite");
  const samples = hasSamples(points);
  const roll = hasRoll(points);
  const writer = new Writer();
  writer.push(FORMAT);
  writer.push((samples ? FLAG_SAMPLES : 0) | (roll ? FLAG_ROLL : 0));
  writer.varint(points.length);
  let px = 0, py = 0;
  points.forEach((point, i) => {
    const qx = quantize(point.x), qy = quantize(point.y);
    writer.signed(i === 0 ? qx : qx - px);
    writer.signed(i === 0 ? qy : qy - py);
    px = qx;
    py = qy;
  });
  if (samples) {
    for (const point of points) {
      const pressure = point.pressure ?? 0.5, altitude = point.altitude ?? HALF_PI, azimuth = point.azimuth ?? 0;
      writer.push(byte(clamp(Number.isFinite(pressure) ? pressure : 0.5, 0, 1) * 255));
      writer.push(byte(clamp(Number.isFinite(altitude) ? altitude : HALF_PI, 0, HALF_PI) / HALF_PI * 255));
      writer.push(turnByte(azimuth));
    }
    const first = points.find((p) => p.time !== undefined && Number.isFinite(p.time))?.time ?? 0;
    let previous = 0;
    points.forEach((point, i) => {
      const t = point.time !== undefined && Number.isFinite(point.time) ? Math.floor(point.time - first + 0.5) : previous;
      const now = i === 0 ? Math.max(0, t) : Math.max(previous, t);
      writer.varint(now - previous);
      previous = now;
    });
    if (roll) for (const point of points) writer.push(turnByte(point.roll));
  }
  return toBase64Url(writer.finish());
}

/** 筆跡のデータを読む。形式・旗・長さ・CRC のどれかが合わなければ、点を 1 つも返さずに断る。 */
export function decodeInkData(data: string): InkDataResult {
  const bytes = typeof data === "string" ? fromBase64Url(data) : null;
  if (!bytes || bytes.length < 7) return { ok: false, reason: "ink data is too short" };
  const body = bytes.subarray(0, bytes.length - 4);
  const stored = new DataView(bytes.buffer, bytes.byteOffset + body.length, 4).getUint32(0, true);
  if (crc32(body) !== stored) return { ok: false, reason: "ink data does not match its CRC" };
  try {
    const reader = new Reader(body);
    if (reader.byte() !== FORMAT) return { ok: false, reason: "unknown ink data format" };
    const flags = reader.byte();
    if (flags & ~(FLAG_SAMPLES | FLAG_ROLL)) return { ok: false, reason: "unknown ink data flags" };
    if ((flags & FLAG_ROLL) && !(flags & FLAG_SAMPLES)) return { ok: false, reason: "ink roll needs samples" };
    const count = reader.varint();
    if (count < 1 || count > MAX_POINTS) return { ok: false, reason: "ink point count out of range" };
    const points: InkPoint[] = [];
    let qx = 0, qy = 0;
    for (let i = 0; i < count; i++) {
      qx = i === 0 ? reader.signed() : qx + reader.signed();
      qy = i === 0 ? reader.signed() : qy + reader.signed();
      points.push({ x: qx / 10, y: qy / 10 });
    }
    const samples = (flags & FLAG_SAMPLES) !== 0;
    if (samples) {
      for (const point of points) {
        point.pressure = reader.byte() / 255;
        point.altitude = reader.byte() / 255 * HALF_PI;
        point.azimuth = reader.byte() / 256 * TWO_PI;
      }
      let time = 0;
      for (const point of points) {
        time += reader.varint();
        point.time = time;
      }
    }
    const roll = (flags & FLAG_ROLL) !== 0;
    if (roll) for (const point of points) point.roll = reader.byte() / 256 * TWO_PI;
    if (!reader.done) return { ok: false, reason: "ink data has trailing bytes" };
    return { ok: true, points, samples, roll };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

/** 正しく読めることが分かっている筆跡のデータの点。読めなければ投げる (読み込みで検査済みのデータに使う)。 */
export function inkDataPoints(data: string): InkPoint[] {
  const decoded = decodeInkData(data);
  if (!decoded.ok) throw new Error(`INK_DATA_INVALID: ${decoded.reason}`);
  return decoded.points;
}
