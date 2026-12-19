import type { ArchiveListing, ImageExif } from "../../lib/doc/schema";
import { archiveFormatOf, readArchive } from "./archive";
import { prepareImage } from "./exif";

/** Lowercase hex SHA-256 of the bytes (the uploaded original, before any encryption). */
export async function sha256Hex(data: Blob | ArrayBuffer): Promise<string> {
  const buf = data instanceof Blob ? await data.arrayBuffer() : data;
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", buf));
  return Array.from(hash, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Images an image block shows (the server serves only these inline). */
export const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
export const VIDEO_TYPES = new Set(["video/mp4", "video/webm", "video/ogg", "video/quicktime"]);

export const isImageFile = (f: { type: string }) => IMAGE_TYPES.has(f.type);
export const isVideoFile = (f: { type: string }) => VIDEO_TYPES.has(f.type);

export type UploadKind = "image" | "video" | "file";

/** What goes into a block before the upload: the bytes to send (GPS removed from JPEGs), their hash, EXIF, an archive's listing. */
export interface Prepared {
  file: File;
  sha256: string;
  exif?: ImageExif;
  archive?: ArchiveListing;
}

export async function prepareUpload(file: File, kind: UploadKind): Promise<Prepared> {
  let upload = file;
  let exif: ImageExif | undefined;
  if (kind === "image") ({ file: upload, exif } = await prepareImage(file));
  const sha256 = await sha256Hex(upload);
  let archive: ArchiveListing | undefined;
  if (kind === "file") {
    const format = archiveFormatOf(file.name, file.type);
    if (format) archive = (await readArchive(file, format)) ?? undefined;
  }
  return { file: upload, sha256, ...(exif ? { exif } : {}), ...(archive ? { archive } : {}) };
}

/** A YouTube or Vimeo address as its provider and id (nothing else of the URL is kept). */
export function parseVideoUrl(raw: string): { provider: "youtube" | "vimeo"; id: string } | null {
  let u: URL;
  try { u = new URL(raw.trim()); } catch { return null; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  const host = u.hostname.replace(/^(www\.|m\.|music\.)/, "");
  const yt = /^[A-Za-z0-9_-]{11}$/;
  if (host === "youtu.be") { const id = u.pathname.slice(1).split("/")[0]; return yt.test(id) ? { provider: "youtube", id } : null; }
  if (host === "youtube.com" || host === "youtube-nocookie.com") {
    const v = u.searchParams.get("v");
    if (u.pathname === "/watch" && v && yt.test(v)) return { provider: "youtube", id: v };
    const m = /^\/(embed|shorts|live|v)\/([A-Za-z0-9_-]{11})/.exec(u.pathname);
    return m ? { provider: "youtube", id: m[2] } : null;
  }
  if (host === "vimeo.com" || host === "player.vimeo.com") {
    const m = /^\/(?:video\/)?(\d{1,12})(?:\/|$)/.exec(u.pathname);
    return m ? { provider: "vimeo", id: m[1] } : null;
  }
  return null;
}

/** The whole text is one http(s) URL. */
export function singleUrl(text: string): string | null {
  const t = text.trim();
  if (!/^https?:\/\/\S+$/i.test(t)) return null;
  try { const u = new URL(t); return u.protocol === "http:" || u.protocol === "https:" ? u.href : null; } catch { return null; }
}

export const videoEmbedUrl = (e: { provider: "youtube" | "vimeo"; id: string }) =>
  e.provider === "youtube" ? `https://www.youtube.com/watch?v=${e.id}` : `https://vimeo.com/${e.id}`;
