"use client";

import { useI18n } from "@/i18n/client";
import type { FileRef, VideoPoster } from "@/lib/doc/schema";
import { linkImageUrl } from "./media-urls";
import { useFileUrl } from "./useFileUrl";
import { VideoPlayer } from "./VideoPlayer";

/**
 * An uploaded video in the site's player; protected ones play from their decrypted bytes, with
 * their poster decrypted too. An embed's poster is the server's thumbnail of it.
 */
export function DocVideo({ file, poster, title }: { file: FileRef; poster?: VideoPoster; title?: string }) {
  const { m } = useI18n();
  const { url, failed } = useFileUrl(file);
  const still = useFileUrl(poster?.file);
  if (failed) return <p className="doc-file-error">{m.doc.fileUnavailable}</p>;
  const posterUrl = still.url ?? (poster?.preview ? linkImageUrl(poster.preview.id) : null);
  const size = poster?.preview ?? undefined;
  return <VideoPlayer src={url} poster={posterUrl} title={title || file.name} width={size?.width} height={size?.height} downloadName={file.name} />;
}
