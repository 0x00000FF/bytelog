import { MAX_ARCHIVE_ENTRIES, type ArchiveListing } from "../../lib/doc/schema";

/**
 * Archive listings, read in the browser when a file is attached (never decompressed on the server).
 *   zip     only the end of central directory and the central directory are read (Blob.slice)
 *   tar     header blocks are read one by one, file data is skipped (Blob.slice)
 *   tar.gz  streamed through DecompressionStream, at most MAX_GZ_BYTES decompressed, so a bomb
 *           stops early (the listing is then truncated)
 */

export const MAX_GZ_BYTES = 256 * 1024 * 1024;
const MAX_CD_BYTES = 64 * 1024 * 1024;
const MAX_WALK = 200_000;
const MAX_META_BYTES = 1024 * 1024;

type Format = ArchiveListing["format"];
type Entry = ArchiveListing["entries"][number];

export function archiveFormatOf(name: string, type: string): Format | null {
  const n = name.toLowerCase();
  if (n.endsWith(".tar.gz") || n.endsWith(".tgz")) return "tar.gz";
  if (n.endsWith(".tar")) return "tar";
  if (n.endsWith(".zip")) return "zip";
  const t = type.toLowerCase();
  if (t === "application/zip" || t === "application/x-zip-compressed") return "zip";
  if (t === "application/x-tar") return "tar";
  if ((t === "application/gzip" || t === "application/x-gzip") && /\.tar(\.|$)/.test(n)) return "tar.gz";
  return null;
}

/** Collects entries up to the cap; totals count everything seen. */
class Collector {
  entries: Entry[] = [];
  truncated = false;
  totalEntries = 0;
  totalSize = 0;
  private max: number;
  constructor(max: number) {
    this.max = max;
  }
  add(rawPath: string, size: number, dir: boolean) {
    let path = rawPath.replace(/\\/g, "/");
    while (path.startsWith("./")) path = path.slice(2);
    path = path.replace(/^\/+/, "");
    if (path.endsWith("/")) { dir = true; path = path.replace(/\/+$/, ""); }
    if (!path || path === ".") return;
    if (!Number.isFinite(size) || size < 0) size = 0;
    this.totalEntries++;
    if (!dir) this.totalSize += size;
    if (this.entries.length < this.max) this.entries.push(dir ? { path, size: 0, dir: true } : { path, size });
    else this.truncated = true;
  }
  result(format: Format): ArchiveListing {
    return {
      format,
      entries: this.entries,
      ...(this.truncated ? { truncated: true as const } : {}),
      totalEntries: this.totalEntries,
      totalSize: this.totalSize,
    };
  }
}

export interface ReadOptions {
  /** Decompressed byte cap for tar.gz (tests lower it). */
  maxGzBytes?: number;
  maxEntries?: number;
}

/** The archive's listing, or null when the bytes are not that format (or unreadable). */
export async function readArchive(file: Blob, format: Format, options: ReadOptions = {}): Promise<ArchiveListing | null> {
  const max = options.maxEntries ?? MAX_ARCHIVE_ENTRIES;
  try {
    if (format === "zip") return await readZip(file, max);
    if (format === "tar") return await readTar(blobSource(file), new Collector(max), "tar");
    if (format === "tar.gz") {
      if (typeof DecompressionStream === "undefined") return null;
      const head = new Uint8Array(await file.slice(0, 2).arrayBuffer());
      if (head[0] !== 0x1f || head[1] !== 0x8b) return null;
      const source = streamSource(file.stream().pipeThrough(new DecompressionStream("gzip")), options.maxGzBytes ?? MAX_GZ_BYTES);
      try {
        return await readTar(source, new Collector(max), "tar.gz");
      } finally {
        source.close();
      }
    }
  } catch {
    return null;
  }
  return null;
}

// ---- zip -----------------------------------------------------------------------------------------

const bytesOf = async (file: Blob, start: number, end: number) => new Uint8Array(await file.slice(start, end).arrayBuffer());
const u16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 0x1000000;
const u64 = (b: Uint8Array, o: number) => u32(b, o) + u32(b, o + 4) * 0x100000000;

function decodeName(raw: Uint8Array, utf8: boolean): string {
  if (utf8) return new TextDecoder("utf-8").decode(raw);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(raw);
  } catch { /* not UTF-8 */ }
  try {
    return new TextDecoder("euc-kr", { fatal: true }).decode(raw);
  } catch { /* not that either */ }
  return new TextDecoder("latin1").decode(raw);
}

