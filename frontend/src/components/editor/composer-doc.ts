import { ApiError, uploadFile } from "@/lib/api-client";
import { docShape, type Doc, type FileRef, type ImageExif } from "@/lib/doc/schema";
import type { UploadResult } from "./BlockEditor";
import { openFile } from "@/lib/doc/files";
import { encryptFile, type EncryptedFileRef } from "@/lib/protected-crypto";
import type { FileInfo, ReferenceInput } from "@/lib/types";
import { docToNode, nodeToDoc } from "./convert";
import { legacyDoc } from "./legacy";
import { safeHref } from "./schema";

/**
 * The composer's side of posts written as documents: the document it opens with (also for posts
 * and drafts from before the editor), uploads, files moved between plain and encrypted when the
 * visibility changes, what keeps a post from being published, and the server's complaints mapped
 * to blocks.
 */

/** A document as the editor would save it (ids, layout and values made valid). */
export const normalizeDoc = (raw: unknown): Doc => nodeToDoc(docToNode(raw));

/** The document a composer opens with: the post's own, or its text, references and attachments converted. */
export function openingDoc(init: {
  doc?: Doc | null; body: string; references: ReferenceInput[]; plainFiles: FileInfo[]; encryptedFiles: EncryptedFileRef[];
}): Doc {
  if (init.doc) return normalizeDoc(init.doc);
  const origin = typeof window === "undefined" ? "" : window.location.origin;
  return normalizeDoc(legacyDoc(init.body, init.references, init.plainFiles, init.encryptedFiles, origin));
}

/** Uploads a file for the editor: plain, or encrypted with its own key for a protected post. */
export async function uploadForDoc(file: File, encrypted: boolean): Promise<UploadResult> {
  if (!encrypted) {
    const up = await uploadFile(file, file.name, false);
    // What the server stored (it converts HEIC/JPEG XL and strips GPS): the block records that.
    return {
      id: up.id, ...(up.sha256 ? { sha256: up.sha256, size: up.size, type: up.contentType, name: up.name } : {}),
      ...(exifOf(up.exif) ? { exif: exifOf(up.exif)! } : {}),
    };
  }
  const enc = await encryptFile(file);
  const up = await uploadFile(enc.blob, "encrypted.bin", true);
  return { id: up.id, key: enc.key, iv: enc.iv };
}

/** The upload response's EXIF summary without its empty fields (null when nothing is left). */
function exifOf(raw: Record<string, unknown> | null | undefined): ImageExif | null {
  if (!raw) return null;
  const out = Object.fromEntries(Object.entries(raw).filter(([, v]) => v !== null && v !== undefined && v !== ""));
  return Object.keys(out).length ? (out as ImageExif) : null;
}

/** Every FileRef in a document (so they can be listed or replaced), deep. */
function mapFiles(value: unknown, fn: (f: FileRef) => FileRef): unknown {
  if (Array.isArray(value)) return value.map((x) => mapFiles(x, fn));
  if (!value || typeof value !== "object") return value;
  const o = value as Record<string, unknown>;
  if (typeof o.id === "string" && typeof o.sha256 === "string" && typeof o.name === "string" && typeof o.size === "number") return fn(o as unknown as FileRef);
  return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, mapFiles(v, fn)]));
}

export function filesOf(doc: Doc): FileRef[] {
  const out = new Map<string, FileRef>();
  mapFiles(doc.rows, (f) => { out.set(f.id, f); return f; });
  return [...out.values()];
}

/**
 * Files uploaded before the visibility changed are on the wrong side: plain ones are encrypted
 * and uploaded again for a protected post, encrypted ones decrypted and uploaded plain otherwise.
 * Returns the document unchanged when nothing had to move.
 */
export async function reconcileFiles(doc: Doc, encrypted: boolean, progress?: (name: string) => void): Promise<Doc> {
  const wrong = filesOf(doc).filter((f) => (encrypted ? !f.key : !!f.key));
  if (!wrong.length) return doc;
  const moved = new Map<string, FileRef>();
  for (const f of wrong) {
    progress?.(f.name);
    const blob = await openFile(f);
    const file = new File([blob], f.name, { type: f.type });
    const up = await uploadForDoc(file, encrypted);
    moved.set(f.id, {
      id: up.id, name: up.name ?? f.name, type: up.type ?? f.type, size: up.size ?? f.size, sha256: up.sha256 ?? f.sha256,
      ...(up.key && up.iv ? { key: up.key, iv: up.iv } : {}),
    });
  }
  return { ...doc, rows: mapFiles(doc.rows, (f) => moved.get(f.id) ?? f) as Doc["rows"] };
}

/** Why a document can't be published yet (null: it can). Drafts are saved regardless. */
export function docProblem(doc: Doc): "empty" | "refUrl" | null {
  if (docShape(doc) === "empty") return "empty";
  if (doc.refs.some((r) => r.url?.trim() && !/^https?:/i.test(safeHref(r.url) ?? ""))) return "refUrl";
  return null;
}

/** The server's complaints about blocks ("doc.file|rows[2].blocks[0].file"), by block id. */
export function flaggedBlocks(err: unknown, doc: Doc, text: (raw: string) => string): Map<string, string> {
  const out = new Map<string, string>();
  if (!(err instanceof ApiError)) return out;
  for (const raw of Object.values(err.problem.errors ?? {}).flat()) {
    const m = /\|rows\[(\d+)\]\.blocks\[(\d+)\]/.exec(raw);
    const block = m ? doc.rows[Number(m[1])]?.blocks[Number(m[2])] : undefined;
    if (block) out.set(block.id, text(raw));
  }
  return out;
}
