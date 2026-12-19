import type { ImageExif } from "../../lib/doc/schema";

/**
 * A few EXIF fields from JPEG, PNG and WebP images (read in the browser before upload), and the
 * removal of a JPEG's GPS data so the uploaded original doesn't say where it was taken. The GPS
 * IFD is unlinked from IFD0 and zeroed in place: segment lengths stay, pixels are untouched.
 */

interface Tiff {
  /** Offset of the TIFF header in the file */
  start: number;
  /** End of the segment / chunk that holds it */
  end: number;
}

const be16 = (b: Uint8Array, o: number) => (b[o] << 8) | b[o + 1];
const be32 = (b: Uint8Array, o: number) => b[o] * 0x1000000 + ((b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]);
const le32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 0x1000000;
const isExifHeader = (b: Uint8Array, o: number) =>
  b[o] === 0x45 && b[o + 1] === 0x78 && b[o + 2] === 0x69 && b[o + 3] === 0x66 && b[o + 4] === 0 && b[o + 5] === 0;

const isJpeg = (b: Uint8Array) => b.length > 4 && b[0] === 0xff && b[1] === 0xd8;

function jpegTiff(b: Uint8Array): Tiff | null {
  if (!isJpeg(b)) return null;
  let p = 2;
  while (p + 4 <= b.length) {
    if (b[p] !== 0xff) return null;
    let marker = b[p + 1];
    while (marker === 0xff && p + 2 < b.length) { p++; marker = b[p + 1]; }
    if (marker === 0xd9 || marker === 0xda) return null;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { p += 2; continue; }
    const len = be16(b, p + 2);
    if (len < 2 || p + 2 + len > b.length) return null;
    if (marker === 0xe1 && len >= 8 && isExifHeader(b, p + 4)) return { start: p + 10, end: p + 2 + len };
    p += 2 + len;
  }
  return null;
}

function pngTiff(b: Uint8Array): Tiff | null {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (b.length < 8 || sig.some((x, i) => b[i] !== x)) return null;
  let p = 8;
  while (p + 12 <= b.length) {
    const len = be32(b, p);
    const type = String.fromCharCode(b[p + 4], b[p + 5], b[p + 6], b[p + 7]);
    const data = p + 8;
    if (data + len > b.length) return null;
    if (type === "eXIf") return isExifHeader(b, data) ? { start: data + 6, end: data + len } : { start: data, end: data + len };
    if (type === "IDAT" || type === "IEND") return null;
    p = data + len + 4;
  }
  return null;
}

function webpTiff(b: Uint8Array): Tiff | null {
  const tag = (o: number) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
  if (b.length < 12 || tag(0) !== "RIFF" || tag(8) !== "WEBP") return null;
  let p = 12;
  while (p + 8 <= b.length) {
    const len = le32(b, p + 4);
    const data = p + 8;
    if (data + len > b.length) return null;
    if (tag(p) === "EXIF") return isExifHeader(b, data) ? { start: data + 6, end: data + len } : { start: data, end: data + len };
    p = data + len + (len & 1);
  }
  return null;
}

const TYPE_SIZE: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 };

/** Reads a TIFF structure inside `b` between `t.start` and `t.end`, bounds-checked. */
class TiffReader {
  readonly le: boolean;
  readonly b: Uint8Array;
  readonly t: Tiff;
  constructor(b: Uint8Array, t: Tiff) {
    this.b = b;
    this.t = t;
    const order = String.fromCharCode(b[t.start], b[t.start + 1]);
    if (order !== "II" && order !== "MM") throw new Error("not tiff");
    this.le = order === "II";
    if (this.u16(2) !== 42) throw new Error("not tiff");
  }
  /** Offset relative to the TIFF header is inside the segment for n bytes. */
  ok(off: number, n: number) {
    return off >= 0 && n >= 0 && this.t.start + off + n <= this.t.end;
  }
  u16(off: number) {
    const o = this.t.start + off;
    if (!this.ok(off, 2)) throw new Error("bounds");
    return this.le ? this.b[o] | (this.b[o + 1] << 8) : (this.b[o] << 8) | this.b[o + 1];
  }
  u32(off: number) {
    const o = this.t.start + off;
    if (!this.ok(off, 4)) throw new Error("bounds");
    return this.le ? le32(this.b, o) : be32(this.b, o);
  }
  i32(off: number) {
    const v = this.u32(off);
    return v >= 0x80000000 ? v - 0x100000000 : v;
  }
  ifd0() {
    return this.u32(4);
  }
  /** Entries of the IFD at `off`: tag, type, count, and where the value is. */
  entries(off: number): { tag: number; type: number; count: number; at: number; size: number; entry: number }[] {
    const n = this.u16(off);
    if (!this.ok(off + 2, n * 12 + 4)) throw new Error("bounds");
    const out = [];
    for (let i = 0; i < n; i++) {
      const e = off + 2 + i * 12;
      const type = this.u16(e + 2);
      const count = this.u32(e + 4);
      const size = (TYPE_SIZE[type] ?? 1) * count;
      out.push({ tag: this.u16(e), type, count, size, at: size <= 4 ? e + 8 : this.u32(e + 8), entry: e });
    }
    return out;
  }
  ascii(at: number, count: number): string | undefined {
    if (!this.ok(at, count)) return undefined;
    const raw = this.b.subarray(this.t.start + at, this.t.start + at + count);
    let s: string;
    try {
      s = new TextDecoder("utf-8", { fatal: true }).decode(raw);
    } catch {
      s = new TextDecoder("latin1").decode(raw);
    }
    const nul = s.indexOf("\u0000");
    s = (nul >= 0 ? s.slice(0, nul) : s).trim();
    return s ? s.slice(0, 100) : undefined;
  }
  number(e: { type: number; count: number; at: number }): number | undefined {
    if (e.count < 1) return undefined;
    let v: number;
    switch (e.type) {
      case 3: v = this.u16(e.at); break;
      case 4: v = this.u32(e.at); break;
      case 9: v = this.i32(e.at); break;
      case 5: { const d = this.u32(e.at + 4); v = d ? this.u32(e.at) / d : NaN; break; }
      case 10: { const d = this.i32(e.at + 4); v = d ? this.i32(e.at) / d : NaN; break; }
      case 1: v = this.b[this.t.start + e.at]; break;
      default: return undefined;
    }
    return Number.isFinite(v) ? v : undefined;
  }
}