async function readZip(file: Blob, max: number): Promise<ArchiveListing | null> {
  const size = file.size;
  if (size < 22) return null;
  const tailStart = Math.max(0, size - (22 + 0xffff + 20));
  const tail = await bytesOf(file, tailStart, size);
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail[i] === 0x50 && tail[i + 1] === 0x4b && tail[i + 2] === 0x05 && tail[i + 3] === 0x06) { eocd = i; break; }
  }
  if (eocd < 0) return null;
  let total = u16(tail, eocd + 10);
  let cdSize = u32(tail, eocd + 12);
  let cdOffset = u32(tail, eocd + 16);
  if (total === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    const loc = eocd - 20;
    if (loc >= 0 && u32(tail, loc) === 0x07064b50) {
      const recOffset = u64(tail, loc + 8);
      const rec = await bytesOf(file, recOffset, recOffset + 56);
      if (rec.length === 56 && u32(rec, 0) === 0x06064b50) {
        total = u64(rec, 32);
        cdSize = u64(rec, 40);
        cdOffset = u64(rec, 48);
      }
    }
  }
  if (cdOffset + cdSize > size) return null;
  const c = new Collector(max);
  const cd = await bytesOf(file, cdOffset, cdOffset + Math.min(cdSize, MAX_CD_BYTES));
  let p = 0;
  let read = 0;
  while (p + 46 <= cd.length && read < MAX_WALK) {
    if (u32(cd, p) !== 0x02014b50) break;
    const flags = u16(cd, p + 8);
    let uncompressed = u32(cd, p + 24);
    const compressed = u32(cd, p + 20);
    const nameLen = u16(cd, p + 28);
    const extraLen = u16(cd, p + 30);
    const commentLen = u16(cd, p + 32);
    const end = p + 46 + nameLen + extraLen + commentLen;
    if (end > cd.length) break;
    const rawName = cd.subarray(p + 46, p + 46 + nameLen);
    let name: string | null = null;
    let x = p + 46 + nameLen;
    const extraEnd = x + extraLen;
    while (x + 4 <= extraEnd) {
      const id = u16(cd, x);
      const len = u16(cd, x + 2);
      const data = x + 4;
      if (data + len > extraEnd) break;
      if (id === 0x0001) {
        let q = data;
        if (uncompressed === 0xffffffff && q + 8 <= data + len) { uncompressed = u64(cd, q); q += 8; }
        if (compressed === 0xffffffff && q + 8 <= data + len) q += 8;
      } else if (id === 0x7075 && len > 5) {
        name = new TextDecoder("utf-8").decode(cd.subarray(data + 5, data + len));
      }
      x = data + len;
    }
    if (name === null) name = decodeName(rawName, (flags & 0x800) !== 0);
    c.add(name, uncompressed, name.endsWith("/"));
    read++;
    p = end;
  }
  if (read === 0 && total > 0) return null;
  const listing = c.result("zip");
  // The directory says how many there are, even past what was read.
  if (total > listing.totalEntries) {
    listing.totalEntries = total;
    listing.truncated = true;
  }
  return listing;
}

// ---- tar -----------------------------------------------------------------------------------------

interface Source {
  /** Exactly n bytes, or fewer at the end. */
  read(n: number): Promise<Uint8Array>;
  skip(n: number): Promise<boolean>;
  /** The decompression cap was hit. */
  capped(): boolean;
}

function blobSource(file: Blob): Source {
  let pos = 0;
  return {
    async read(n) {
      const out = await bytesOf(file, pos, Math.min(file.size, pos + n));
      pos += out.length;
      return out;
    },
    async skip(n) {
      pos += n;
      return pos <= file.size;
    },
    capped: () => false,
  };
}

