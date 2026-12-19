import { api, uploadFile } from "./api-client";
import { referenceInputs } from "./entry-input";
import {
  decryptFile, encryptFile, openPayload, sealPayload, type EncryptedFileRef, type EntryPayload,
} from "./protected-crypto";
import type { Entry, FileInfo, ReplyRewriteInput, ThreadKey, Thread } from "./types";

/** Why replies could not be re-encoded; the composer puts it into words. */
export class RekeyError extends Error {
  constructor(public code: "noPassword" | "attachmentFetch", public fileName?: string) {
    super(code === "noPassword" ? "no password for encrypted replies" : `attachment fetch failed: ${fileName}`);
  }
}

interface PlainReply {
  title?: string;
  body: string;
  references: EntryPayload["references"];
  plainFiles: FileInfo[];
  encryptedFiles: EncryptedFileRef[];
}

/**
 * When a post's protection changes, its replies change with it. Reads every live reply of the
 * post (its author sees them all, private ones included), opens the encrypted ones with
 * `oldPassword`, and re-encodes each for `target`: encrypted with the post's new key, or plain.
 * Attachments move across too (decrypted and re-uploaded, or the other way round).
 */
export async function rewriteReplies(
  postId: string, oldPassword: string | null, target: ThreadKey | null,
): Promise<ReplyRewriteInput[]> {
  const thread = await api<Thread>(`/api/entries/${encodeURIComponent(postId)}`);
  const live = thread.replies.filter((r) => !r.deleted);
  const out: ReplyRewriteInput[] = [];
  for (const reply of live) out.push(await rewrite(reply, await read(reply, oldPassword), target));
  return out;
}

async function read(reply: Entry, oldPassword: string | null): Promise<PlainReply> {
  if (!reply.protection) {
    return {
      title: reply.title ?? undefined, body: reply.body, references: referenceInputs(reply),
      plainFiles: reply.files, encryptedFiles: [],
    };
  }
  if (oldPassword === null) throw new RekeyError("noPassword");
  const p = await openPayload(oldPassword, reply.protection);
  return { title: p.title, body: p.body, references: p.references, plainFiles: [], encryptedFiles: p.files };
}

async function rewrite(reply: Entry, c: PlainReply, target: ThreadKey | null): Promise<ReplyRewriteInput> {
  const base = { id: reply.id, revision: reply.revision, visibility: reply.visibility, tags: reply.tags };
  if (target) {
    const files = [...c.encryptedFiles];
    for (const f of c.plainFiles) {
      const res = await fetch(f.url, { credentials: "same-origin" });
      if (!res.ok) throw new RekeyError("attachmentFetch", f.name);
      const enc = await encryptFile(new File([await res.blob()], f.name, { type: f.contentType }));
      const up = await uploadFile(enc.blob, "encrypted.bin", true);
      files.push({ id: up.id, name: f.name, type: f.contentType, size: f.size, key: enc.key, iv: enc.iv });
    }
    const payload: EntryPayload = { v: 1, title: c.title, body: c.body, references: c.references, files };
    return {
      ...base,
      fileIds: files.map((f) => f.id),
      protection: await sealPayload(target.password, payload, { salt: target.salt, iterations: target.iterations }),
    };
  }
  const fileIds = c.plainFiles.map((f) => f.id);
  for (const f of c.encryptedFiles) {
    const up = await uploadFile(await decryptFile(f, true), f.name, false);
    fileIds.push(up.id);
  }
  return { ...base, title: c.title, body: c.body, references: c.references, fileIds };
}
