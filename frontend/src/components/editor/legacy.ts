import { docFromText, newId, type Block, type Doc, type FileRef, type Ref } from "../../lib/doc/schema";
import type { EncryptedFileRef } from "../../lib/protected-crypto";
import type { FileInfo, ReferenceInput } from "../../lib/types";
import { IMAGE_TYPES, VIDEO_TYPES } from "./files";

/**
 * A post written before the block editor (plain text, a separate reference list, attachments) as
 * a document: its paragraphs, then its attachments as image/video/file blocks; its references
 * become the document's (uncited, so they are numbered in list order). File hashes are filled
 * in by the editor when it opens (they were never recorded).
 */
export function legacyDoc(body: string, references: ReferenceInput[], plain: FileInfo[], encrypted: EncryptedFileRef[], origin: string): Doc {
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
  doc.refs = references.map((r) => legacyRef(r, origin)).filter((r): r is Ref => r !== null);
  return doc;
}

const http = (u: string | null | undefined) => {
  if (!u) return undefined;
  try { const x = new URL(u); return x.protocol === "http:" || x.protocol === "https:" ? x.href : undefined; } catch { return undefined; }
};

/** An old reference (publication, web page or entry) as title + URL + note. */
export function legacyRef(r: ReferenceInput, origin: string): Ref | null {
  const id = newId();
  if (r.kind === "entry") {
    if (!r.entryId) return null;
    return { id, title: r.label || r.entryId, url: `${origin}/e/${r.entryId}` };
  }
  const doiUrl = r.doi ? `https://doi.org/${r.doi.replace(/^(doi:|https?:\/\/(dx\.)?doi\.org\/)/i, "")}` : undefined;
  const url = http(doiUrl ?? r.url);
  if (r.kind === "web") {
    const title = r.title || url;
    return title ? { id, title, ...(url ? { url } : {}), ...(r.authors ? { note: r.authors } : {}) } : null;
  }
  const pages = r.pageStart ? (r.pageEnd ? `${r.pageStart}–${r.pageEnd}` : r.pageStart) : "";
  const volume = r.volume ? (r.issue ? `${r.volume}(${r.issue})` : r.volume) : r.issue ? `(${r.issue})` : "";
  const note = [r.authors, r.date, r.publisher, volume, pages, r.doi ? `doi:${r.doi}` : ""].filter(Boolean).join(", ");
  const title = r.title || note;
  if (!title) return null;
  return { id, title, ...(url ? { url } : {}), ...(note && note !== title ? { note } : {}) };
}
