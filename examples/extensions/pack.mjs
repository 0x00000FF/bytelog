// Packs a ByteLog theme or editor plugin folder into the zip the admin uploads: every file but
// manifest.json is hashed into manifest.files (sha256), and with --sign the manifest gets a
// detached OpenPGP signature (signature.asc) and the signer's public key (publickey.asc).
//
//   node pack.mjs <folder>... [--sign] [--key private.asc] [--out dir] [--force]
//
// Only regular files inside the folder go in (no links, no hidden files such as .env or keys); a
// file a package may not hold stops it. An existing zip is replaced only with --force.
//
// Without --key a new key is made for the run (ByteLog Examples) and its private half is thrown
// away: the admin sees "verified, untrusted key" and may choose to trust it.
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };

/** A zip of stored (uncompressed) entries. */
export function zip(files) {
  const locals = []; const centrals = []; let offset = 0;
  for (const [name, content] of files) {
    const n = Buffer.from(name); const data = Buffer.from(content); const crc = crc32(data);
    const l = Buffer.alloc(30); l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(10, 4); l.writeUInt16LE(0x0800, 6); l.writeUInt32LE(crc, 14);
    l.writeUInt32LE(data.length, 18); l.writeUInt32LE(data.length, 22); l.writeUInt16LE(n.length, 26);
    locals.push(l, n, data);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(10, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(data.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(offset, 42);
    centrals.push(c, n);
    offset += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

const SKIP = new Set(["manifest.json", "signature.asc", "publickey.asc"]);
/** What a package may hold, as the server checks it (lower-case paths, known extensions). */
const PATH_RE = /^[a-z0-9][a-z0-9._/-]{0,99}$/;
const EXT_RE = /\.(js|css|json|liquid|png|jpe?g|webp|gif|svg|woff2|txt|md)$/;

/**
 * The folder's files to pack: regular files only (no links, devices or other specials), never
 * outside the folder, never hidden ones (.env, .git, keys), and only names a package may have.
 * Anything else stops the packing, so nothing is left out or taken in by surprise.
 */
function walk(dir, root = realpathSync(dir), out = []) {
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    const st = lstatSync(p);
    if (name.startsWith(".")) continue;
    if (st.isSymbolicLink()) throw new Error(`refusing a symbolic link: ${p}`);
    const real = realpathSync(p);
    if (real !== root && !real.startsWith(root + sep)) throw new Error(`refusing a file outside the folder: ${p}`);
    if (st.isDirectory()) { walk(p, root, out); continue; }
    if (!st.isFile()) throw new Error(`refusing a special file: ${p}`);
    const rel = relative(root, real).split(sep).join("/");
    if (SKIP.has(rel)) continue;
    if (!PATH_RE.test(rel) || rel.includes("..") || !EXT_RE.test(rel)) throw new Error(`not a file a package may hold: ${rel}`);
    out.push(rel);
  }
  return out;
}

/** A fresh signing key, or the one given (armored private key, unencrypted). */
export async function signingKey(armoredPrivate) {
  const openpgp = await import("openpgp");
  if (armoredPrivate) {
    const privateKey = await openpgp.readPrivateKey({ armoredKey: armoredPrivate });
    return { openpgp, privateKey, publicArmored: privateKey.toPublic().armor() };
  }
  const { privateKey, publicKey } = await openpgp.generateKey({
    type: "ecc", curve: "ed25519Legacy", userIDs: [{ name: "ByteLog Examples", email: "examples@bytelog.invalid" }], format: "armored",
  });
  return { openpgp, privateKey: await openpgp.readPrivateKey({ armoredKey: privateKey }), publicArmored: publicKey };
}

/**
 * The package of a folder: [name, bytes] pairs. `files` replaces the folder's files (tests);
 * `manifest` the folder's manifest.json (without "files"); `tamper` changes a file after hashing.
 */
export async function pack({ dir, manifest, files, sign, key }) {
  const entries = files ?? new Map(walk(dir).map((f) => [f, readFileSync(join(realpathSync(dir), f))]));
  const m = { ...(manifest ?? JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"))) };
  m.files = Object.fromEntries([...entries].map(([f, data]) => [f, createHash("sha256").update(data).digest("hex")]));
  const manifestBytes = Buffer.from(JSON.stringify(m, null, 2) + "\n");
  const out = [["manifest.json", manifestBytes], ...entries];
  if (sign) {
    const k = key ?? (await signingKey());
    const message = await k.openpgp.createMessage({ binary: manifestBytes });
    const signature = await k.openpgp.sign({ message, signingKeys: k.privateKey, detached: true, format: "armored" });
    out.push(["signature.asc", Buffer.from(signature)], ["publickey.asc", Buffer.from(k.publicArmored)]);
  }
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const sign = args.includes("--sign");
  const keyAt = args.includes("--key") ? args[args.indexOf("--key") + 1] : null;
  const outAt = resolve(args.includes("--out") ? args[args.indexOf("--out") + 1] : "dist");
  const force = args.includes("--force");
  const dirs = args.filter((a, i) => !a.startsWith("--") && args[i - 1] !== "--key" && args[i - 1] !== "--out");
  const key = sign ? await signingKey(keyAt ? readFileSync(keyAt, "utf8") : undefined) : undefined;
  mkdirSync(outAt, { recursive: true });
  for (const d of dirs) {
    const dir = resolve(d);
    const m = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
    // The zip's name comes from the manifest: the same rules as the server's, and inside --out.
    if (!/^[a-z][a-z0-9-]{1,39}$/.test(m.id) || !/^\d{1,4}\.\d{1,4}\.\d{1,4}(-[0-9A-Za-z.-]{1,20})?$/.test(m.version)) {
      throw new Error(`${d}: manifest id or version is not valid`);
    }
    const target = join(outAt, `${m.id}-${m.version}.zip`);
    if (dirname(target) !== outAt || basename(target) !== `${m.id}-${m.version}.zip`) throw new Error(`${d}: bad output name`);
    if (existsSync(target) && !force) throw new Error(`${target} exists (--force to replace it)`);
    writeFileSync(target, zip(await pack({ dir, sign, key })));
    console.log(`${target}${sign ? " (signed)" : ""}`);
  }
}
