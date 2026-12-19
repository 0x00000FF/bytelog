// Archive listings (components/editor/archive.ts) against archives made by the system zip and tar.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, openAsBlob } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { archiveFormatOf, readArchive } from "../../src/components/editor/archive.ts";

let dir;
const at = (...p) => join(dir, ...p);
const blob = (name) => openAsBlob(at(name));
// COPYFILE_DISABLE: macOS tar would add AppleDouble "._" entries.
const run = (cmd, args, cwd = at("src")) => execFileSync(cmd, args, { cwd, stdio: "pipe", env: { ...process.env, COPYFILE_DISABLE: "1" } });
const LONG = `${"long-directory-name-".repeat(4)}/${"very-long-file-name-".repeat(4)}.txt`;

before(() => {
  dir = mkdtempSync(join(tmpdir(), "bytelog-archive-"));
  mkdirSync(at("src", "a", "b"), { recursive: true });
  mkdirSync(at("src", "한글"), { recursive: true });
  mkdirSync(at("src", "empty"), { recursive: true });
  mkdirSync(at("src", LONG.split("/")[0]), { recursive: true });
  writeFileSync(at("src", "a", "b", "c.txt"), "hello");
  writeFileSync(at("src", "한글", "파일.txt"), "안녕하세요");
  writeFileSync(at("src", LONG), "x".repeat(1000));
  run("zip", ["-qr", at("x.zip"), "a", "한글", "empty"]);
  run("tar", ["-cf", at("x.tar"), "a", "한글", "empty"]);
  run("tar", ["-czf", at("x.tar.gz"), "a", "한글", "empty"]);
  run("tar", ["--format", "gnutar", "-cf", at("gnu.tar"), LONG.split("/")[0]]);
  run("tar", ["--format", "pax", "-cf", at("pax.tar"), LONG.split("/")[0], "한글"]);

  mkdirSync(at("many"));
  for (let i = 0; i < 30; i++) writeFileSync(at("many", `f${i}.txt`), String(i));
  run("tar", ["-cf", at("many.tar"), "."], at("many"));
  run("zip", ["-qr", at("many.zip"), "."], at("many"));

  // A gzip that inflates far past the cap: a 16 MB file of zeros, then another file.
  mkdirSync(at("bomb"));
  writeFileSync(at("bomb", "zeros.bin"), Buffer.alloc(16 * 1024 * 1024));
  writeFileSync(at("bomb", "after.txt"), "after");
  run("tar", ["-cf", at("bomb.tar"), "zeros.bin", "after.txt"], at("bomb"));
  writeFileSync(at("bomb.tar.gz"), gzipSync(readFileSync(at("bomb.tar"))));

  writeFileSync(at("junk.bin"), Buffer.from(Array.from({ length: 4096 }, (_, i) => (i * 7919) % 251)));
  writeFileSync(at("junk.gz"), gzipSync(Buffer.from("not a tar archive at all\n".repeat(100))));
});

after(() => rmSync(dir, { recursive: true, force: true }));

const paths = (l) => l.entries.map((e) => `${e.path}${e.dir ? "/" : ""}:${e.size}`).sort();

test("archiveFormatOf picks the format from the name or type", () => {
  assert.equal(archiveFormatOf("x.zip", ""), "zip");
  assert.equal(archiveFormatOf("X.TAR", ""), "tar");
  assert.equal(archiveFormatOf("x.tar.gz", "application/gzip"), "tar.gz");
  assert.equal(archiveFormatOf("x.tgz", ""), "tar.gz");
  assert.equal(archiveFormatOf("download", "application/zip"), "zip");
  assert.equal(archiveFormatOf("download", "application/x-tar"), "tar");
  assert.equal(archiveFormatOf("photo.jpg", "image/jpeg"), null);
  assert.equal(archiveFormatOf("notes.gz", "application/gzip"), null);
});

const expected = ["a/", "a/b/", "a/b/c.txt:5", "empty/", "한글/", "한글/파일.txt:15"].map((p) => (p.endsWith("/") ? `${p.slice(0, -1)}/:0` : p)).sort();

test("zip: central directory with nested dirs and Korean names", async () => {
  const l = await readArchive(await blob("x.zip"), "zip");
  assert.equal(l.format, "zip");
  assert.deepEqual(paths(l), expected);
  assert.equal(l.totalEntries, 6);
  assert.equal(l.totalSize, 20);
  assert.equal(l.truncated, undefined);
});

test("tar: the same listing", async () => {
  const l = await readArchive(await blob("x.tar"), "tar");
  assert.equal(l.format, "tar");
  assert.deepEqual(paths(l), expected);
  assert.equal(l.totalSize, 20);
});

test("tar.gz: streamed listing", async () => {
  const l = await readArchive(await blob("x.tar.gz"), "tar.gz");
  assert.equal(l.format, "tar.gz");
  assert.deepEqual(paths(l), expected);
});

test("tar: GNU long names and pax paths", async () => {
  const gnu = await readArchive(await blob("gnu.tar"), "tar");
  assert.ok(gnu.entries.some((e) => e.path === LONG && e.size === 1000), JSON.stringify(gnu.entries));
  const pax = await readArchive(await blob("pax.tar"), "tar");
  assert.ok(pax.entries.some((e) => e.path === LONG && e.size === 1000));
  assert.ok(pax.entries.some((e) => e.path === "한글/파일.txt" && e.size === 15));
});

test("entries stop at the cap, totals count everything", async () => {
  for (const [name, format] of [["many.tar", "tar"], ["many.zip", "zip"]]) {
    const l = await readArchive(await blob(name), format, { maxEntries: 10 });
    assert.equal(l.entries.length, 10, name);
    assert.equal(l.truncated, true, name);
    assert.ok(l.totalEntries >= 30, `${name}: ${l.totalEntries}`);
    assert.equal(l.totalSize, Array.from({ length: 30 }, (_, i) => String(i).length).reduce((a, b) => a + b), name);
  }
});

test("tar.gz: decompression stops at the byte cap", async () => {
  const started = Date.now();
  const l = await readArchive(await blob("bomb.tar.gz"), "tar.gz", { maxGzBytes: 1024 * 1024 });
  assert.equal(l.truncated, true);
  assert.deepEqual(l.entries.map((e) => e.path), ["zeros.bin"]);
  assert.ok(Date.now() - started < 2000);
  const full = await readArchive(await blob("bomb.tar.gz"), "tar.gz");
  assert.deepEqual(full.entries.map((e) => e.path), ["zeros.bin", "after.txt"]);
  assert.equal(full.truncated, undefined);
});

test("bytes that aren't the format give null", async () => {
  assert.equal(await readArchive(await blob("junk.bin"), "zip"), null);
  assert.equal(await readArchive(await blob("junk.bin"), "tar"), null);
  assert.equal(await readArchive(await blob("junk.bin"), "tar.gz"), null);
  assert.equal(await readArchive(await blob("junk.gz"), "tar.gz"), null);
  assert.equal(await readArchive(await blob("x.zip"), "tar"), null);
  assert.equal(await readArchive(new Blob([]), "zip"), null);
});
