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
export const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"]);
export const VIDEO_TYPES = new Set(["video/mp4", "video/webm", "video/ogg", "video/quicktime"]);

/** Phone and new formats the server turns into JPEG at upload (HEIC/HEIF from iPhones, JPEG XL). */
const CONVERTED_TYPES = new Set(["image/heic", "image/heif", "image/heic-sequence", "image/heif-sequence", "image/jxl"]);
const CONVERTED_EXT = /\.(heic|heif|hif|jxl)$/i;
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|avif)$/i;
const VIDEO_EXT = /\.(mp4|m4v|webm|mov)$/i;

/** What the image picker offers (browsers often give HEIC files no type, hence the extensions). */
export const IMAGE_ACCEPT = "image/png,image/jpeg,image/gif,image/webp,image/avif,image/heic,image/heif,image/jxl,.heic,.heif,.avif,.jxl";
export const VIDEO_ACCEPT = "video/mp4,video/webm,video/ogg,video/quicktime,.mov,.m4v";

/** An image the server must convert before it can be shown (HEIC/HEIF/JPEG XL). */
export const needsConversion = (f: { type: string; name?: string }) => CONVERTED_TYPES.has(f.type) || CONVERTED_EXT.test(f.name ?? "");
export const isImageFile = (f: { type: string; name?: string }) =>
  IMAGE_TYPES.has(f.type) || needsConversion(f) || (!f.type && IMAGE_EXT.test(f.name ?? ""));
export const isVideoFile = (f: { type: string; name?: string }) =>
  VIDEO_TYPES.has(f.type) || ((!f.type || f.type === "application/octet-stream") && VIDEO_EXT.test(f.name ?? ""));

/**
 * For a protected post (the server only ever sees ciphertext and can't convert): HEIC/JPEG XL as a
 * JPEG made by the browser, if it can decode it (Safari can). Orientation is applied; metadata
 * (GPS included) is not carried over. Null when the browser can't read it.
 */
export async function browserJpeg(file: File): Promise<File | null> {
  try {
    const bmp = await createImageBitmap(file);
    const canvas = document.createElement("canvas");
    canvas.width = bmp.width;
    canvas.height = bmp.height;
    canvas.getContext("2d")!.drawImage(bmp, 0, 0);
    bmp.close();
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.9));
    return blob ? new File([blob], file.name.replace(/\.[^.]+$/, "") + ".jpg", { type: "image/jpeg", lastModified: file.lastModified }) : null;
  } catch {
    return null;
  }
}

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
