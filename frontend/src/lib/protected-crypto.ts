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
 */

export const KDF_ITERATIONS = 600_000;
const SALT_BYTES = 16;
const IV_BYTES = 12;
const ENTRY_AAD = new TextEncoder().encode("bytelog:entry:v1");
const DRAFT_AAD = new TextEncoder().encode("bytelog:draft:v1");
const FILE_AAD = new TextEncoder().encode("bytelog:file:v1");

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
const keyCache = new Map<string, Promise<CryptoKey>>();

export function deriveEntryKey(password: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<CryptoKey> {
  const id = `${iterations}:${toBase64(salt)}:${password}`;
  let key = keyCache.get(id);
  if (!key) {
    key = deriveUncached(password, salt, iterations);
    keyCache.set(id, key);
    key.catch(() => keyCache.delete(id));
  }
  return key;
}

async function deriveUncached(password: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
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
    body: str(o.body, 100_000) ?? "",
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

/** Fetches and decrypts an attachment of a protected entry. */
export async function decryptFile(ref: EncryptedFileRef, keepType = false): Promise<Blob> {
  const res = await fetch(`/api/files/${encodeURIComponent(ref.id)}`, { credentials: "same-origin" });
  if (!res.ok) throw new FileFetchError(res.status);
  const key = await crypto.subtle.importKey("raw", fromBase64(ref.key), "AES-GCM", false, ["decrypt"]);
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromBase64(ref.iv), additionalData: FILE_AAD }, key, await res.arrayBuffer());
  return new Blob([plaintext], { type: keepType || SAFE_INLINE_TYPES.has(ref.type) ? ref.type : "application/octet-stream" });
}

/** Types we are willing to render inline after decryption (mirrors the server's rule). */
export const SAFE_INLINE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