const tiffOf = (b: Uint8Array) => jpegTiff(b) ?? pngTiff(b) ?? webpTiff(b);

/** "2024:05:01 12:34:56" → "2024-05-01T12:34:56" */
function exifDate(s: string | undefined): string | undefined {
  const m = s && /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(s);
  if (!m || m[1] === "0000") return undefined;
  return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}`;
}

/** Camera, lens, exposure and date taken; never the location. */
export function readExif(bytes: Uint8Array): ImageExif | undefined {
  try {
    const t = tiffOf(bytes);
    if (!t) return undefined;
    const r = new TiffReader(bytes, t);
    const out: ImageExif = {};
    let exifIfd: number | undefined;
    let dateTime: string | undefined;
    for (const e of r.entries(r.ifd0())) {
      if (e.tag === 0x010f && e.type === 2) out.make = r.ascii(e.at, e.count);
      else if (e.tag === 0x0110 && e.type === 2) out.model = r.ascii(e.at, e.count);
      else if (e.tag === 0x0132 && e.type === 2) dateTime = r.ascii(e.at, e.count);
      else if (e.tag === 0x8769) exifIfd = r.number(e);
    }
    let lensMake: string | undefined;
    if (exifIfd !== undefined) {
      for (const e of r.entries(exifIfd)) {
        switch (e.tag) {
          case 0x829a: out.exposureTime = r.number(e); break;
          case 0x829d: out.fNumber = r.number(e); break;
          case 0x8827: out.iso = r.number(e); break;
          case 0x9003: if (e.type === 2) out.takenAt = exifDate(r.ascii(e.at, e.count)); break;
          case 0x920a: out.focalLength = r.number(e); break;
          case 0xa434: if (e.type === 2) out.lens = r.ascii(e.at, e.count); break;
          case 0xa433: if (e.type === 2) lensMake = r.ascii(e.at, e.count); break;
        }
      }
    }
    if (!out.lens && lensMake) out.lens = lensMake;
    out.takenAt ??= exifDate(dateTime);
    if (out.fNumber !== undefined) out.fNumber = Math.round(out.fNumber * 100) / 100;
    if (out.focalLength !== undefined) out.focalLength = Math.round(out.focalLength * 100) / 100;
    for (const k of Object.keys(out) as (keyof ImageExif)[]) {
      const v = out[k];
      if (v === undefined || (typeof v === "number" && (!Number.isFinite(v) || v <= 0))) delete out[k];
    }
    return Object.keys(out).length ? out : undefined;
  } catch {
    return undefined;
  }
}

/** A copy of a JPEG without its GPS IFD; the input itself when it has none (or isn't a JPEG). */
export function stripJpegGps(bytes: Uint8Array): Uint8Array {
  try {
    const t = jpegTiff(bytes);
    if (!t) return bytes;
    const r0 = new TiffReader(bytes, t);
    const ifd0 = r0.ifd0();
    const entries = r0.entries(ifd0);
    const k = entries.findIndex((e) => e.tag === 0x8825);
    if (k < 0) return bytes;
    const gps = r0.number(entries[k]);
    const out = new Uint8Array(bytes);
    const r = new TiffReader(out, t);
    const zero = (off: number, n: number) => { if (r.ok(off, n)) out.fill(0, t.start + off, t.start + off + n); };

    // The GPS IFD and the values it points to.
    if (gps !== undefined && r.ok(gps, 2)) {
      try {
        const list = r.entries(gps);
        for (const e of list) if (e.size > 4) zero(e.at, e.size);
        zero(gps, 2 + list.length * 12 + 4);
      } catch {
        zero(gps, 2);
      }
    }

    // Unlink it from IFD0: shift the following entries (and the next-IFD offset) up by one.
    const n = entries.length;
    const base = t.start + ifd0 + 2;
    out.copyWithin(base + k * 12, base + (k + 1) * 12, base + n * 12 + 4);
    out.fill(0, base + (n - 1) * 12 + 4, base + n * 12 + 4);
    const count = n - 1;
    if (r.le) { out[t.start + ifd0] = count & 0xff; out[t.start + ifd0 + 1] = count >> 8; }
    else { out[t.start + ifd0] = count >> 8; out[t.start + ifd0 + 1] = count & 0xff; }
    return out;
  } catch {
    return bytes;
  }
}

/** An image ready to upload: its EXIF fields, and (JPEG) the file without GPS data. */
export async function prepareImage(file: File): Promise<{ file: File; exif?: ImageExif }> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const exif = readExif(bytes);
  const stripped = isJpeg(bytes) ? stripJpegGps(bytes) : bytes;
  const out = stripped === bytes
    ? file
    : new File([stripped as Uint8Array<ArrayBuffer>], file.name, { type: file.type, lastModified: file.lastModified });
  return exif ? { file: out, exif } : { file: out };
}
