// EXIF reading and GPS stripping (components/editor/exif.ts) on images built byte by byte here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { prepareImage, readExif, stripJpegGps } from "../../src/components/editor/exif.ts";

// ---- a tiny TIFF writer -----------------------------------------------------------------------------

const ascii = (tag, s) => ({ tag, type: 2, count: s.length + 1, bytes: [...Buffer.from(`${s}\0`, "latin1")] });
const short = (tag, v) => ({ tag, type: 3, count: 1, short: v });
const rationals = (tag, ...pairs) => ({ tag, type: 5, count: pairs.length, rationals: pairs });
const pointer = (tag, ifd) => ({ tag, type: 4, count: 1, pointer: ifd });

/** TIFF bytes with IFD0, and the Exif and GPS IFDs it points to (by name). */
function tiff(le, ifds) {
  const order = ["ifd0", "exif", "gps"].filter((k) => ifds[k]);
  const offsets = {};
  let at = 8;
  for (const k of order) { offsets[k] = at; at += 2 + ifds[k].length * 12 + 4; }
  const out = [];
  const put16 = (o, v) => { if (le) { out[o] = v & 0xff; out[o + 1] = v >> 8; } else { out[o] = v >> 8; out[o + 1] = v & 0xff; } };
  const put32 = (o, v) => {
    const b = [(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff];
    (le ? b.reverse() : b).forEach((x, i) => { out[o + i] = x; });
  };
  out.push(...(le ? [0x49, 0x49] : [0x4d, 0x4d]), 0, 0, 0, 0, 0, 0);
  put16(2, 42);
  put32(4, 8);
  let data = at;
  for (const k of order) {
    const base = offsets[k];
    put16(base, ifds[k].length);
    ifds[k].forEach((e, i) => {
      const o = base + 2 + i * 12;
      put16(o, e.tag); put16(o + 2, e.type); put32(o + 4, e.count);
      put32(o + 8, 0);
      if (e.pointer) put32(o + 8, offsets[e.pointer]);
      else if (e.short !== undefined) put16(o + 8, e.short);
      else if (e.bytes && e.bytes.length <= 4) e.bytes.forEach((x, j) => { out[o + 8 + j] = x; });
      else {
        put32(o + 8, data);
        if (e.bytes) { e.bytes.forEach((x, j) => { out[data + j] = x; }); data += e.bytes.length; }
        else for (const [n, d] of e.rationals) { put32(data, n); put32(data + 4, d); data += 8; }
      }
    });
    put32(base + 2 + ifds[k].length * 12, 0);
  }
  return Uint8Array.from(out, (x) => x ?? 0);
}

const LATITUDE = rationals(0x0002, [37, 1], [33, 1], [1234, 100]);
const LONGITUDE = rationals(0x0004, [126, 1], [58, 1], [5678, 100]);
const camera = (gps = true) => ({
  ifd0: [ascii(0x010f, "Canon"), ascii(0x0110, "Canon EOS R5"), pointer(0x8769, "exif"), ...(gps ? [pointer(0x8825, "gps")] : [])],
  exif: [
    rationals(0x829a, [1, 250]), rationals(0x829d, [28, 10]), short(0x8827, 200),
    ascii(0x9003, "2024:05:01 12:34:56"), rationals(0x920a, [50, 1]), ascii(0xa434, "RF50mm F1.2 L USM"),
  ],
  ...(gps ? { gps: [ascii(0x0001, "N"), LATITUDE, ascii(0x0003, "E"), LONGITUDE] } : {}),
});

const PIXELS = [0xff, 0xda, 0x00, 0x08, 1, 2, 3, 4, 5, 6, 0x11, 0x22, 0x33, 0xff, 0xd9];

function jpeg(t) {
  const payload = [...Buffer.from("Exif\0\0", "latin1"), ...t];
  const len = payload.length + 2;
  return Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x4a, 0x46, 0xff, 0xe1, len >> 8, len & 0xff, ...payload, ...PIXELS]);
}

const contains = (hay, needle) => Buffer.from(hay).indexOf(Buffer.from(needle)) >= 0;
const rationalBytes = (le, pairs) => {
  const b = Buffer.alloc(pairs.length * 8);
  pairs.forEach(([n, d], i) => {
    if (le) { b.writeUInt32LE(n, i * 8); b.writeUInt32LE(d, i * 8 + 4); } else { b.writeUInt32BE(n, i * 8); b.writeUInt32BE(d, i * 8 + 4); }
  });
  return b;
};

/** IFD0 tags of a JPEG built by jpeg(): the TIFF header starts at byte 18. */
function ifd0Tags(bytes, le) {
  const b = Buffer.from(bytes);
  const t = 18;
  const r16 = (o) => (le ? b.readUInt16LE(t + o) : b.readUInt16BE(t + o));
  const r32 = (o) => (le ? b.readUInt32LE(t + o) : b.readUInt32BE(t + o));
  const ifd = r32(4);
  return Array.from({ length: r16(ifd) }, (_, i) => r16(ifd + 2 + i * 12));
}

