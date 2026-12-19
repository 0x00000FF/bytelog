import type { ReferenceInput } from "./types";

/**
 * Client-side encryption for protected entries. Everything happens in the browser with WebCrypto
 * (async); the server only ever sees salt, iterations, IV and ciphertext — never the password,
 * the keys or the plaintext.
 *
 *   entry key = PBKDF2-HMAC-SHA256(password, salt[16], 600 000 iterations) → AES-256-GCM key
 *   payload   = AES-256-GCM(entry key, iv[12], JSON(EntryPayload), aad = "bytelog:entry:v1")
 *
 * Attachments are encrypted with their own random AES-256-GCM key, kept inside the payload.
 * Changing the password therefore only re-encrypts the payload, never the files.
 *
 * Replies in a protected post's thread use the post's salt and iterations (with their own IV),
 * so one derived key opens the whole thread.
 *
 *   access token = HMAC-SHA256(entry key bytes, "bytelog:access:v1")
 *
 * shows the server that the reader knows the password (it then hands out the thread's replies);
 * the server stores only SHA-256(access token).
 */

export const KDF_ITERATIONS = 600_000;
const SALT_BYTES = 16;
const IV_BYTES = 12;
const ENTRY_AAD = new TextEncoder().encode("bytelog:entry:v1");
const DRAFT_AAD = new TextEncoder().encode("bytelog:draft:v1");
const FILE_AAD = new TextEncoder().encode("bytelog:file:v1");
const ACCESS_INFO = new TextEncoder().encode("bytelog:access:v1");

export interface EncryptedFileRef {
  id: string;
  name: string;
  type: string;
  size: number;
  /** base64 raw AES-256 key for this file */
  key: string;
  /** base64 IV */
  iv: string;
}

/** References inside a protected payload have the same shape as those sent to the API. */
export type PayloadReference = ReferenceInput;

/** What lives inside a protected entry's ciphertext. */
export interface EntryPayload {
  v: 1;
  /** Replies keep their title here; roots keep theirs in the clear for listing. */
  title?: string;
  body: string;
  references: PayloadReference[];
  files: EncryptedFileRef[];
  /** "doc": `body` is a post document's JSON (its files and references live inside it). Left out: plain text. */
  format?: "doc";
}

export interface Sealed {
  iterations: number;
  salt: string;
  iv: string;
  ciphertext: string;
}

/** The GCM tag did not verify. Carries no words: the UI says it in the reader's language. */
export class WrongPasswordError extends Error {
  constructor() {
    super("wrong password");
  }
}

/** An attachment could not be fetched (HTTP `status`). */
export class FileFetchError extends Error {
  constructor(public status: number) {
    super(`file fetch failed (${status})`);
  }
}

// ---- base64 ------------------------------------------------------------------------------------

export function toBase64(bytes: ArrayBuffer | Uint8Array): string {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = "";
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(s);
}

