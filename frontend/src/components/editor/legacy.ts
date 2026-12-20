import { compactRef, docFromText, newId, parseDoi, type Block, type Doc, type FileRef, type Ref } from "../../lib/doc/schema";
import type { EncryptedFileRef } from "../../lib/protected-crypto";
import type { FileInfo, ReferenceInput } from "../../lib/types";
import { IMAGE_TYPES, VIDEO_TYPES } from "./files";

/**
 * A post written before the block editor (plain text, a separate reference list, attachments) as
 * a document: its paragraphs, then its attachments as image/video/file blocks; its references
 * become the document's (uncited, so they are numbered in list order). File hashes are filled
 * in by the editor when it opens (they were never recorded).
 */
export function legacyDoc(body: string, references: ReferenceInput[], plain: FileInfo[], encrypted: EncryptedFileRef[]): Doc {
  const doc = docFromText(body, newId);
  const files: FileRef[] = [
    ...plain.map((f) => ({ id: f.id, name: f.name, type: f.contentType, size: f.size, sha256: "" })),
    ...encrypted.map((f) => ({ id: f.id, name: f.name, type: f.type, size: f.size, sha256: "", key: f.key, iv: f.iv })),
  ];
  for (const file of files) {
    const id = newId();
    const block: Block = IMAGE_TYPES.has(file.type) ? { id, type: "image", file, alt: "" }
      : VIDEO_TYPES.has(file.type) ? { id, type: "video", source: { file } }
        : { id, type: "file", file };
    doc.rows.push({ id: newId(), blocks: [block] });
  }
  doc.refs = references.map(legacyRef).filter((r): r is Ref => r !== null);
  return doc;
}

const http = (u: string | null | undefined) => {
  if (!u) return undefined;
  try { const x = new URL(u); return x.protocol === "http:" || x.protocol === "https:" ? x.href : undefined; } catch { return undefined; }
};

/** An old reference (publication, web page or entry), kept as the same kind with the same fields. */
export function legacyRef(r: ReferenceInput): Ref | null {
  const id = newId();
  const v = (s: string | null | undefined) => (s?.trim() ? s.trim() : undefined);
  if (r.kind === "entry") {
    if (!r.entryId) return null;
    return compactRef({ id, kind: "entry", entryId: r.entryId, title: v(r.label) });
  }
  if (r.kind === "web") {
    const url = http(r.url ?? undefined);
    return r.title || url ? compactRef({ id, authors: v(r.authors), title: v(r.title), url }) : null;
  }
  const ref = compactRef({
    id, kind: "publication", authors: v(r.authors), date: v(r.date), title: v(r.title), publisher: v(r.publisher),
    volume: v(r.volume), issue: v(r.issue), pageStart: v(r.pageStart), pageEnd: v(r.pageEnd),
    doi: r.doi ? parseDoi(r.doi) ?? undefined : undefined, url: r.doi ? undefined : http(r.url ?? undefined),
  });
  return ref.title || ref.authors ? ref : null;
}
