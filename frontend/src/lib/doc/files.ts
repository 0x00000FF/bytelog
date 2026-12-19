import { decryptFile } from "@/lib/protected-crypto";
import type { FileRef } from "./schema";

/** Where a plain (unencrypted) file is served. */
export const fileUrl = (f: Pick<FileRef, "id">) => `/api/files/${encodeURIComponent(f.id)}`;

/** The bytes decrypted fine but are not the file the author attached: its SHA-256 differs. */
export class HashMismatchError extends Error {
  constructor(public expected: string, public actual: string) {
    super("sha256 mismatch");
  }
}

export async function sha256Hex(data: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const isMedia = (type: string) => /^(image\/(png|jpeg|gif|webp)|video\/|audio\/)/.test(type);

/**
 * A document's file as its original bytes: plain files fetched as they are; protected ones (with
 * key and iv) fetched, decrypted and checked against the SHA-256 the author's browser computed at
 * upload. A mismatch throws HashMismatchError and gives nothing to save.
 */
export async function openFile(file: FileRef): Promise<Blob> {
  if (!file.key || !file.iv) {
    const res = await fetch(fileUrl(file), { credentials: "same-origin" });
    if (!res.ok) throw new Error(`file ${res.status}`);
    return res.blob();
  }
  const blob = await decryptFile({ id: file.id, name: file.name, type: file.type, size: file.size, key: file.key, iv: file.iv },
    isMedia(file.type));
  const actual = await sha256Hex(await blob.arrayBuffer());
  if (file.sha256 && actual !== file.sha256.toLowerCase()) throw new HashMismatchError(file.sha256, actual);
  return blob;
}

const objectUrls = new Map<string, Promise<string>>();

/** An object URL for a protected file's decrypted bytes, made once per page. */
export function decryptedUrl(file: FileRef): Promise<string> {
  const id = `${file.id}:${file.key}`;
  let url = objectUrls.get(id);
  if (!url) {
    url = openFile(file).then((b) => URL.createObjectURL(b));
    objectUrls.set(id, url);
    url.catch(() => objectUrls.delete(id));
  }
  return url;
}