const EXPECTED = {
  make: "Canon", model: "Canon EOS R5", lens: "RF50mm F1.2 L USM", focalLength: 50, fNumber: 2.8,
  exposureTime: 0.004, iso: 200, takenAt: "2024-05-01T12:34:56",
};

for (const le of [true, false]) {
  const name = le ? "little-endian" : "big-endian";

  test(`readExif: camera, lens, exposure and date (${name})`, () => {
    assert.deepEqual(readExif(jpeg(tiff(le, camera()))), EXPECTED);
  });

  test(`stripJpegGps: GPS IFD unlinked and zeroed, same length, pixels untouched (${name})`, () => {
    const input = jpeg(tiff(le, camera()));
    assert.ok(ifd0Tags(input, le).includes(0x8825));
    assert.ok(contains(input, rationalBytes(le, LATITUDE.rationals)));
    const out = stripJpegGps(input);
    assert.notEqual(out, input);
    assert.equal(out.length, input.length);
    assert.deepEqual(ifd0Tags(out, le), [0x010f, 0x0110, 0x8769]);
    assert.ok(!contains(out, rationalBytes(le, LATITUDE.rationals)));
    assert.ok(!contains(out, rationalBytes(le, LONGITUDE.rationals)));
    assert.deepEqual([...out.subarray(out.length - PIXELS.length)], PIXELS);
    assert.deepEqual(readExif(out), EXPECTED);
    // The input is left alone.
    assert.ok(ifd0Tags(input, le).includes(0x8825));
  });
}

test("stripJpegGps: no GPS, not a JPEG, or broken data → the input itself", () => {
  const plain = jpeg(tiff(true, camera(false)));
  assert.equal(stripJpegGps(plain), plain);
  const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
  assert.equal(stripJpegGps(png), png);
  const broken = jpeg(tiff(true, camera())).subarray(0, 40);
  assert.doesNotThrow(() => stripJpegGps(broken));
  assert.doesNotThrow(() => readExif(broken));
  assert.equal(readExif(Uint8Array.from([1, 2, 3])), undefined);
  assert.equal(readExif(new Uint8Array(0)), undefined);
});

test("readExif: PNG eXIf and WebP EXIF chunks", () => {
  const t = tiff(true, camera(false));
  const chunk = (type, data) => {
    const b = Buffer.alloc(12 + data.length);
    b.writeUInt32BE(data.length, 0); b.write(type, 4, "latin1"); Buffer.from(data).copy(b, 8);
    return b;
  };
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", new Uint8Array(13)), chunk("eXIf", t), chunk("IEND", [])]);
  assert.deepEqual(readExif(new Uint8Array(png)), EXPECTED);

  const exifData = Buffer.concat([Buffer.from("Exif\0\0", "latin1"), t]);
  const pad = exifData.length & 1 ? Buffer.alloc(1) : Buffer.alloc(0);
  const exifChunk = Buffer.concat([Buffer.from("EXIF", "latin1"), Buffer.alloc(4), exifData, pad]);
  exifChunk.writeUInt32LE(exifData.length, 4);
  const vp8 = Buffer.concat([Buffer.from("VP8X", "latin1"), Buffer.from([10, 0, 0, 0]), Buffer.alloc(10)]);
  const body = Buffer.concat([Buffer.from("WEBP", "latin1"), vp8, exifChunk]);
  const riff = Buffer.concat([Buffer.from("RIFF", "latin1"), Buffer.alloc(4), body]);
  riff.writeUInt32LE(body.length, 4);
  assert.deepEqual(readExif(new Uint8Array(riff)), EXPECTED);
});

test("prepareImage: JPEG without GPS, EXIF kept; other files unchanged", async () => {
  const input = new File([jpeg(tiff(true, camera()))], "photo.jpg", { type: "image/jpeg", lastModified: 1700000000000 });
  const { file, exif } = await prepareImage(input);
  assert.notEqual(file, input);
  assert.equal(file.name, "photo.jpg");
  assert.equal(file.type, "image/jpeg");
  assert.equal(file.lastModified, 1700000000000);
  assert.equal(file.size, input.size);
  assert.deepEqual(exif, EXPECTED);
  assert.deepEqual(ifd0Tags(new Uint8Array(await file.arrayBuffer()), true), [0x010f, 0x0110, 0x8769]);

  const other = new File([Uint8Array.from([1, 2, 3])], "x.gif", { type: "image/gif" });
  const same = await prepareImage(other);
  assert.equal(same.file, other);
  assert.equal(same.exif, undefined);
});