export function fromBase64(b64: string): Uint8Array<ArrayBuffer> {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

const random = (n: number) => crypto.getRandomValues(new Uint8Array(n));

// ---- keys --------------------------------------------------------------------------------------

/** Derived keys for this tab, so a thread sharing one salt costs one PBKDF2 run. */
const keyCache = new Map<string, Promise<DerivedKeys>>();

interface DerivedKeys {
  key: CryptoKey;
  /** base64 access token: HMAC-SHA256(key bytes, "bytelog:access:v1"). */
  access: string;
}

function derive(password: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<DerivedKeys> {
  const id = `${iterations}:${toBase64(salt)}:${password}`;
  let keys = keyCache.get(id);
  if (!keys) {
    keys = deriveUncached(password, salt, iterations);
    keyCache.set(id, keys);
    keys.catch(() => keyCache.delete(id));
  }
  return keys;
}

export async function deriveEntryKey(password: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<CryptoKey> {
  return (await derive(password, salt, iterations)).key;
}

/**
 * Proves knowledge of a protected post's password to the server without revealing the key:
 * HMAC-SHA256 of the derived key bytes. The server keeps only SHA-256 of it. `salt` is base64.
 */
export async function accessToken(password: string, salt: string, iterations: number): Promise<string> {
  return (await derive(password, fromBase64(salt), iterations)).access;
}

/**
 * The 256 PBKDF2 bits are the AES key (the same key deriveKey would give, so older ciphertexts
 * open unchanged) and the HMAC key of the access token. The raw bytes never leave this function.
 */
async function deriveUncached(password: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<DerivedKeys> {
  const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, material, 256));
  try {
    const key = await crypto.subtle.importKey("raw", bits, "AES-GCM", false, ["encrypt", "decrypt"]);
    const mac = await crypto.subtle.importKey("raw", bits, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const access = toBase64(await crypto.subtle.sign("HMAC", mac, ACCESS_INFO));
    return { key, access };
  } finally {
    bits.fill(0);
  }
}

// ---- entry payload -----------------------------------------------------------------------------

/** Salt and iterations to encrypt under; a fresh salt when absent. */
export interface KeyParams { salt: string; iterations: number }

async function sealJson(password: string, value: unknown, aad: Uint8Array<ArrayBuffer>, params?: KeyParams): Promise<Sealed> {
  const salt = params ? fromBase64(params.salt) : random(SALT_BYTES);
  const iterations = params?.iterations ?? KDF_ITERATIONS;
  const iv = random(IV_BYTES);
  const key = await deriveEntryKey(password, salt, iterations);
  const plaintext = new TextEncoder().encode(JSON.stringify(value));
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad }, key, plaintext);
  return { iterations, salt: toBase64(salt), iv: toBase64(iv), ciphertext: toBase64(ciphertext) };
}

async function openJson(password: string, sealed: Sealed, aad: Uint8Array<ArrayBuffer>): Promise<unknown> {
  const key = await deriveEntryKey(password, fromBase64(sealed.salt), sealed.iterations);
  let plaintext: ArrayBuffer;
  try {
    plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: fromBase64(sealed.iv), additionalData: aad },
      key,
      fromBase64(sealed.ciphertext),
    );
  } catch {
    throw new WrongPasswordError();
  }
  return JSON.parse(new TextDecoder().decode(plaintext));
}

/** Encrypts a payload under a password with a fresh IV, and a fresh salt unless `params` names one. */
export const sealPayload = (password: string, payload: EntryPayload, params?: KeyParams) =>
  sealJson(password, payload, ENTRY_AAD, params);

/** Decrypts a protected entry. Throws WrongPasswordError when the GCM tag does not verify. */
export async function openPayload(password: string, sealed: Sealed): Promise<EntryPayload> {
  return sanitizePayload(await openJson(password, sealed, ENTRY_AAD));
}

/** Drafts of protected entries are sealed the same way, under their own AAD. */
export const sealDraft = (password: string, state: unknown, params?: KeyParams) => sealJson(password, state, DRAFT_AAD, params);
export const openDraft = (password: string, sealed: Sealed) => openJson(password, sealed, DRAFT_AAD);

/**
 * The server cannot validate what it cannot read, so the browser does: anyone who knows the
 * password could have written this payload. Keep only well-formed fields and http(s) URLs.
 */
