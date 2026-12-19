"use client";

import { useI18n } from "@/i18n/client";
import type { FileRef } from "@/lib/doc/schema";
import { useFileUrl } from "./useFileUrl";

/** An uploaded video: the browser's player (protected ones play from their decrypted bytes). */
export function DocVideo({ file }: { file: FileRef }) {
  const { m } = useI18n();
  const { url, failed } = useFileUrl(file);
  if (failed) return <p className="doc-file-error">{m.doc.fileUnavailable}</p>;
  return (
     
    <video controls preload="metadata" src={url ?? undefined} aria-label={file.name} />
  );
}
