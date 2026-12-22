import { createCurrentLocaleTranslator } from "@/lib/i18n";
// Goodnotes record layout and TPL field map based on Coobyk/oblyx 5aa93ef
// (MIT, see OBLYX-LICENSE.txt). The Apple bv4 container is not an LZ4 frame.
import type { OverlayPoint } from "@/features/document";

const t=createCurrentLocaleTranslator("editor");

const utf8 = new TextDecoder();
function invalid(): never { throw new Error(t("notebook.invalidData")); }

class Reader {
  cursor = 0;
  view: DataView;
  constructor(readonly data: Uint8Array) {
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  }
  get remaining() { return this.data.length - this.cursor; }
  take(n: number) {
    if (n < 0 || n > this.remaining) invalid();
    const offset = this.cursor;
    this.cursor += n;
    return this.data.subarray(offset, this.cursor);
  }
  u8() { return this.view.getUint8(this.cursor++); }
  u16() { this.cursor += 2; return this.view.getUint16(this.cursor-2,true); }
  u32() { this.cursor += 4; return this.view.getUint32(this.cursor-4,true); }
  float() { this.cursor += 4; return this.view.getFloat32(this.cursor-4,true); }
  varint() {
    let value = 0;
    for(let i=0;i<10;i++) {
      const b = this.u8();
      value += (b & 127) * 128 ** i;
      if (b < 128) return value;
    }
    return invalid();
  }
}

const bits = new DataView(new ArrayBuffer(4));
export class Message {
  fields = new Map<number,(number|Uint8Array)[]>();
  constructor(raw: Uint8Array) {
    const r = new Reader(raw);
    let count = 0;
    while(r.remaining) {
      if (++count > 100_000) invalid();
      const key = r.varint(), wire = key % 8, field = Math.floor(key/8);
      if (!field || field > 0x1fffffff) invalid();
      const data = wire===0 ? r.varint() : wire===1 ? r.take(8) : wire===2 ? r.take(r.varint()) :
        wire===5 ? r.u32() : invalid();
      const list = this.fields.get(field) ?? [];
      list.push(data);
      this.fields.set(field,list);
    }
  }
  blob(id: number) {
    const value = this.fields.get(id)?.[0];
    return value instanceof Uint8Array ? value : undefined;
  }
  all(id: number) { return (this.fields.get(id) ?? []).filter((v): v is Uint8Array => v instanceof Uint8Array); }
  string(id: number) { return utf8.decode(this.blob(id)); }
  num(id: number) {
    const value = this.fields.get(id)?.[0];
    return typeof value === "number" ? value : undefined;
  }
  child(id: number) {
    const value = this.blob(id);
    return value && new Message(value);
  }
  float(id: number, fallback = 0) {
    const int = this.num(id);
    if (int === undefined) return fallback;
    bits.setUint32(0,int);
    const value = bits.getFloat32(0);
    return Number.isFinite(value) ? value : fallback;
  }
}
export function* records(data: Uint8Array) {
  const r = new Reader(data);
  let count = 0;
  while(r.remaining) {
    if (++count > 500_000) invalid();
    yield new Message(r.take(r.varint()));
  }
}

function length(r: Reader, n: number) {
  if (n < 15) return n;
  let b: number;
  do { b = r.u8(); n += b; } while (b === 255);
  return n;
}
export function unpack(data: Uint8Array) {
  const r = new Reader(data);
  const blocks: { raw: boolean; size: number; data: Uint8Array }[] = [];
  let total = 0;
  for (;;) {
    const marker = utf8.decode(r.take(4));
    if (marker === "bv4$") break;
    if (marker !== "bv41" && marker !== "bv4-") invalid();
    const raw = marker === "bv4-", size = r.u32();
    total += size;
    if (total > 8_388_608 || blocks.length >= 512) invalid();
    blocks.push({raw,size,data:r.take(raw ? size : r.u32())});
  }
  if (r.remaining) invalid();
  const out = new Uint8Array(total);
  let cursor = 0;
  for (const block of blocks) {
    if (block.raw) { out.set(block.data, cursor); cursor += block.size; continue; }
    const bytes = new Reader(block.data);
    const end = cursor + block.size;
    while(bytes.remaining) {
      const token = bytes.u8(), literals = length(bytes, token >> 4);
      if (cursor + literals > end) invalid();
      out.set(bytes.take(literals), cursor);
      cursor += literals;
      if (!bytes.remaining) break;
      const offset = bytes.u16(), n = 4 + length(bytes, token & 15);
      if (!offset || offset>cursor || cursor+n>end) invalid();
      for(let i=0;i<n;i++,cursor++) out[cursor] = out[cursor-offset];
    }
    if (cursor !== end) invalid();
  }
  return out;
}

export function strokeGeometry(blob: Uint8Array) {
  const data = unpack(blob);
  const r = new Reader(data);
  if (utf8.decode(r.take(3))!=="tpl") invalid();
  r.u8();
  if (r.u32() !== data.length) invalid();
  const stop = data.indexOf(0,r.cursor);
  const format = utf8.decode(r.take(stop-r.cursor));
  r.u8();
  r.u16();
  const points: OverlayPoint[] = [];
  const point = () => ({ x:r.float(), y:r.float() });
  const count = () => { const n = r.u32(); if (n>250_000) invalid(); return n; };
  let width: number;
  if (/^vu?A\(v\)A\(u\)A\(u\)/.test(format)) {
    if (format.startsWith("vu")) r.float();
    r.take(count()*2);
    r.take(count()*4);
    const values = count();
    let total = 0;
    for(let i=0;i+2<values;i+=3) {
      points.push(point());
      total += r.float()*2;
    }
    width = total / points.length;
  } else {
    const fountain = format.startsWith("vuA(v)A(S(uuuuu))A(S(uuuuuuuuuuu))");
    if (!fountain && !format.startsWith("vuA(v)A(S(uu))A(S(uuuu))")) invalid();
    width = r.float();
    r.take(count()*2);
    const starts = count();
    if (!starts) invalid();
    points.push(point());
    r.take(starts*(fountain?20:8)-8);
    const segments = count();
    for(let i=0;i<segments;i++) {
      if (fountain) r.take(4);
      const control = point();
      if (fountain) r.take(12);
      const end = point();
      if (fountain) r.take(12);
      const last = points[points.length-1];
      const mid = { x:(last.x+end.x)/2, y:(last.y+end.y)/2 };
      if (Math.hypot(mid.x-control.x,mid.y-control.y) > .5) {
        points.push({x:(mid.x+control.x)/2,y:(mid.y+control.y)/2});
      }
      points.push(end);
    }
  }
  if (!points.length || points.some(p => !(Math.abs(p.x)<1e6 && Math.abs(p.y)<1e6))) invalid();
  if (points.length===1) points.push({...points[0],x:points[0].x+.1});
  return { width:width>0 && width<512 ? width : 1.5,points };
}