function sanitizePayload(raw: unknown): EntryPayload {
  const o = (raw ?? {}) as Record<string, unknown>;
  const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : undefined);
  const refs = Array.isArray(o.references) ? o.references : [];
  const files = Array.isArray(o.files) ? o.files : [];
  return {
    v: 1,
    title: str(o.title, 200),
    // A document may be up to MAX_DOC_JSON_BYTES (2 MiB); its own parts are checked by sanitizeDoc when it renders.
    body: str(o.body, o.format === "doc" ? 2 * 1024 * 1024 : 100_000) ?? "",
    ...(o.format === "doc" ? { format: "doc" as const } : {}),
    references: refs.slice(0, 20).flatMap((r): PayloadReference[] => {
      const x = (r ?? {}) as Record<string, unknown>;
      const label = str(x.label, 200);
      if (typeof x.entryId === "string" && /^[A-Za-z0-9]{12}$/.test(x.entryId)) return [{ kind: "entry", entryId: x.entryId, label }];
      const url = typeof x.url === "string" ? safeHttpUrl(x.url) ?? undefined : undefined;
      const doi = typeof x.doi === "string" && /^10\.\d{4,9}\/\S+$/.test(x.doi) ? x.doi.slice(0, 200) : undefined;
      const fields = {
        authors: str(x.authors, 500), title: str(x.title, 300), date: str(x.date, 10), publisher: str(x.publisher, 200),
        volume: str(x.volume, 20), issue: str(x.issue, 20), pageStart: str(x.pageStart, 20), pageEnd: str(x.pageEnd, 20),
      };
      if (x.kind === "publication") return fields.authors && fields.title ? [{ kind: "publication", ...fields, doi, url: doi ? undefined : url }] : [];
      // "web", or the first payload format ({ url, label })
      const title = fields.title ?? label ?? url;
      return url && title ? [{ kind: "web", authors: fields.authors, title, url }] : [];
    }),
    files: files.slice(0, 10).flatMap((f): EncryptedFileRef[] => {
      const x = (f ?? {}) as Record<string, unknown>;
      if (typeof x.id !== "string" || typeof x.key !== "string" || typeof x.iv !== "string") return [];
      return [{
        id: x.id,
        key: x.key,
        iv: x.iv,
        name: str(x.name, 200) || "file",
        type: str(x.type, 100) || "application/octet-stream",
        size: typeof x.size === "number" ? x.size : 0,
      }];
    }),
  };
}

export function safeHttpUrl(raw: string): string | null {
  try {
    const u = new URL(raw.trim());
    return (u.protocol === "http:" || u.protocol === "https:") && !u.username && !u.password ? u.href : null;
  } catch {
    return null;
  }
}

// ---- files -------------------------------------------------------------------------------------

/** Encrypts a file with a new random key. Upload `blob`; keep `key`/`iv` in the payload. */
export async function encryptFile(file: File): Promise<{ blob: Blob; key: string; iv: string }> {
  const rawKey = random(32);
  const iv = random(IV_BYTES);
  const key = await crypto.subtle.importKey("raw", rawKey, "AES-GCM", false, ["encrypt"]);
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: FILE_AAD }, key, await file.arrayBuffer());
  return { blob: new Blob([ciphertext], { type: "application/octet-stream" }), key: toBase64(rawKey), iv: toBase64(iv) };
}

// The access proof of the protected thread open on this page (being derived, perhaps): its
// attachments are handed out with it.
let fileAccess: Promise<string> | null = null;

/** Remembers the access proof the page's protected thread is opened with (lib/access), as soon as it is asked for. */
export function rememberFileAccess(token: Promise<string> | null): void {
  fileAccess = token;
}

/** Fetches and decrypts an attachment of a protected entry. */
export async function decryptFile(ref: EncryptedFileRef, keepType = false): Promise<Blob> {
  // The thread asks for its proof in an effect of the same render, which runs after the document's
  // (children's effects come first): let it, then read it.
  await Promise.resolve();
  const proof = await fileAccess?.catch(() => null);
  const res = await fetch(`/api/files/${encodeURIComponent(ref.id)}`, {
    credentials: "same-origin",
    headers: proof ? { "X-Bytelog-Access": proof } : undefined,
  });
  if (!res.ok) throw new FileFetchError(res.status);
  const key = await crypto.subtle.importKey("raw", fromBase64(ref.key), "AES-GCM", false, ["decrypt"]);
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromBase64(ref.iv), additionalData: FILE_AAD }, key, await res.arrayBuffer());
  return new Blob([plaintext], { type: keepType || SAFE_INLINE_TYPES.has(ref.type) ? ref.type : "application/octet-stream" });
}

/** Types we are willing to render inline after decryption (mirrors the server's rule). */
export const SAFE_INLINE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