function streamSource(stream: ReadableStream<Uint8Array>, cap: number): Source & { close(): void } {
  const reader = stream.getReader();
  let buf = new Uint8Array(0);
  let done = false;
  let pulled = 0;
  let hitCap = false;
  async function fill(n: number) {
    while (buf.length < n && !done) {
      if (pulled >= cap) { hitCap = true; done = true; void reader.cancel().catch(() => {}); break; }
      const r = await reader.read();
      if (r.done) { done = true; break; }
      pulled += r.value.length;
      const next = new Uint8Array(buf.length + r.value.length);
      next.set(buf);
      next.set(r.value, buf.length);
      buf = next;
    }
  }
  return {
    async read(n) {
      await fill(n);
      const out = buf.slice(0, n);
      buf = buf.subarray(out.length);
      return out;
    },
    async skip(n) {
      while (n > 0) {
        if (buf.length === 0) {
          await fill(1);
          if (buf.length === 0) return false;
        }
        const k = Math.min(n, buf.length);
        buf = buf.subarray(k);
        n -= k;
      }
      return true;
    },
    capped: () => hitCap,
    close() { if (!done) { done = true; void reader.cancel().catch(() => {}); } },
  };
}

const ascii = (b: Uint8Array, o: number, n: number) => {
  let end = o;
  while (end < o + n && b[end] !== 0) end++;
  return new TextDecoder("utf-8").decode(b.subarray(o, end));
};

function octal(b: Uint8Array, o: number, n: number): number {
  if (b[o] & 0x80) {
    // base-256 (GNU): big-endian, top bit set
    let v = b[o] & 0x7f;
    for (let i = 1; i < n; i++) v = v * 256 + b[o + i];
    return v;
  }
  const s = ascii(b, o, n).trim();
  return s ? parseInt(s, 8) : 0;
}

function checksumOk(h: Uint8Array): boolean {
  const stored = octal(h, 148, 8);
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : h[i];
  return sum === stored;
}

const isZeroBlock = (h: Uint8Array) => h.every((x) => x === 0);

function paxRecords(data: Uint8Array): Map<string, string> {
  // "<length> <key>=<value>\n", length in bytes including itself
  const out = new Map<string, string>();
  const dec = new TextDecoder("utf-8");
  let i = 0;
  while (i < data.length) {
    let sp = i;
    while (sp < data.length && data[sp] !== 0x20) sp++;
    const len = parseInt(dec.decode(data.subarray(i, sp)), 10);
    if (!Number.isFinite(len) || len <= sp - i || i + len > data.length) break;
    const rec = dec.decode(data.subarray(sp + 1, i + len)).replace(/\n$/, "");
    const eq = rec.indexOf("=");
    if (eq > 0) out.set(rec.slice(0, eq), rec.slice(eq + 1));
    i += len;
  }
  return out;
}

async function readTar(src: Source, c: Collector, format: Format): Promise<ArchiveListing | null> {
  let first = true;
  let longName: string | null = null;
  let pax: Map<string, string> | null = null;
  let walked = 0;
  while (walked < MAX_WALK) {
    const h = await src.read(512);
    if (h.length < 512) {
      if (src.capped()) c.truncated = true;
      break;
    }
    if (isZeroBlock(h)) break;
    if (!checksumOk(h)) {
      if (first) return null;
      break;
    }
    first = false;
    walked++;
    const type = String.fromCharCode(h[156] || 0x30);
    let size = octal(h, 124, 12);
    const padded = Math.ceil(size / 512) * 512;
    if (type === "L" || type === "x" || type === "K" || type === "g") {
      if (size > MAX_META_BYTES) {
        if (!(await src.skip(padded))) break;
        continue;
      }
      const data = await src.read(padded);
      if (data.length < padded) { if (src.capped()) c.truncated = true; break; }
      const body = data.subarray(0, size);
      if (type === "L") longName = ascii(body, 0, body.length);
      else if (type === "x") pax = paxRecords(body);
      continue;
    }
    let name = ascii(h, 0, 100);
    const magic = ascii(h, 257, 6);
    if (magic.startsWith("ustar")) {
      const prefix = ascii(h, 345, 155);
      if (prefix) name = `${prefix}/${name}`;
    }
    if (longName !== null) name = longName;
    if (pax?.has("path")) name = pax.get("path")!;
    if (pax?.has("size")) {
      const s = Number(pax.get("size"));
      if (Number.isFinite(s) && s >= 0) size = s;
    }
    longName = null;
    pax = null;
    const dir = type === "5";
    const hasData = type === "0" || type === "7" || type === "\0";
    c.add(name, dir || !hasData ? 0 : size, dir);
    const skipBytes = hasData ? Math.ceil(size / 512) * 512 : padded;
    if (skipBytes > 0 && !(await src.skip(skipBytes))) {
      if (src.capped()) c.truncated = true;
      break;
    }
  }
  if (walked >= MAX_WALK) c.truncated = true;
  if (first) return null;
  return c.result(format);
}
